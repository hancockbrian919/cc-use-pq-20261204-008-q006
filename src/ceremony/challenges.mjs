import { usableCredential } from '../identity/credentials.mjs';
import { activeMember, liveRoom, roomRole } from '../identity/roster.mjs';
import { checkSignature } from '../trust/signatures.mjs';
import { code, expect, fields, hash, random, text } from '../trust/values.mjs';

export function seatBy(db, id) {
  const seat = db.get('SELECT * FROM seats WHERE id=?', code(id));
  expect(seat, 'seat', '工位未登记');
  return seat;
}

function current(db, raw, now) {
  const row = db.get('SELECT * FROM challenges WHERE id=?', code(raw));
  expect(row && row.closed === null && now < row.expires, 'challenge_time', '挑战不存在、已过时或已处理');
  const room = liveRoom(db, row.room, now);
  const person = activeMember(db, row.person, row.room);
  const credential = usableCredential(db, person, row.credential, now);
  expect(row.epoch === person.epoch && seatBy(db, row.seat).disabled === null, 'challenge_binding', '挑战场域发生变化');
  return { row, room, credential };
}

function vacant(db, person, seat, at) {
  expect(!db.get('SELECT id FROM sessions WHERE (seat=? OR person=?) AND ended IS NULL AND expires>? LIMIT 1',
    seat, person, at), 'seat_in_use', '此工位或身份已有活动会话');
}

function challengeBody(row, site) {
  return {
    site, challenge: row.id, person: row.person, room: row.room, seat: row.seat,
    credential: row.credential, epoch: row.epoch, nonce: row.nonce, expires: row.expires,
  };
}

export function startChallenge(db, ctx, raw) {
  fields(raw, ['kind', 'person', 'room', 'seat', 'credential']);
  const room = liveRoom(db, raw.room, ctx.at);
  roomRole(db, ctx.actor, room.id, ['witness']);
  const person = activeMember(db, raw.person, room.id);
  const seat = seatBy(db, raw.seat);
  expect(seat.room === room.id && seat.disabled === null, 'seat_scope', '工位不属于可用课堂');
  const credential = usableCredential(db, person, raw.credential, ctx.at);
  vacant(db, person.id, seat.id, ctx.at);
  expect(!db.get('SELECT id FROM challenges WHERE (seat=? OR person=?) AND closed IS NULL AND expires>? LIMIT 1',
    seat.id, person.id, ctx.at), 'challenge_pending', '工位或身份已有待处理挑战');
  const row = {
    id: ctx.id, person: person.id, room: room.id, seat: seat.id, credential: credential.id,
    epoch: person.epoch, nonce: random(), expires: Math.min(ctx.at + 90000, room.ends, credential.ends),
  };
  db.run('INSERT INTO challenges(id,person,room,seat,credential,epoch,nonce,created,expires) VALUES(?,?,?,?,?,?,?,?,?)',
    row.id, row.person, row.room, row.seat, row.credential, row.epoch, row.nonce, ctx.at, row.expires);
  return challengeBody(row, ctx.site);
}

export function proveChallenge(db, ctx, raw) {
  fields(raw, ['kind', 'challenge', 'signature']);
  const { row, credential } = current(db, raw.challenge, ctx.at);
  expect(row.person === ctx.actor && row.proved === null, 'challenge_actor', '须由挑战的本人提交一次证明');
  checkSignature(credential.pub, 'presence', challengeBody(row, ctx.site), raw.signature);
  db.run('UPDATE challenges SET proved=?,proof=? WHERE id=?', ctx.at, raw.signature, row.id);
  return { challenge: row.id, status: 'waiting-witness', proof: hash(raw.signature) };
}

export function witnessChallenge(db, ctx, raw) {
  fields(raw, ['kind', 'challenge', 'proof', 'note']);
  const { row, room, credential } = current(db, raw.challenge, ctx.at);
  roomRole(db, ctx.actor, row.room, ['witness']);
  expect(row.proved !== null && raw.proof === hash(row.proof), 'witness_proof', '见证人须确认本人已提交的原证明');
  vacant(db, row.person, row.seat, ctx.at);
  const expires = Math.min(ctx.at + room.ttl, room.ends, credential.ends);
  text(raw.note);
  db.run("UPDATE challenges SET closed=?,reason='witnessed' WHERE id=?", ctx.at, row.id);
  db.run('INSERT INTO sessions(id,challenge,person,room,seat,credential,epoch,witness,opened,expires) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ctx.id, row.id, row.person, row.room, row.seat, row.credential, row.epoch, ctx.actor, ctx.at, expires);
  return { session: ctx.id, person: row.person, room: row.room, seat: row.seat, epoch: row.epoch, expires };
}

export function cancelChallenge(db, ctx, raw) {
  fields(raw, ['kind', 'challenge', 'reason']);
  const { row } = current(db, raw.challenge, ctx.at);
  roomRole(db, ctx.actor, row.room, ['witness']);
  db.run('UPDATE challenges SET closed=?,reason=? WHERE id=?', ctx.at, text(raw.reason), row.id);
  return { challenge: row.id, status: 'cancelled' };
}
