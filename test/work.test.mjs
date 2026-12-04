import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, declaration } from '../demo/fixture.mjs';
import { hash } from '../src/trust/values.mjs';
import { setup } from './support.mjs';

test('a returned revision can be replaced while the original audited decision remains', (t) => {
  const f = setup(t);
  const who = f.identity();
  const session = f.open(who, 'east-a');
  const first = f.item('first', who, session, 13);
  assert.throws(() => f.item('early-change', who, session, 14, { counter: 2, previous: first.id }), { code: 'revision_pending' });
  assert.throws(() => f.decide(first, 14, 'west-reviewer'), { code: 'room_scope' });
  assert.throws(() => f.put('wrong-material', 'reviewer', 14, { kind: 'review', declaration: first.id,
    material: hash('错误摘要'), decision: 'accept', note: '合成核验' }), { code: 'review_binding' });
  assert.equal(f.decide(first, 14, 'reviewer', 'return').decision, 'return');
  assert.throws(() => f.packet(first, 14), { code: 'issuance_approval' });
  assert.throws(() => f.item('no-change', who, session, 15, {
    material: first.material, previous: first.id, counter: 2,
  }), { code: 'revision_unchanged' });
  const second = f.item('second', who, session, 15, { previous: first.id, counter: 2, assistance: 'joint-review' });
  f.decide(second, 16);
  const confirmed = f.packet(second, 17, 'classroom');
  assert.equal(confirmed.body.revision, 2);
  assert.equal(confirmed.body.assistance, 'joint-review');
  const history = f.view('revisions', { room: 'east', person: who.id, topic: 'worksheet' }, 17);
  assert.deepEqual(history.items.map((row) => row.decision), ['return', 'accept']);
  assert.deepEqual(history.items.map((row) => row.certificateStatus), [null, 'current']);
  assert.equal(f.view('certificate-chain', { certificate: confirmed.body.id, material: second.material }, 17).proof.proofValid, true);
  assert.throws(() => f.view('certificate-chain', { certificate: confirmed.body.id, material: first.material }, 17),
    { code: 'chain_material' });
});

test('publication separates classroom and showcase audiences and never includes the person or seat', (t) => {
  const f = setup(t);
  const { who, session, statement, cert } = f.full();
  const other = f.item('different', who, session, 16, { counter: 2, topic: 'notes' });
  f.decide(other, 17);
  const second = f.packet(other, 18, 'classroom');
  assert.notEqual(second.body.alias, cert.body.alias);
  for (const packet of [cert, second]) {
    assert.ok(!JSON.stringify(packet).includes(who.id));
    assert.ok(!JSON.stringify(packet).includes('east-a'));
    assert.equal(packet.body.room, 'east');
  }
  assert.throws(() => f.view('verify', { certificate: second, audience: 'showcase' }, 18, 'checker'), { code: 'audience' });
  assert.throws(() => f.view('verify', { certificate: second, audience: 'classroom' }, 18, 'west-checker'), { code: 'room_scope' });
  const tampered = { ...cert, body: { ...cert.body, material: second.body.material } };
  assert.throws(() => f.view('verify', { certificate: tampered, audience: 'showcase' }, 18, 'checker'), { code: 'signature' });
  assert.equal(f.view('verify', { certificate: cert, audience: 'showcase' }, 18, 'checker').material, statement.material);
  assert.throws(() => f.packet(statement, 19, 'classroom'), { code: 'request_used' });
  assert.throws(() => f.put('another-issuance', 'reviewer', 19, { kind: 'issue', declaration: statement.id,
    audience: 'classroom', ends: at(200) }), { code: 'issuance_revision' });
});

test('accepted updates supersede receipts without removing their actual historical signatures', (t) => {
  const f = setup(t);
  const { who, session, statement, cert } = f.full();
  const receive = { kind: 'receipt', certificate: cert, audience: 'showcase', slot: 'first-review' };
  assert.throws(() => f.put('audit-receipt', 'audit', 16, receive), { code: 'role' });
  assert.equal(f.put('first-receipt', 'checker', 16, receive).status, 'current');
  assert.throws(() => f.put('retry-new-id', 'checker', 16, receive), { code: 'receipt_reused' });
  const next = f.item('second', who, session, 17, { counter: 2, previous: statement.id });
  assert.equal(f.view('verify', { certificate: cert, audience: 'showcase' }, 17).current, true);
  f.decide(next, 18);
  const beforeIssue = f.view('verify', { certificate: cert, audience: 'showcase' }, 18, 'checker');
  assert.equal(beforeIssue.status, 'superseded');
  assert.equal(beforeIssue.authentic, true);
  assert.throws(() => f.put('another-slot', 'checker', 19, { ...receive, slot: 'later' }), { code: 'certificate_inactive' });
  const packet = f.packet(next, 19);
  assert.equal(packet.body.alias, cert.body.alias);
  const history = f.view('receipts', { certificate: cert.body.id }, 20, 'checker');
  assert.equal(history.items[0].id, 'first-receipt');
  assert.equal(history.status, 'superseded');
  f.put('withdraw', 'reviewer', 20, { kind: 'revoke', certificate: packet.body.id, note: '关闭当前发行件' });
  assert.equal(f.view('verify', { certificate: packet, audience: 'showcase' }, 20).status, 'withdrawn');
  assert.equal(f.view('certificate-chain', { certificate: cert.body.id, material: statement.material }, 20).occasions, 1);
});

test('exhibit admission uses the authenticated alias and records completed arrivals after withdrawal', (t) => {
  const f = setup(t);
  const { who, session, cert } = f.full();
  const student = f.item('other', who, session, 16, { topic: 'notes', counter: 2 });
  f.decide(student, 17);
  const second = f.packet(student, 18);
  const event = { kind: 'exhibit', room: 'east', label: '主题练习展示', starts: at(22), ends: at(150),
    capacity: 2, desks: ['desk-b', 'desk-a'] };
  assert.throws(() => f.put('too-far', 'reviewer', 19, { ...event, ends: at(1900) }), { code: 'exhibit_window' });
  f.put('exhibit', 'reviewer', 19, event);
  const signIn = { kind: 'exhibit-checkin', exhibit: 'exhibit', desk: 'desk-a', certificate: cert };
  assert.throws(() => f.put('unapproved', 'checker', 22, signIn), { code: 'exhibit_closed' });
  f.put('approved', 'admin', 20, { kind: 'approve-exhibit', exhibit: 'exhibit', note: '已独立核准' });
  assert.throws(() => f.put('wrong', 'checker', 22, { ...signIn, desk: 'desk-c' }), { code: 'exhibit_desk' });
  assert.equal(f.put('registered', 'checker', 22, signIn).seatsLeft, 1);
  assert.throws(() => f.put('duplicate', 'checker', 23, { ...signIn, certificate: second, desk: 'desk-b' }), { code: 'exhibit_duplicate' });
  f.put('withdrawn', 'reviewer', 24, { kind: 'revoke', certificate: cert.body.id, note: '补查签发材料' });
  const ledger = f.view('exhibit', { exhibit: 'exhibit' }, 24, 'checker');
  assert.equal(ledger.attended, 1);
  assert.equal(ledger.items[0].current, false);
  assert.equal(ledger.items[0].desk, 'desk-a');
  assert.equal(f.view('audit', {}, 24).status, 'verified');
});

test('room closure ends pending access without discarding an already accepted record', (t) => {
  const f = setup(t);
  const { who, session, cert, statement } = f.full();
  const closed = f.put('room-closed', 'admin', 16, { kind: 'close-room', room: 'east', reason: '场地已经结束' });
  assert.deepEqual(closed.sessions, [session.session]);
  assert.throws(() => f.item('next', who, session, 16, { counter: 2, topic: 'new' }), { code: 'session_active' });
  assert.equal(f.view('verify', { certificate: cert, audience: 'showcase' }, 16).current, true);
  const historical = f.view('declaration-proof', { declaration: statement.id }, 17);
  assert.equal(historical.session, session.session);
  assert.equal(historical.proofValid, true);
  assert.equal(f.view('room', { room: 'east' }, 17).open, false);
});

test('real exhibit capacity remains consumed when a previously seen certificate becomes historical', (t) => {
  const f = setup(t);
  const a = f.identity();
  const b = f.identity('student-b', 'east', 6);
  const first = f.open(a, 'east-a', 'first', 10);
  const second = f.open(b, 'east-b', 'second', 12);
  const x = f.item('piece-a', a, first, 15);
  const y = f.item('piece-b', b, second, 16);
  f.decide(x, 17);
  f.decide(y, 18);
  const xc = f.packet(x, 19);
  const yc = f.packet(y, 20);
  assert.notEqual(xc.body.alias, yc.body.alias);
  f.put('one-seat', 'reviewer', 21, { kind: 'exhibit', room: 'east', label: '合成小型展场',
    starts: at(23), ends: at(50), capacity: 1, desks: ['desk-a'] });
  f.put('approved', 'admin', 22, { kind: 'approve-exhibit', exhibit: 'one-seat', note: '已核场地承诺' });
  const check = { kind: 'exhibit-checkin', exhibit: 'one-seat', desk: 'desk-a', certificate: xc };
  f.put('attended', 'checker', 23, check);
  f.put('pause', 'guardian', 24, { kind: 'suspend', person: a.id, reason: '审核现场身份资料' });
  assert.throws(() => f.put('second-arrival', 'checker', 25, { ...check, certificate: yc }), { code: 'exhibit_capacity' });
  const read = f.view('exhibit', { exhibit: 'one-seat' }, 25, 'checker');
  assert.equal(read.items[0].current, false);
  assert.equal(read.attended, 1);
  assert.equal(read.capacity, 1);
  f.put('close', 'admin', 26, { kind: 'close-exhibit', exhibit: 'one-seat', reason: '活动已经结束' });
  assert.throws(() => f.put('after-close', 'checker', 26, { ...check, certificate: yc }), { code: 'exhibit_closed' });
  assert.equal(f.view('exhibit', { exhibit: 'one-seat' }, 26).state, 'closed');
});
