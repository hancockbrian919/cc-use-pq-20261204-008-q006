import { liveRoom, roomBy, roomRole } from '../identity/roster.mjs';
import { code, expect, fields, integer, ordered, text, utc } from '../trust/values.mjs';
import { certificateBy, checkCertificate, currentState } from './certificates.mjs';
import { issuerGate } from '../identity/issuers.mjs';
import { declarationBy } from './declarations.mjs';

function exhibitBy(db, id) {
  const exhibit = db.get('SELECT * FROM exhibits WHERE id=?', code(id));
  expect(exhibit, 'exhibit', '展评场次未登记');
  return exhibit;
}

function exhibitStatus(exhibit, at) {
  if (exhibit.closed !== null) return 'closed';
  if (!exhibit.approved_by) return 'waiting';
  if (at < exhibit.starts) return 'scheduled';
  if (at >= exhibit.ends) return 'elapsed';
  return 'open';
}

export function proposeExhibit(db, ctx, raw) {
  fields(raw, ['kind', 'room', 'label', 'starts', 'ends', 'capacity', 'desks']);
  const room = roomBy(db, raw.room);
  roomRole(db, ctx.actor, room.id, ['reviewer']);
  const starts = utc(raw.starts);
  const ends = utc(raw.ends);
  const capacity = integer(raw.capacity, 1, 80);
  expect(starts >= ctx.at && room.starts <= starts && starts < ends && ends <= room.ends && room.closed === null,
    'exhibit_window', '展评须在课堂开放时间内安排');
  const desks = ordered(raw.desks, 1, 12, code);
  const label = text(raw.label);
  db.run('INSERT INTO exhibits(id,room,label,starts,ends,capacity,owner) VALUES(?,?,?,?,?,?,?)',
    ctx.id, room.id, label, starts, ends, capacity, ctx.actor);
  for (const desk of desks) db.run('INSERT INTO exhibit_desks VALUES(?,?)', ctx.id, desk);
  return { exhibit: ctx.id, room: room.id, label, capacity, desks, status: 'waiting' };
}

export function openExhibit(db, ctx, raw) {
  fields(raw, ['kind', 'exhibit', 'note']);
  const exhibit = exhibitBy(db, raw.exhibit);
  roomRole(db, ctx.actor, exhibit.room, ['admin']);
  const room = roomBy(db, exhibit.room);
  expect(!exhibit.approved_by && exhibit.closed === null && ctx.at < exhibit.ends && room.closed === null,
    'exhibit_approval', '不能批准此展评场次');
  db.run('UPDATE exhibits SET approved_by=?,approval_note=? WHERE id=?', ctx.actor, text(raw.note), exhibit.id);
  return { exhibit: exhibit.id, status: exhibit.starts > ctx.at ? 'scheduled' : 'open' };
}

export function closeExhibit(db, ctx, raw) {
  fields(raw, ['kind', 'exhibit', 'reason']);
  const exhibit = exhibitBy(db, raw.exhibit);
  roomRole(db, ctx.actor, exhibit.room, ['admin']);
  expect(exhibit.closed === null, 'exhibit_closed', '场次已关闭');
  db.run('UPDATE exhibits SET closed=?,close_note=? WHERE id=?', ctx.at, text(raw.reason), exhibit.id);
  return { exhibit: exhibit.id, status: 'closed' };
}

export function exhibitCheckin(db, ctx, raw) {
  fields(raw, ['kind', 'exhibit', 'desk', 'certificate']);
  const exhibit = exhibitBy(db, raw.exhibit);
  roomRole(db, ctx.actor, exhibit.room, ['verifier']);
  liveRoom(db, exhibit.room, ctx.at);
  expect(exhibitStatus(exhibit, ctx.at) === 'open', 'exhibit_closed', '场次当前不受理签到');
  const desk = code(raw.desk);
  expect(db.get('SELECT desk FROM exhibit_desks WHERE exhibit=? AND desk=?', exhibit.id, desk),
    'exhibit_desk', '本工位不办理该场次');
  const verified = checkCertificate(db, ctx.actor, raw.certificate, 'showcase', ctx.at);
  expect(verified.current && raw.certificate.body.room === exhibit.room, 'exhibit_certificate', '凭证未获当前场次受理资格');
  expect(verified.qualification.admissible, 'issuer_qualification',
    verified.qualification.message ?? '发行资格更替窗口或提前停用不允许新受理');
  expect(!db.get('SELECT id FROM exhibit_arrivals WHERE exhibit=? AND alias=?', exhibit.id, verified.alias),
    'exhibit_duplicate', '此课内身份已经到场');
  const used = db.get('SELECT COUNT(*) AS used FROM exhibit_arrivals WHERE exhibit=?', exhibit.id).used;
  expect(used < exhibit.capacity, 'exhibit_capacity', '场次已经满员');
  db.run('INSERT INTO exhibit_arrivals VALUES(?,?,?,?,?,?,?)', ctx.id, exhibit.id, desk,
    verified.id, verified.alias, ctx.actor, ctx.at);
  return { exhibit: exhibit.id, checkin: ctx.id, desk, alias: verified.alias, seatsLeft: exhibit.capacity - used - 1 };
}

export function exhibitView(db, ctx, raw) {
  fields(raw, ['exhibit'], ['after', 'limit']);
  const exhibit = exhibitBy(db, raw.exhibit);
  roomRole(db, ctx.actor, exhibit.room, ['admin', 'reviewer', 'verifier', 'audit']);
  const after = raw.after === undefined ? '' : code(raw.after);
  const limit = integer(raw.limit ?? 25, 1, 60);
  const hits = db.all('SELECT id,desk,certificate,alias,verifier,checked FROM exhibit_arrivals ' +
    'WHERE exhibit=? AND id>? ORDER BY id LIMIT ?', exhibit.id, after, limit + 1);
  const items = hits.slice(0, limit).map((item) => {
    const cert = certificateBy(db, item.certificate);
    return {
      ...item, current: currentState(db, cert, ctx.at) === 'current',
      issuer: { id: cert.issuer }, qualification: issuerGate(db, cert, ctx.at),
    };
  });
  const { used } = db.get('SELECT COUNT(*) AS used FROM exhibit_arrivals WHERE exhibit=?', exhibit.id);
  const room = roomBy(db, exhibit.room);
  return { exhibit: exhibit.id, room: room.id, label: exhibit.label,
    state: room.closed === null ? exhibitStatus(exhibit, ctx.at) : 'closed',
    capacity: exhibit.capacity, attended: used, items, next: hits.length > limit ? items.at(-1).id : null };
}
