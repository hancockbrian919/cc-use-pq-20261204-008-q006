import { closeMany } from '../ceremony/sessions.mjs';
import { seatBy } from '../ceremony/challenges.mjs';
import { expect, fields, text } from '../trust/values.mjs';
import { personBy, role, roomBy, roomRole } from './roster.mjs';

export function suspendPerson(db, ctx, raw) {
  fields(raw, ['kind', 'person', 'reason']);
  role(db, ctx.actor, ['guardian']);
  const who = personBy(db, raw.person);
  expect(who.suspended === null, 'suspended', '身份已暂停');
  const reason = text(raw.reason);
  db.run('UPDATE people SET epoch=epoch+1,suspended=?,reason=? WHERE id=?', ctx.at, reason, who.id);
  const invalidated = db.all('SELECT id FROM credentials WHERE person=? AND revoked IS NULL', who.id);
  db.run('UPDATE credentials SET revoked=? WHERE person=? AND revoked IS NULL', ctx.at, who.id);
  const closed = closeMany(db, ctx, 'person', who.id, 'identity-suspended');
  return { person: who.id, epoch: who.epoch + 1, ...closed, credentials: invalidated.map((entry) => entry.id) };
}

export function removeMember(db, ctx, raw) {
  fields(raw, ['kind', 'person', 'room', 'note']);
  role(db, ctx.actor, ['registrar']);
  const person = personBy(db, raw.person).id;
  const room = roomBy(db, raw.room).id;
  text(raw.note);
  const changed = db.run('UPDATE memberships SET removed=? WHERE person=? AND room=? AND removed IS NULL',
    ctx.at, person, room).changes;
  expect(changed === 1, 'member', '没有可终止的课堂成员资格');
  const sessions = db.run("UPDATE sessions SET ended=?,reason='membership-removed' WHERE person=? AND room=? AND ended IS NULL",
    ctx.at, person, room).changes;
  const challenges = db.run("UPDATE challenges SET closed=?,reason='membership-removed' WHERE person=? AND room=? AND closed IS NULL",
    ctx.at, person, room).changes;
  return { person, room, sessions, challenges };
}

export function disableSeat(db, ctx, raw) {
  fields(raw, ['kind', 'seat', 'reason']);
  const seat = seatBy(db, raw.seat);
  roomRole(db, ctx.actor, seat.room, ['admin', 'witness']);
  expect(seat.disabled === null, 'seat_closed', '工位已停用');
  const reason = text(raw.reason);
  const last = db.get('SELECT MAX(hindered) AS at FROM seat_repairs WHERE seat=? AND decision=\'accept\'', seat.id);
  expect(last.at !== ctx.at, 'seat_transition', '重新开放和再次停用需要可区分的时点');
  db.run('UPDATE seats SET disabled=? WHERE id=?', ctx.at, seat.id);
  return { seat: seat.id, reason, ...closeMany(db, ctx, 'seat', seat.id, 'seat-disabled') };
}

export function closeRoom(db, ctx, raw) {
  fields(raw, ['kind', 'room', 'reason']);
  const room = roomBy(db, raw.room);
  roomRole(db, ctx.actor, room.id, ['admin']);
  expect(room.closed === null, 'room_closed', '课堂已关闭');
  const reason = text(raw.reason);
  db.run('UPDATE rooms SET closed=? WHERE id=?', ctx.at, room.id);
  return { room: room.id, reason, ...closeMany(db, ctx, 'room', room.id, 'room-closed') };
}
