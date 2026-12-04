import { checkSignature, publicIdentity } from '../trust/signatures.mjs';
import { code, expect, fields, random, text, utc } from '../trust/values.mjs';
import { personBy, role } from './roster.mjs';

export function credentialBy(db, id) {
  const entry = db.get('SELECT * FROM credentials WHERE id=?', code(id));
  expect(entry, 'credential', '身份凭据未登记');
  return entry;
}

export function usableCredential(db, person, id, at) {
  const entry = credentialBy(db, id);
  expect(entry.person === person.id && entry.epoch === person.epoch && entry.revoked === null &&
    entry.starts <= at && at < entry.ends, 'credential_scope', '凭据当前不适用于该身份');
  return entry;
}

function uniqueKey(db, pub) {
  const { fingerprint } = publicIdentity(pub);
  expect(!db.get('SELECT id FROM credentials WHERE fingerprint=?', fingerprint),
    'key_registered', '此公钥已办理过凭据');
  return fingerprint;
}

function insert(db, id, who, pub, fingerprint, starts, ends) {
  db.run('INSERT INTO credentials VALUES(?,?,?,?,?,?,?,NULL)', id, who.id, pub, fingerprint, who.epoch, starts, ends);
  return { credential: id, person: who.id, epoch: who.epoch, ends };
}

export function bindCredential(db, ctx, raw) {
  fields(raw, ['kind', 'person', 'publicKey', 'ends']);
  role(db, ctx.actor, ['guardian']);
  const who = personBy(db, raw.person);
  const ends = utc(raw.ends);
  expect(who.suspended === null && who.enrolled_by !== ctx.actor && ends > ctx.at &&
    ends - ctx.at <= 90 * 86400000, 'binding', '初始凭据应独立登记且有效期合规');
  expect(!db.get('SELECT id FROM credentials WHERE person=?', who.id), 'binding', '已有历史凭据，须办理恢复');
  return insert(db, ctx.id, who, raw.publicKey, uniqueKey(db, raw.publicKey), ctx.at, ends);
}

export function recoveryStart(db, ctx, raw) {
  fields(raw, ['kind', 'person', 'publicKey', 'note']);
  role(db, ctx.actor, ['registrar']);
  text(raw.note);
  const who = personBy(db, raw.person);
  expect(who.suspended !== null, 'recovery_status', '仅可为暂停的身份发起恢复');
  expect(!db.get('SELECT id FROM recoveries WHERE person=? AND ended IS NULL AND expires>?', who.id, ctx.at),
    'recovery_pending', '已存在可办理的恢复申请');
  const fingerprint = uniqueKey(db, raw.publicKey);
  const nonce = random();
  const expires = ctx.at + 15 * 60000;
  db.run('INSERT INTO recoveries(id,person,epoch,opener,opened,expires,pub,fingerprint,nonce) VALUES(?,?,?,?,?,?,?,?,?)',
    ctx.id, who.id, who.epoch, ctx.actor, ctx.at, expires, raw.publicKey, fingerprint, nonce);
  return { recovery: ctx.id, person: who.id, epoch: who.epoch, nonce, expires };
}

function openRecovery(db, id, at) {
  const row = db.get('SELECT * FROM recoveries WHERE id=?', code(id));
  expect(row && row.ended === null && at < row.expires, 'recovery_status', '恢复申请不可办理');
  const who = personBy(db, row.person);
  expect(who.suspended !== null && who.epoch === row.epoch, 'recovery_epoch', '人员身份已经变更');
  return { row, who };
}

export function recoveryProof(db, ctx, raw) {
  fields(raw, ['kind', 'recovery', 'signature']);
  const { row } = openRecovery(db, raw.recovery, ctx.at);
  expect(ctx.actor === row.person && row.proof === null, 'recovery_proof', '仅当前身份可办理一次持有证明');
  const body = { recovery: row.id, person: row.person, epoch: row.epoch, nonce: row.nonce, expires: row.expires };
  checkSignature(row.pub, 'recovery', body, raw.signature);
  db.run('UPDATE recoveries SET proof=? WHERE id=?', raw.signature, row.id);
  return { recovery: row.id, status: 'proved' };
}

export function recoveryConfirm(db, ctx, raw) {
  fields(raw, ['kind', 'recovery', 'ends', 'note']);
  role(db, ctx.actor, ['guardian']);
  const { row, who } = openRecovery(db, raw.recovery, ctx.at);
  const ends = utc(raw.ends);
  const note = text(raw.note);
  expect(row.proof && row.opener !== ctx.actor && ends > ctx.at && ends - ctx.at <= 90 * 86400000,
    'recovery_approval', '恢复需独立核准、佐证和合规新期限');
  const fingerprint = uniqueKey(db, row.pub);
  db.run('UPDATE recoveries SET confirmed_by=?, ended=?, reason=? WHERE id=?', ctx.actor, ctx.at, note, row.id);
  db.run("UPDATE recoveries SET ended=?, reason='superseded' WHERE person=? AND ended IS NULL", ctx.at, who.id);
  db.run('UPDATE people SET suspended=NULL,reason=NULL WHERE id=?', who.id);
  return insert(db, ctx.id, who, row.pub, fingerprint, ctx.at, ends);
}

export function recoveryCancel(db, ctx, raw) {
  fields(raw, ['kind', 'recovery', 'note']);
  role(db, ctx.actor, ['guardian', 'registrar']);
  const { row } = openRecovery(db, raw.recovery, ctx.at);
  expect(ctx.actor === row.opener || role(db, ctx.actor, ['guardian']).role === 'guardian',
    'recovery_scope', '只有发起人或担保人能取消');
  db.run('UPDATE recoveries SET ended=?,reason=? WHERE id=?', ctx.at, text(raw.note), row.id);
  return { recovery: row.id, status: 'cancelled' };
}
