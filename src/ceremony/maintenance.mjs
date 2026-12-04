import { seatBy } from './challenges.mjs';
import { liveRoom, roomBy, roomRole } from '../identity/roster.mjs';
import { code, expect, fields, integer, sha, text } from '../trust/values.mjs';

function caseBy(db, id) {
  const record = db.get('SELECT * FROM seat_repairs WHERE id=?', code(id));
  expect(record, 'repair', '没有此工位检查记录');
  return record;
}

export function recordSeatCheck(db, ctx, raw) {
  fields(raw, ['kind', 'seat', 'proof', 'note']);
  const seat = seatBy(db, raw.seat);
  roomRole(db, ctx.actor, seat.room, ['witness']);
  liveRoom(db, seat.room, ctx.at);
  expect(seat.disabled !== null, 'repair_state', '只有暂停使用的工位需要检查');
  expect(!db.get('SELECT id FROM seat_repairs WHERE seat=? AND hindered=? AND decision IS NULL', seat.id, seat.disabled),
    'repair_pending', '此工位已经提交待审核的检查');
  const proof = sha(raw.proof);
  expect(!db.get('SELECT id FROM seat_repairs WHERE proof=?', proof), 'repair_proof', '检查证据已经使用');
  db.run('INSERT INTO seat_repairs(id,seat,hindered,opened,proposer,proof,note) VALUES(?,?,?,?,?,?,?)',
    ctx.id, seat.id, seat.disabled, ctx.at, ctx.actor, proof, text(raw.note));
  return { repair: ctx.id, seat: seat.id, status: 'waiting', disabledAt: seat.disabled };
}

export function decideSeatCheck(db, ctx, raw) {
  fields(raw, ['kind', 'repair', 'proof', 'decision', 'note']);
  const repair = caseBy(db, raw.repair);
  const seat = seatBy(db, repair.seat);
  roomRole(db, ctx.actor, seat.room, ['admin']);
  const decision = raw.decision;
  expect(decision === 'accept' || decision === 'return', 'repair_choice', '需要检查决定');
  expect(repair.decision === null && ctx.actor !== repair.proposer && seat.disabled === repair.hindered &&
    sha(raw.proof) === repair.proof, 'repair_binding', '须针对当前停用和检查材料独立决定');
  if (decision === 'accept') {
    liveRoom(db, seat.room, ctx.at);
    db.run('UPDATE seats SET disabled=NULL WHERE id=?', seat.id);
  }
  db.run('UPDATE seat_repairs SET decision=?,decided=?,reviewer=?,review_note=? WHERE id=?',
    decision, ctx.at, ctx.actor, text(raw.note), repair.id);
  return { repair: repair.id, seat: seat.id, status: decision === 'accept' ? 'available' : 'returned' };
}

export function seatRepairView(db, ctx, raw) {
  fields(raw, ['room', 'seat'], ['after', 'limit']);
  const room = roomBy(db, raw.room);
  roomRole(db, ctx.actor, room.id, ['admin', 'audit', 'witness']);
  const seat = seatBy(db, raw.seat);
  expect(seat.room === room.id, 'seat_scope', '工位不属于此课堂');
  const after = raw.after === undefined ? '' : code(raw.after);
  const limit = integer(raw.limit ?? 20, 1, 60);
  const rows = db.all('SELECT id,opened,hindered,proposer,proof,decision,decided,reviewer FROM seat_repairs ' +
    'WHERE seat=? AND id>? ORDER BY id LIMIT ?', seat.id, after, limit + 1);
  const items = rows.slice(0, limit);
  return { seat: seat.id, disabled: seat.disabled, items, next: rows.length > limit ? items.at(-1).id : null };
}
