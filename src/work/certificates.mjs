import { createHmac } from 'node:crypto';
import { sessionBy } from '../ceremony/sessions.mjs';
import { activeMember, personBy, roomRole } from '../identity/roster.mjs';
import { activeIssuance, issuerGate } from '../identity/issuers.mjs';
import { checkSignature, signBody } from '../trust/signatures.mjs';
import { canonical, code, expect, fields, hash, one, sha, text, utc } from '../trust/values.mjs';
import { declarationBy } from './declarations.mjs';

const audiences = ['classroom', 'showcase'];

function pseudonym(db, statement, audience) {
  const { secret, site } = db.get('SELECT secret,site FROM settings WHERE singleton=1');
  return createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(canonical([site, statement.room, audience, statement.person])).digest('hex');
}

export function certificateBy(db, id) {
  const entry = db.get('SELECT * FROM certificates WHERE id=?', code(id));
  expect(entry, 'certificate', '未发行此凭证');
  return entry;
}

export function issueCertificate(db, ctx, raw) {
  fields(raw, ['kind', 'declaration', 'audience', 'ends']);
  const item = declarationBy(db, raw.declaration);
  roomRole(db, ctx.actor, item.room, ['reviewer']);
  expect(item.decision === 'accept' && item.reviewer === ctx.actor, 'issuance_approval', '仅原审核员可签发通过的声明');
  const who = activeMember(db, item.person, item.room);
  const session = sessionBy(db, item.session);
  expect(who.epoch === session.epoch, 'issuance_epoch', '原身份代次已不能签发');
  const current = db.get('SELECT MAX(revision) AS revision FROM declarations WHERE person=? AND room=? AND topic=?',
    item.person, item.room, item.topic);
  expect(current.revision === item.revision && !db.get('SELECT id FROM certificates WHERE declaration=?', item.id),
    'issuance_revision', '声明已签发或存在更新版本');
  const audience = one(raw.audience, audiences);
  const expires = utc(raw.ends);
  expect(expires > ctx.at && expires <= ctx.at + 30 * 86400000, 'certificate_time', '证书有效期无效');
  const alias = pseudonym(db, item, audience);
  const issuer = activeIssuance(db, ctx.at);
  const body = {
    schema: 1, site: ctx.site, id: ctx.id, room: item.room, audience, alias,
    material: item.material, assistance: item.assistance, revision: item.revision,
    issued: ctx.at, expires, issuer: issuer.id,
  };
  const signature = signBody(issuer.private, 'certificate', body);
  db.run('INSERT INTO certificates(id,declaration,audience,pseudonym,issued,expires,body,signature,reviewed_by,issuer) ' +
    'VALUES(?,?,?,?,?,?,?,?,?,?)',
    ctx.id, item.id, audience, alias, ctx.at, expires, canonical(body), signature, ctx.actor, issuer.id);
  return { body, signature };
}

export function currentState(db, entry, at) {
  if (entry.revoked !== null) return 'withdrawn';
  if (at >= entry.expires) return 'expired';
  const statement = declarationBy(db, entry.declaration);
  const session = sessionBy(db, statement.session);
  const who = personBy(db, statement.person);
  if (who.suspended !== null || who.epoch !== session.epoch) return 'identity-changed';
  const membership = db.get('SELECT removed FROM memberships WHERE person=? AND room=?', statement.person, statement.room);
  if (!membership || membership.removed !== null) return 'membership-ended';
  const later = db.get("SELECT id FROM declarations WHERE person=? AND room=? AND topic=? AND revision>? AND decision='accept'",
    statement.person, statement.room, statement.topic, statement.revision);
  return later ? 'superseded' : 'current';
}

export function checkCertificate(db, actor, presented, audience, at) {
  fields(presented, ['body', 'signature']);
  const body = presented.body;
  fields(body, ['schema', 'site', 'id', 'room', 'audience', 'alias', 'material', 'assistance', 'revision', 'issued', 'expires', 'issuer']);
  code(body.id);
  code(body.issuer);
  sha(body.alias);
  sha(body.material);
  const who = roomRole(db, actor, code(body.room), ['audit', 'verifier']);
  const scope = one(audience, audiences);
  expect(scope === body.audience, 'audience', '凭证未签发给此使用场合');
  const site = db.get('SELECT site FROM settings WHERE singleton=1');
  expect(body.schema === 1 && site.site === body.site, 'certificate_issuer', '凭证发行站点不符');
  const claimedIssuer = db.get('SELECT * FROM issuers WHERE id=?', body.issuer);
  expect(claimedIssuer, 'issuer_record', '凭证缺少可核对的发行资格代次');
  checkSignature(claimedIssuer.public, 'certificate', body, presented.signature);
  const record = certificateBy(db, body.id);
  expect(record.body === canonical(body) && record.signature === presented.signature && record.issuer === claimedIssuer.id,
    'certificate_receipt', '签名件与原发行记录不同');
  const issuer = claimedIssuer;
  const status = currentState(db, record, at);
  const qualification = issuerGate(db, record, at);
  return { id: record.id, alias: record.pseudonym, audience: record.audience, material: body.material,
    authentic: true, current: status === 'current', status, inspector: who.id,
    issuer: { id: issuer.id, generation: issuer.generation, fingerprint: issuer.fingerprint },
    qualification };
}

export function receiptCertificate(db, ctx, raw) {
  fields(raw, ['kind', 'certificate', 'audience', 'slot']);
  roleForReceipt(db, ctx.actor, raw.certificate);
  const observed = checkCertificate(db, ctx.actor, raw.certificate, raw.audience, ctx.at);
  expect(observed.current, 'certificate_inactive', '凭证只有历史效力，不能受理');
  expect(observed.qualification.admissible, 'issuer_qualification', observed.qualification.message ?? '发行资格窗口或停用状态不允许新签收');
  const slot = code(raw.slot);
  expect(!db.get('SELECT id FROM verifications WHERE certificate=? AND slot=?', observed.id, slot),
    'receipt_reused', '此凭证在该核验场次已签收');
  db.run('INSERT INTO verifications VALUES(?,?,?,?,?,?)', ctx.id, observed.id, ctx.actor, observed.audience, slot, ctx.at);
  return { ...observed, receipt: ctx.id, slot, evidence: hash(raw.certificate) };
}

function roleForReceipt(db, actor, packet) {
  expect(packet?.body, 'certificate_receipt', '缺少发行凭证');
  roomRole(db, actor, code(packet.body.room), ['verifier']);
}

export function revokeCertificate(db, ctx, raw) {
  fields(raw, ['kind', 'certificate', 'note']);
  const entry = certificateBy(db, raw.certificate);
  const declaration = declarationBy(db, entry.declaration);
  roomRole(db, ctx.actor, declaration.room, ['reviewer', 'admin']);
  expect(entry.revoked === null, 'certificate_withdrawn', '凭证已经撤回');
  db.run('UPDATE certificates SET revoked=?,reason=? WHERE id=?', ctx.at, text(raw.note), entry.id);
  return { certificate: entry.id, status: 'withdrawn' };
}
