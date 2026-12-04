import { checkSignature, signBody } from '../trust/signatures.mjs';
import { canonical, code, expect, fields, integer, one, sha, hash } from '../trust/values.mjs';
import { roomBy, roomRole } from '../identity/roster.mjs';
import { activeIssuance } from '../identity/issuers.mjs';
import {
  checkpointSufficient, qualificationAt, verifyAttestedDocument, verifyTrustBundle,
} from '../trust/succession.mjs';
import { currentState } from '../work/certificates.mjs';

const purposes = ['classroom', 'showcase'];
const dispositions = ['current', 'withdrawn', 'expired', 'identity-changed', 'membership-ended', 'superseded'];
const maxEditionLifetime = 10 * 60000;
const maxItems = 500;

function rowsFor(db, room, audience) {
  return db.all('SELECT c.* FROM certificates c JOIN declarations d ON d.id=c.declaration ' +
    'WHERE d.room=? AND c.audience=? ORDER BY c.id LIMIT ?', room, audience, maxItems + 1);
}

export function issueEdition(db, ctx, raw) {
  fields(raw, ['kind', 'room', 'audience', 'seconds']);
  const room = roomBy(db, raw.room);
  roomRole(db, ctx.actor, room.id, ['admin']);
  const audience = one(raw.audience, purposes);
  const length = integer(raw.seconds, 20, maxEditionLifetime / 1000);
  const rows = rowsFor(db, room.id, audience);
  expect(rows.length <= maxItems, 'edition_limit', '课堂凭证数量超过可离线核对的上限');
  const issuer = activeIssuance(db, ctx.at);
  const latest = db.get('SELECT seq,hash FROM events ORDER BY seq DESC LIMIT 1');
  const body = {
    schema: 1, site: ctx.site, edition: ctx.id, room: room.id, audience, issued: ctx.at,
    expires: ctx.at + length * 1000, source: { seq: latest.seq, head: latest.hash }, issuer: issuer.id,
    entries: rows.map((item) => ({
      id: item.id, document: hash({ body: JSON.parse(item.body), signature: item.signature }),
      state: currentState(db, item, ctx.at), expires: item.expires,
    })),
  };
  const signature = signBody(issuer.private, 'status-edition', body);
  db.run('INSERT INTO status_editions(id,room,audience,issued,expires,body,signature,issuer) VALUES(?,?,?,?,?,?,?,?)',
    ctx.id, room.id, audience, ctx.at, body.expires, canonical(body), signature, issuer.id);
  return { body, signature };
}

function editionBody(raw) {
  fields(raw, ['body', 'signature']);
  const edition = raw.body;
  fields(edition, ['schema', 'site', 'edition', 'room', 'audience', 'issued', 'expires', 'source', 'entries', 'issuer']);
  expect(edition.schema === 1, 'edition_format', '不支持这种凭证状态册');
  code(edition.edition);
  code(edition.room);
  code(edition.issuer);
  one(edition.audience, purposes);
  integer(edition.issued, 1, Number.MAX_SAFE_INTEGER);
  expect(Number.isSafeInteger(edition.expires) && edition.expires > edition.issued &&
    edition.expires - edition.issued <= maxEditionLifetime, 'edition_time', '状态册期限异常');
  fields(edition.source, ['seq', 'head']);
  integer(edition.source.seq, 1, Number.MAX_SAFE_INTEGER);
  sha(edition.source.head);
  expect(Array.isArray(edition.entries) && edition.entries.length <= maxItems, 'edition_size', '状态册条目超上限');
  let last = '';
  for (const entry of edition.entries) {
    fields(entry, ['id', 'document', 'state', 'expires']);
    expect(code(entry.id) > last, 'edition_order', '状态册标识重复或无序');
    sha(entry.document);
    one(entry.state, dispositions);
    integer(entry.expires, 1, Number.MAX_SAFE_INTEGER);
    last = entry.id;
  }
  return edition;
}

function scopeCheckpoint(scope) {
  if (scope.checkpoint === undefined) return undefined;
  const checkpoint = scope.checkpoint;
  fields(checkpoint, ['seq', 'head']);
  integer(checkpoint.seq, 1, Number.MAX_SAFE_INTEGER);
  sha(checkpoint.head);
  return checkpoint;
}

/**
 * 离线核验。pinnedPublicKey 是核验台独立持有的旧发行公钥；
 * bundle.successions 是旧钥签名的更替链文书，bundle.retirements 是提前停用文书。
 * 默认严格模式：时点/检查点/资格窗口不满足时抛结构化错误；
 * scope.report=true 时返回完整裁决与 knownThrough，不把“没看到新材料”说成当前有效。
 */
export function offlineStatus(publicKey, presented, editionRaw, scope, at, bundle = {}) {
  fields(scope, ['site', 'room', 'audience'], ['minimumSeq', 'checkpoint', 'report']);
  const reportMode = scope.report === true;
  const checkpoint = scopeCheckpoint(scope);
  const trust = verifyTrustBundle(publicKey, bundle.successions ?? [], bundle.retirements ?? []);
  const edition = editionBody(editionRaw);
  expect(edition.site === scope.site && edition.room === code(scope.room) && edition.audience === one(scope.audience, purposes),
    'edition_scope', '状态册不适用于核验场合');
  const editionSigner = verifyAttestedDocument(trust, 'status-edition', edition, editionRaw.signature, edition.issuer);

  const freshness = [];
  if (!(edition.issued <= at && at < edition.expires)) {
    freshness.push(at < edition.issued ? 'edition-not-effective' : 'edition-expired');
  }
  const checkpointCheck = checkpointSufficient(edition.source, { ...scope, checkpoint });
  freshness.push(...checkpointCheck.blockers);
  if (!reportMode && freshness.length) {
    expect(false, 'edition_stale', '状态册未生效、已经过期或早于独立保存的检查点');
  }

  fields(presented, ['body', 'signature']);
  const passport = presented.body;
  fields(passport, ['schema', 'site', 'id', 'room', 'audience', 'alias', 'material', 'assistance', 'revision', 'issued', 'expires', 'issuer']);
  expect(passport.schema === 1 && passport.site === edition.site && passport.room === edition.room &&
    passport.audience === edition.audience, 'edition_certificate_scope', '凭证与状态册场合不同');
  const certSigner = verifyAttestedDocument(trust, 'certificate', passport, presented.signature, passport.issuer);
  const match = edition.entries.find((entry) => entry.id === code(passport.id));
  expect(match && match.document === hash(presented), 'edition_missing', '状态册中没有该份发行件或发行件与状态册绑定不同');

  const timeStatus = at >= match.expires ? 'expired' : match.state;
  const qualification = qualificationAt(trust, certSigner.fingerprint, passport, at);
  const certTimeBlocked = at >= passport.expires || at >= match.expires;
  const entryCurrent = match.state === 'current' && at < match.expires;
  const blockers = [
    ...freshness,
    ...(certTimeBlocked ? ['certificate-expired'] : []),
    ...(!entryCurrent ? ['edition-state-' + match.state] : []),
    ...qualification.blockers,
  ];
  const canAcceptNew = freshness.length === 0 && !certTimeBlocked && entryCurrent && qualification.admissible;
  const knownThrough = {
    seq: edition.source.seq, head: edition.source.head,
    issued: edition.issued, expires: edition.expires,
    entryState: match.state, certificateExpires: match.expires,
  };
  const basis = trust.chain.length ? 'pinned-old-key-plus-verified-succession-chain' : 'pinned-old-key-only';
  const decision = {
    mode: reportMode ? 'report' : 'strict',
    basis,
    canAcceptNew,
    blockers,
    knownThrough,
    evaluatedAt: at,
    chainLength: trust.chain.length,
    successorKnown: trust.chain.length > 0,
    retirementKnown: trust.notices.length > 0,
    notice: buildNotice({ reportMode, canAcceptNew, blockers, knownThrough, basis, at, qualification }),
  };
  if (!reportMode && qualification.blockers.length) {
    expect(false, qualification.blockers[0] === 'issuer-retired' ? 'issuer_retired' : 'succession_window',
      qualification.state === 'retired' ? '旧签发资格已提前停用，旧凭证不能再进行新的受理'
        : '已超过更替允许窗口或新发行方未获授权，旧凭证只保留历史核验');
  }
  return {
    id: passport.id, supportedAt: edition.issued, validUntil: Math.min(edition.expires, match.expires),
    source: edition.source, authentic: true, status: timeStatus,
    eligibleAtEdition: entryCurrent,
    trust: {
      pinnedFingerprint: trust.rootFingerprint,
      editionIssuer: { id: edition.issuer, signerFingerprint: editionSigner.fingerprint },
      certificateIssuer: { id: passport.issuer, signerFingerprint: certSigner.fingerprint, state: qualification.state },
      successions: trust.chain.map((item) => ({
        succession: item.body.succession, generation: item.body.generation,
        oldIssuer: item.body.oldIssuer.id, newIssuer: item.body.newIssuer.id,
        window: item.body.window, checkpoint: item.body.checkpoint,
        approvedBy: item.body.approvedBy, approvedAt: item.body.approvedAt,
      })),
      retirements: trust.notices.map((notice) => ({
        retirement: notice.retirement, issuer: notice.issuer.id, retiredAt: notice.retiredAt, decidedBy: notice.decidedBy,
      })),
    },
    qualification,
    knownThrough,
    decision,
  };
}

function buildNotice({ reportMode, canAcceptNew, blockers, knownThrough, basis, at, qualification }) {
  const through = new Date(knownThrough.issued).toISOString();
  const until = new Date(knownThrough.expires).toISOString();
  if (canAcceptNew) {
    if (basis === 'pinned-old-key-only') {
      return `材料经持有旧公钥核验为真；最多确认到状态册签发时点 ${through}（流水 ${knownThrough.seq}），其状态覆盖至 ${until}。未收到更替链或新材料，不能据此确认此后状态。`;
    }
    return `信任链与状态时点充分：可按状态册时点 ${through}（流水 ${knownThrough.seq}）在当前时刻受理；资格闸门为 ${qualification.state}。`;
  }
  const reasons = blockers.join(',');
  return `材料真实性可验，但不能支持新的受理（${reasons}）。本柜台最多确认到状态册时点 ${through}（流水 ${knownThrough.seq}，有效期至 ${until}）；未看到更新材料不得表述为当前有效。`;
}

export function editionView(db, ctx, raw) {
  fields(raw, ['edition']);
  const edition = db.get('SELECT * FROM status_editions WHERE id=?', code(raw.edition));
  expect(edition, 'edition', '没有此状态册');
  roomRole(db, ctx.actor, edition.room, ['admin', 'audit', 'verifier']);
  const packet = { body: JSON.parse(edition.body), signature: edition.signature };
  const issuer = db.get('SELECT public FROM issuers WHERE id=?', edition.issuer);
  expect(issuer, 'issuer_missing', '状态册缺少发行资格记录');
  checkSignature(issuer.public, 'status-edition', packet.body, packet.signature);
  return packet;
}
