import { code, expect, fields, integer, one, ordered, text, utc } from '../trust/values.mjs';

export function staff(db, id) {
  const member = db.get('SELECT * FROM staff WHERE id=?', code(id));
  expect(member, 'staff', '未登记的教务人员');
  return member;
}

export function role(db, actor, allowed) {
  const entry = staff(db, actor);
  expect(allowed.includes(entry.role), 'role', '教务人员没有所需职责');
  return entry;
}

export function roomRole(db, actor, room, allowed) {
  const member = role(db, actor, allowed);
  expect(member.role === 'admin' || member.role === 'audit' ||
    db.get('SELECT staff FROM room_staff WHERE room=? AND staff=?', room, actor),
  'room_scope', '教务人员不负责此课堂');
  return member;
}

export function roomBy(db, id) {
  const room = db.get('SELECT * FROM rooms WHERE id=?', code(id));
  expect(room, 'room', '课堂未登记');
  return room;
}

export function liveRoom(db, id, at) {
  const room = roomBy(db, id);
  expect(room.closed === null && room.starts <= at && at < room.ends, 'room_time', '课堂办理未开放');
  return room;
}

export function personBy(db, id) {
  const entry = db.get('SELECT * FROM people WHERE id=?', code(id));
  expect(entry, 'person', '教学身份未登记');
  return entry;
}

export function activeMember(db, person, room) {
  const membership = db.get('SELECT * FROM memberships WHERE person=? AND room=?', person, room);
  expect(membership && membership.removed === null, 'member', '该身份不具备此课堂当前成员资格');
  const entry = personBy(db, person);
  expect(entry.suspended === null, 'suspended', '教学身份已暂停');
  return entry;
}

export function addRoom(db, ctx, raw) {
  fields(raw, ['kind', 'title', 'starts', 'ends', 'sessionSeconds', 'staff', 'seats']);
  role(db, ctx.actor, ['admin']);
  const starts = utc(raw.starts);
  const ends = utc(raw.ends);
  expect(starts >= ctx.at && ends > starts && ends - starts <= 2 * 86400000, 'room_time', '课堂窗口不正确');
  const assigned = ordered(raw.staff, 2, 15, code);
  const roles = new Set(assigned.map((member) => role(db, member, ['witness', 'reviewer', 'verifier']).role));
  expect(roles.has('witness') && roles.has('reviewer') && roles.has('verifier'),
    'room_staff', '课堂需要见证人、审核人和核验人');
  expect(Array.isArray(raw.seats) && raw.seats.length > 0 && raw.seats.length <= 35, 'seats', '工位数量不正确');
  const seats = raw.seats.map((row) => {
    fields(row, ['id', 'label']);
    return { id: code(row.id), label: text(row.label) };
  });
  expect(new Set(seats.map((row) => row.id)).size === seats.length &&
    seats.every((row) => !db.get('SELECT id FROM seats WHERE id=?', row.id)), 'seat_used', '工位代号已用');
  db.run('INSERT INTO rooms VALUES(?,?,?,?,?,NULL)', ctx.id, starts, ends, integer(raw.sessionSeconds, 30, 3600) * 1000, text(raw.title));
  for (const member of assigned) db.run('INSERT INTO room_staff VALUES(?,?)', ctx.id, member);
  for (const seat of seats) db.run('INSERT INTO seats VALUES(?,?,?,NULL)', seat.id, ctx.id, seat.label);
  return { room: ctx.id, starts, ends, seats: seats.map((row) => row.id) };
}

export function enroll(db, ctx, raw) {
  fields(raw, ['kind', 'label']);
  role(db, ctx.actor, ['registrar']);
  expect(!db.get('SELECT id FROM staff WHERE id=?', ctx.id), 'person_namespace', '教学身份代号不能与教务人员相同');
  db.run('INSERT INTO people(id,label,enrolled_by) VALUES(?,?,?)', ctx.id, text(raw.label), ctx.actor);
  return { person: ctx.id, epoch: 1 };
}

export function admit(db, ctx, raw) {
  fields(raw, ['kind', 'person', 'room']);
  role(db, ctx.actor, ['registrar']);
  const person = personBy(db, raw.person);
  const room = roomBy(db, raw.room);
  expect(person.suspended === null && room.closed === null && ctx.at < room.ends, 'admission', '不能建立此成员资格');
  expect(!db.get('SELECT person FROM memberships WHERE person=? AND room=?', person.id, room.id),
    'admission', '此身份已经办理过该课堂资格');
  db.run('INSERT INTO memberships VALUES(?,?,?,NULL)', person.id, room.id, ctx.at);
  return { person: person.id, room: room.id, status: 'admitted' };
}

export function seedStaff(db, rows) {
  expect(Array.isArray(rows) && rows.length >= 7 && rows.length <= 70, 'staff', '教务名册数量无效');
  const seen = new Set();
  const roles = ['admin', 'registrar', 'guardian', 'witness', 'reviewer', 'verifier', 'audit'];
  const counts = Object.fromEntries(roles.map((entry) => [entry, 0]));
  for (const raw of rows) {
    fields(raw, ['id', 'role']);
    const id = code(raw.id);
    expect(!seen.has(id), 'staff', '人员代号重复');
    seen.add(id);
    const duty = one(raw.role, roles);
    counts[duty] += 1;
    db.run('INSERT INTO staff VALUES(?,?)', id, duty);
  }
  expect(Object.values(counts).every((count) => count >= 1), 'staff', '缺少独立角色');
}
