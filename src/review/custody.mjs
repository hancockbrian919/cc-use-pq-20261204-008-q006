import { personBy, role, roomBy, roomRole } from '../identity/roster.mjs';
import { certificateBy, currentState } from '../work/certificates.mjs';
import { issuerGate } from '../identity/issuers.mjs';
import { code, expect, fields, integer, sha } from '../trust/values.mjs';
import { checkSignature } from '../trust/signatures.mjs';
import { declarationProof } from './status.mjs';

export function inspectRecovery(db, ctx, raw) {
  fields(raw, ['recovery']);
  role(db, ctx.actor, ['audit', 'guardian']);
  const id = code(raw.recovery);
  const entry = db.get('SELECT * FROM recoveries WHERE id=?', id);
  expect(entry, 'recovery_status', '没有此恢复申请');
  const person = personBy(db, entry.person);
  if (entry.proof) {
    const original = { recovery: entry.id, person: entry.person, epoch: entry.epoch,
      nonce: entry.nonce, expires: entry.expires };
    checkSignature(entry.pub, 'recovery', original, entry.proof);
  }
  const status = entry.confirmed_by ? 'confirmed' :
    entry.ended !== null ? 'cancelled' : ctx.at >= entry.expires ? 'expired' : entry.proof ? 'proved' : 'pending';
  let replacement = null;
  if (entry.confirmed_by) {
    const key = db.get('SELECT id,epoch,fingerprint,starts,ends,revoked,pub FROM credentials WHERE person=? AND fingerprint=?',
      entry.person, entry.fingerprint);
    expect(key && key.pub === entry.pub && key.epoch === entry.epoch && key.starts === entry.ended && entry.proof &&
      entry.opener !== entry.confirmed_by, 'recovery_binding', '恢复记录与新凭据的登记事实不符');
    replacement = { id: key.id, epoch: key.epoch, starts: key.starts, ends: key.ends, revoked: key.revoked };
  }
  return { recovery: entry.id, person: person.id, epoch: entry.epoch, currentEpoch: person.epoch,
    opened: entry.opened, expires: entry.expires, status, recordedProof: Boolean(entry.proof), replacement,
    preparedBy: entry.opener, confirmedBy: entry.confirmed_by };
}

export function certificateChain(db, ctx, raw) {
  fields(raw, ['certificate', 'material']);
  role(db, ctx.actor, ['audit']);
  const cert = certificateBy(db, raw.certificate);
  const packet = { body: JSON.parse(cert.body), signature: cert.signature };
  const { site } = db.get('SELECT site FROM settings');
  const issuer = db.get('SELECT * FROM issuers WHERE id=?', cert.issuer);
  expect(issuer, 'issuer_missing', '凭证缺少发行资格记录');
  checkSignature(issuer.public, 'certificate', packet.body, packet.signature);
  const proof = declarationProof(db, ctx, { declaration: cert.declaration });
  expect(packet.body.site === site && packet.body.id === cert.id && packet.body.room === proof.room &&
    packet.body.material === proof.material && packet.body.material === sha(raw.material) &&
    cert.reviewed_by === proof.reviewer && proof.decision === 'accept' && packet.body.alias === cert.pseudonym &&
    packet.body.audience === cert.audience && packet.body.issued === cert.issued && packet.body.expires === cert.expires &&
    packet.body.issuer === cert.issuer,
  'chain_material', '发行件与原身份声明和审核决定不一致');
  return { certificate: cert.id, issued: cert.issued, status: currentState(db, cert, ctx.at), withdrawnAt: cert.revoked,
    expires: cert.expires, signedMaterial: proof.material, scope: cert.audience, proof,
    issuer: { id: issuer.id, generation: issuer.generation, fingerprint: issuer.fingerprint },
    qualification: issuerGate(db, cert, ctx.at),
    occasions: db.get('SELECT COUNT(*) AS count FROM verifications WHERE certificate=?', cert.id).count,
    arrivals: db.get('SELECT COUNT(*) AS count FROM exhibit_arrivals WHERE certificate=?', cert.id).count };
}

export function seatHistory(db, ctx, raw) {
  fields(raw, ['room', 'seat'], ['after', 'limit']);
  const room = roomBy(db, raw.room);
  roomRole(db, ctx.actor, room.id, ['audit', 'witness']);
  const seat = db.get('SELECT id,room,disabled FROM seats WHERE id=?', code(raw.seat));
  expect(seat && seat.room === room.id, 'seat_scope', '工位不在查询课堂');
  const after = raw.after === undefined ? '' : code(raw.after);
  const limit = integer(raw.limit ?? 20, 1, 70);
  const entries = db.all('SELECT c.id,c.created,c.expires,c.proved,c.closed,c.reason,s.id AS session,s.opened,' +
    's.ended,s.reason AS endReason,s.expires AS sessionExpires,s.counter FROM challenges c LEFT JOIN sessions s ON s.challenge=c.id ' +
    'WHERE c.seat=? AND c.id>? ORDER BY c.id LIMIT ?', seat.id, after, limit + 1);
  const items = entries.slice(0, limit).map((item) => ({
    ...item, canStillProve: item.closed === null && item.expires > ctx.at,
    stillOccupied: item.session !== null && item.ended === null && item.sessionExpires > ctx.at,
  }));
  return { room: room.id, seat: seat.id, disabled: seat.disabled, items, next: entries.length > limit ? items.at(-1).id : null };
}
