import { checkSignature } from '../trust/signatures.mjs';
import { code, expect, fields, integer, text } from '../trust/values.mjs';
import { activeMember, liveRoom, roomRole } from '../identity/roster.mjs';
import { usableCredential } from '../identity/credentials.mjs';

export function sessionBy(db, id) {
  const item = db.get('SELECT * FROM sessions WHERE id=?', code(id));
  expect(item, 'session', '会话未登记');
  return item;
}

export function activeSession(db, id, actor, at) {
  const session = sessionBy(db, id);
  expect(session.person === actor && session.ended === null && at < session.expires,
    'session_active', '本身份没有可用的现场会话');
  const person = activeMember(db, session.person, session.room);
  liveRoom(db, session.room, at);
  expect(session.epoch === person.epoch, 'session_epoch', '会话所属身份代次已经失效');
  const credential = usableCredential(db, person, session.credential, at);
  expect(db.get('SELECT disabled FROM seats WHERE id=?', session.seat)?.disabled === null, 'seat_closed', '工位已停用');
  return { session, credential };
}

export function authorizeAct(db, ctx, raw, action) {
  const { session, credential } = activeSession(db, raw.session, ctx.actor, ctx.at);
  const counter = integer(raw.counter, 1, 1000000);
  expect(counter === session.counter + 1, 'session_counter', '动作序号不是会话中的下一项');
  checkSignature(credential.pub, 'session-act',
    { action, request: ctx.id, session: session.id, person: session.person, room: session.room, epoch: session.epoch, counter },
    raw.signature);
  db.run('UPDATE sessions SET counter=? WHERE id=?', counter, session.id);
  return session;
}

export function endSession(db, ctx, raw) {
  fields(raw, ['kind', 'session', 'reason']);
  const session = sessionBy(db, raw.session);
  roomRole(db, ctx.actor, session.room, ['witness', 'admin']);
  expect(session.ended === null, 'session_ended', '该会话已经结束');
  db.run('UPDATE sessions SET ended=?,reason=? WHERE id=?', ctx.at, text(raw.reason), session.id);
  return { session: session.id, status: 'ended', seat: session.seat };
}

export function closeMany(db, ctx, scope, value, reason) {
  const columns = new Set(['person', 'room', 'seat']);
  expect(columns.has(scope), 'scope', '收尾范围不正确');
  const sessions = db.all('SELECT id FROM sessions WHERE ' + scope + '=? AND ended IS NULL ORDER BY id', value);
  const challenges = db.all('SELECT id FROM challenges WHERE ' + scope + '=? AND closed IS NULL ORDER BY id', value);
  db.run('UPDATE sessions SET ended=?,reason=? WHERE ' + scope + '=? AND ended IS NULL', ctx.at, reason, value);
  db.run('UPDATE challenges SET closed=?,reason=? WHERE ' + scope + '=? AND closed IS NULL', ctx.at, reason, value);
  return { sessions: sessions.map((row) => row.id), challenges: challenges.map((row) => row.id) };
}

export function sweepSeats(db, ctx, raw) {
  fields(raw, ['kind', 'room'], ['after', 'limit']);
  const room = code(raw.room);
  roomRole(db, ctx.actor, room, ['witness', 'admin']);
  const after = raw.after === undefined ? '' : code(raw.after);
  const limit = integer(raw.limit ?? 25, 1, 100);
  const pending = db.all('SELECT id FROM seats WHERE room=? AND id>? ORDER BY id LIMIT ?', room, after, limit + 1);
  const done = [];
  for (const { id } of pending.slice(0, limit)) {
    const ended = db.run("UPDATE sessions SET ended=?,reason='elapsed' WHERE seat=? AND expires<=? AND ended IS NULL",
      ctx.at, id, ctx.at).changes;
    const expired = db.run("UPDATE challenges SET closed=?,reason='elapsed' WHERE seat=? AND expires<=? AND closed IS NULL",
      ctx.at, id, ctx.at).changes;
    if (ended || expired) done.push({ seat: id, ended, expired });
  }
  return { room, done, next: pending.length > limit ? pending[limit - 1].id : null };
}

export function exitSession(db, ctx, raw) {
  fields(raw, ['kind', 'session', 'counter', 'signature', 'reason']);
  const reason = text(raw.reason);
  const session = authorizeAct(db, ctx, raw, { kind: 'exit', reason });
  db.run("UPDATE sessions SET ended=?,reason='signed-out' WHERE id=?", ctx.at, session.id);
  return { session: session.id, seat: session.seat, status: 'ended', at: ctx.at };
}
