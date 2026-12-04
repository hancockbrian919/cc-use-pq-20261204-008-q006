import { publicIdentity, signatureValid } from './signatures.mjs';
import { code, expect, fields, integer, sha } from './values.mjs';

// 发行资格更替文书与提前停用文书的签名域。离线核验台只持有旧公钥时，
// 凭旧钥签名的更替链把新发行公钥变成可验证的信任出处。
export const SUCCESSION_DOMAIN = 'issuer-succession';
export const RETIREMENT_DOMAIN = 'issuer-retirement';

export function issuerRef(row) {
  return { id: row.id, generation: row.generation, fingerprint: row.fingerprint, publicKey: row.public };
}

function checkKeyRef(ref, label) {
  fields(ref, ['id', 'generation', 'fingerprint', 'publicKey']);
  code(ref.id);
  integer(ref.generation, 1, Number.MAX_SAFE_INTEGER);
  sha(ref.fingerprint);
  const identity = publicIdentity(ref.publicKey);
  expect(identity.fingerprint === ref.fingerprint, 'public_key', label + '公钥与指纹不符');
  return identity.fingerprint;
}

export function successionBody(body) {
  fields(body, [
    'schema', 'kind', 'site', 'succession', 'generation', 'oldIssuer', 'newIssuer',
    'window', 'checkpoint', 'proposedBy', 'proposedAt', 'approvedBy', 'approvedAt', 'approvalNote',
  ]);
  expect(body.schema === 1 && body.kind === 'issuer-succession', 'succession_format', '不支持的发行更替文书');
  expect(typeof body.site === 'string' && body.site.length > 0 && body.site.length <= 96,
    'succession_format', '更替文书发行站点不符');
  code(body.succession);
  integer(body.generation, 2, Number.MAX_SAFE_INTEGER);
  const oldFp = checkKeyRef(body.oldIssuer, '旧发行方');
  const newFp = checkKeyRef(body.newIssuer, '新发行方');
  expect(body.oldIssuer.generation === body.generation - 1 && body.newIssuer.generation === body.generation,
    'succession_chain', '更替世代不连续');
  expect(oldFp !== newFp, 'succession_chain', '更替双方不能是同一把发行密钥');
  fields(body.window, ['starts', 'ends']);
  integer(body.window.starts, 1, Number.MAX_SAFE_INTEGER);
  integer(body.window.ends, 1, Number.MAX_SAFE_INTEGER);
  expect(body.window.ends > body.window.starts, 'succession_window', '更替生效窗口无效');
  fields(body.checkpoint, ['seq', 'head']);
  integer(body.checkpoint.seq, 1, Number.MAX_SAFE_INTEGER);
  sha(body.checkpoint.head);
  code(body.proposedBy);
  code(body.approvedBy);
  integer(body.proposedAt, 1, Number.MAX_SAFE_INTEGER);
  integer(body.approvedAt, 1, Number.MAX_SAFE_INTEGER);
  expect(body.approvedAt >= body.proposedAt, 'succession_approval', '核准时点早于发起时点');
  expect(typeof body.approvalNote === 'string' && body.approvalNote.length <= 240,
    'succession_approval', '核准说明格式不符');
  return body;
}

export function retirementBody(body) {
  fields(body, ['schema', 'kind', 'site', 'retirement', 'issuer', 'retiredAt', 'reason', 'decidedBy', 'checkpoint']);
  expect(body.schema === 1 && body.kind === 'issuer-retirement', 'retirement_format', '不支持的发行停用文书');
  expect(typeof body.site === 'string' && body.site.length > 0 && body.site.length <= 96,
    'retirement_format', '停用文书发行站点不符');
  code(body.retirement);
  const fp = checkKeyRef(body.issuer, '被停用发行方');
  integer(body.retiredAt, 1, Number.MAX_SAFE_INTEGER);
  expect(typeof body.reason === 'string' && body.reason.length > 0 && body.reason.length <= 240,
    'retirement_format', '停用原因格式不符');
  code(body.decidedBy);
  fields(body.checkpoint, ['seq', 'head']);
  integer(body.checkpoint.seq, 1, Number.MAX_SAFE_INTEGER);
  sha(body.checkpoint.head);
  return { body, fingerprint: fp };
}

function packet(raw) {
  fields(raw, ['body', 'signature']);
  expect(raw.body && typeof raw.signature === 'string', 'trust_material', '信任文书缺少正文或签名');
  return raw;
}

/**
 * 以核验台独立持有的旧公钥为根，复验一串更替文书与停用文书。
 * 每一份更替文书都必须由信任链中已确认的旧发行密钥签名，
 * 从而把新发行公钥绑定到明确窗口、独立核准与账本检查点。
 */
export function verifyTrustBundle(pinnedPublicKey, successions = [], retirements = []) {
  const root = publicIdentity(pinnedPublicKey);
  const byFingerprint = new Map([[root.fingerprint, {
    id: null, generation: 1, publicKey: pinnedPublicKey, fingerprint: root.fingerprint,
    role: 'pinned-root',
  }]]);
  const roles = new Map([[root.fingerprint, { id: null, generation: 1, role: 'pinned-root', window: null }]]);
  const chain = [];
  let expectedOld = root.fingerprint;
  for (const raw of successions) {
    packet(raw);
    const body = successionBody(raw.body);
    const signer = findSigner(byFingerprint, SUCCESSION_DOMAIN, body, raw.signature);
    expect(signer, 'succession_chain', '更替文书没有由可信旧发行方签名');
    expect(signer.fingerprint === body.oldIssuer.fingerprint, 'succession_chain', '更替文书签名方与登记旧发行方不符');
    expect(body.oldIssuer.fingerprint === expectedOld, 'succession_chain', '更替链次序断裂或跳代');
    expect(!byFingerprint.has(body.newIssuer.fingerprint), 'succession_chain', '新发行公钥重复进入信任链');
    const next = {
      id: body.newIssuer.id, generation: body.newIssuer.generation,
      publicKey: body.newIssuer.publicKey, fingerprint: body.newIssuer.fingerprint,
      role: 'successor', attestedBy: body.succession,
    };
    byFingerprint.set(next.fingerprint, next);
    roles.set(body.oldIssuer.fingerprint, {
      id: body.oldIssuer.id, generation: body.oldIssuer.generation, role: 'predecessor',
      window: { starts: body.window.starts, ends: body.window.ends }, succession: body.succession,
    });
    roles.set(body.newIssuer.fingerprint, {
      id: body.newIssuer.id, generation: body.newIssuer.generation, role: 'successor',
      window: { starts: body.window.starts, ends: null }, succession: body.succession,
    });
    chain.push({ body, signature: raw.signature, signerFingerprint: signer.fingerprint });
    expectedOld = body.newIssuer.fingerprint;
  }
  const notices = [];
  for (const raw of retirements) {
    packet(raw);
    const { body, fingerprint } = retirementBody(raw.body);
    const signer = findSigner(byFingerprint, RETIREMENT_DOMAIN, body, raw.signature);
    expect(signer, 'retirement_chain', '停用文书没有由信任链中的发行方签名');
    expect(signer.fingerprint === fingerprint, 'retirement_chain', '停用文书签名方与被停用发行方不符');
    notices.push(body);
  }
  return { rootFingerprint: root.fingerprint, byFingerprint, roles, chain, notices };
}

function findSigner(keys, domain, body, signature) {
  for (const info of keys.values()) {
    if (signatureValid(info.publicKey, domain, body, signature)) return info;
  }
  return null;
}

/** 用信任链中的密钥复验业务文书；优先按文书自带的发行方代号选择密钥。 */
export function verifyAttestedDocument(trust, domain, body, signature, issuerId) {
  const candidates = [];
  if (issuerId) {
    for (const info of trust.byFingerprint.values()) {
      if (info.id === issuerId) candidates.push(info);
    }
  }
  for (const info of trust.byFingerprint.values()) {
    if (!candidates.includes(info)) candidates.push(info);
  }
  for (const info of candidates) {
    if (signatureValid(info.publicKey, domain, body, signature)) return info;
  }
  expect(false, 'signature', '签名与办理材料不匹配，或签名发行方不在可验证信任链中');
}

/**
 * 依据更替链与停用文书判定某份凭证的发行资格在 at 时点是否可用于新受理。
 * 只描述资格闸门；凭证本身的身份/状态事实仍由状态册或台账现行状态给出。
 */
export function qualificationAt(trust, signerFingerprint, certificateBody, at) {
  const role = trust.roles.get(signerFingerprint) ?? { id: certificateBody.issuer ?? null, role: 'unattested', window: null };
  const retirement = trust.notices.find((notice) => notice.issuer.fingerprint === signerFingerprint) ?? null;
  const blockers = [];
  let state = role.role;
  if (retirement && at >= retirement.retiredAt) {
    state = 'retired';
    blockers.push('issuer-retired');
  } else if (role.role === 'predecessor' && role.window) {
    if (at >= role.window.ends) {
      state = 'window-closed';
      blockers.push('succession-window');
    }
  } else if (role.role === 'successor' && role.window && certificateBody.issued < role.window.starts) {
    state = 'premature-successor';
    blockers.push('succession-window');
  } else if (role.role === 'pinned-root' && trust.chain.length === 0) {
    state = 'pinned-root-only';
  } else if (role.role === 'unattested') {
    blockers.push('issuer-unattested');
  }
  return {
    issuer: role.id ?? certificateBody.issuer ?? null,
    generation: role.generation ?? null,
    signerFingerprint,
    state,
    admissible: blockers.length === 0,
    blockers,
    window: role.window ?? null,
    retirement: retirement ? { retirement: retirement.retirement, retiredAt: retirement.retiredAt, reason: retirement.reason, decidedBy: retirement.decidedBy } : null,
  };
}

export function checkpointSufficient(source, scope) {
  const requiredSeq = Math.max(integer(scope.minimumSeq ?? 1, 1, Number.MAX_SAFE_INTEGER),
    scope.checkpoint?.seq ?? 1);
  const blockers = [];
  if (source.seq < requiredSeq) blockers.push('checkpoint-behind');
  if (scope.checkpoint?.head && source.seq === scope.checkpoint.seq && source.head !== scope.checkpoint.head) {
    blockers.push('checkpoint-head');
  }
  return { requiredSeq, blockers };
}
