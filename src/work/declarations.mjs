import { authorizeAct, sessionBy } from '../ceremony/sessions.mjs';
import { activeMember, roomRole } from '../identity/roster.mjs';
import { code, expect, fields, one, sha, text } from '../trust/values.mjs';

const choices = ['none-declared', 'assisted', 'joint-review'];

export function declarationBy(db, id) {
  const record = db.get('SELECT * FROM declarations WHERE id=?', code(id));
  expect(record, 'declaration', '未登记的作品声明');
  return record;
}

export function recordDeclaration(db, ctx, raw) {
  fields(raw, ['kind', 'session', 'counter', 'signature', 'topic', 'material', 'assistance', 'previous']);
  const topic = code(raw.topic);
  const material = sha(raw.material);
  const assistance = one(raw.assistance, choices);
  const previous = raw.previous === null ? null : code(raw.previous);
  const action = { kind: 'declare', topic, material, assistance, previous };
  const session = authorizeAct(db, ctx, raw, action);
  const last = db.get('SELECT id,revision,material,assistance,decision FROM declarations WHERE person=? AND room=? AND topic=? ORDER BY revision DESC LIMIT 1',
    session.person, session.room, topic);
  expect((last?.id ?? null) === previous, 'revision_parent', '请在最新已收录声明基础上提交');
  expect(!last || last.decision !== null, 'revision_pending', '上份声明仍等待独立审核');
  expect(!last || last.material !== material || last.assistance !== assistance, 'revision_unchanged', '修订没有实际变化');
  const revision = (last?.revision ?? 0) + 1;
  db.run('INSERT INTO declarations(id,person,room,session,topic,revision,previous,material,assistance,author_signature,counter,submitted) ' +
    'VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', ctx.id, session.person, session.room, session.id, topic, revision, previous,
    material, assistance, raw.signature, raw.counter, ctx.at);
  return { id: ctx.id, revision, room: session.room, status: 'waiting-review', material };
}

export function decideDeclaration(db, ctx, raw) {
  fields(raw, ['kind', 'declaration', 'material', 'decision', 'note']);
  const item = declarationBy(db, raw.declaration);
  roomRole(db, ctx.actor, item.room, ['reviewer']);
  const session = sessionBy(db, item.session);
  expect(ctx.actor !== session.witness && ctx.actor !== item.person, 'independent', '审核人需要独立');
  expect(item.decision === null && sha(raw.material) === item.material, 'review_binding', '审核材料已决定或摘要不符');
  const decision = one(raw.decision, ['accept', 'return']);
  if (decision === 'accept') {
    const person = activeMember(db, item.person, item.room);
    expect(person.epoch === session.epoch, 'review_epoch', '身份已更新，旧会话待审核材料不能批准');
  }
  db.run('UPDATE declarations SET reviewer=?,decision=?,decided=?,note=? WHERE id=?',
    ctx.actor, decision, ctx.at, text(raw.note), item.id);
  return { id: item.id, decision, revision: item.revision };
}
