import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, declaration, signedAct } from '../demo/fixture.mjs';
import { makeKey, signBody } from '../src/trust/signatures.mjs';
import { hash } from '../src/trust/values.mjs';
import { setup } from './support.mjs';

test('membership and custodian boundaries prevent issuance to another room or person', (t) => {
  const f = setup(t);
  const who = f.identity();
  const raw = { kind: 'challenge', person: who.id, room: 'east', seat: 'east-a', credential: who.credential };
  assert.throws(() => f.put('before', 'host', 9, raw), { code: 'room_time' });
  assert.throws(() => f.put('wrong-host', 'west-host', 10, raw), { code: 'room_scope' });
  assert.throws(() => f.put('wrong-seat', 'host', 10, { ...raw, seat: 'west-a' }), { code: 'seat_scope' });
  assert.throws(() => f.put('no-admission', 'west-host', 10, { ...raw, room: 'west', seat: 'west-a' }), { code: 'member' });
  assert.throws(() => f.put('other-key', 'guardian', 10, { kind: 'bind', person: who.id,
    publicKey: makeKey().publicKey, ends: at(100) }), { code: 'binding' });
  const opened = f.put('allowed', 'host', 10, raw);
  assert.equal(opened.room, 'east');
  assert.ok(opened.nonce);
  const publicView = f.view('room', { room: 'east', limit: 1 }, 10, 'host');
  assert.equal(publicView.items[0].phase, 'waiting');
  assert.equal(publicView.next, 'east-a');
  assert.equal('person' in publicView.items[0], false);
  assert.throws(() => f.view('room', { room: 'east' }, 10, 'checker'), { code: 'role' });
});

test('signature proof binds the single challenge, seat, presented key, and actual witness', (t) => {
  const f = setup(t);
  const who = f.identity();
  const other = f.identity('student-b', 'east', 6);
  const operation = { kind: 'challenge', person: who.id, room: 'east', seat: 'east-a', credential: who.credential };
  const opened = f.put('challenge', 'host', 10, operation);
  assert.throws(() => f.put('competing', 'host', 10, { ...operation, person: other.id, credential: other.credential }),
    { code: 'challenge_pending' });
  assert.throws(() => f.put('other-seat', 'host', 10, { ...operation, seat: 'east-b' }), { code: 'challenge_pending' });
  const prove = { kind: 'prove', challenge: opened.challenge, signature: signBody(who.key.privateKey, 'presence', opened) };
  assert.throws(() => f.put('before-proof', 'host', 10, { kind: 'witness', challenge: opened.challenge,
    proof: hash(prove.signature), note: '独立见证' }), { code: 'witness_proof' });
  assert.throws(() => f.put('wrong-person', other.id, 11, prove), { code: 'challenge_actor' });
  assert.throws(() => f.put('wrong-scope', who.id, 11, { ...prove,
    signature: signBody(who.key.privateKey, 'presence', { ...opened, seat: 'east-b' }) }), { code: 'signature' });
  assert.throws(() => f.put('wrong-key', who.id, 11, { ...prove,
    signature: signBody(other.key.privateKey, 'presence', opened) }), { code: 'signature' });
  const result = f.put('proved', who.id, 11, prove);
  assert.throws(() => f.put('again', who.id, 11, prove), { code: 'challenge_actor' });
  assert.equal(f.view('room', { room: 'east' }, 11).items[0].waitingWitness, true);
  assert.throws(() => f.put('other-witness', 'west-host', 12, { kind: 'witness', challenge: opened.challenge,
    proof: result.proof, note: '独立见证' }), { code: 'room_scope' });
  const session = f.put('session', 'host', 12, { kind: 'witness', challenge: opened.challenge,
    proof: result.proof, note: '独立见证' });
  assert.equal(session.seat, 'east-a');
  assert.equal(f.view('room', { room: 'east' }, 12).items[0].phase, 'occupied');
  assert.throws(() => f.put('used-challenge', 'host', 12, { kind: 'witness', challenge: opened.challenge,
    proof: result.proof, note: '尝试重复' }), { code: 'challenge_time' });
});

test('failed signed actions rollback the next counter and exact retries return the same transaction', (t) => {
  const f = setup(t);
  const { who, session } = f.full();
  const badScope = { ...declaration('other', session, who, { counter: 2, topic: 'novel' }), material: hash('改动') };
  const before = f.view('audit', {}, 15);
  assert.throws(() => f.put('other', who.id, 16, badScope), { code: 'signature' });
  assert.throws(() => f.item('skip', who, session, 16, { counter: 3, topic: 'novel' }), { code: 'session_counter' });
  assert.throws(() => f.item('wrong-parent', who, session, 16, { counter: 2, previous: 'missing' }), { code: 'revision_parent' });
  assert.deepEqual(f.view('audit', {}, 16), before);
  const action = declaration('novel', session, who, { counter: 2, topic: 'novel' });
  const saved = f.submit('novel', who.id, 16, action);
  assert.equal(saved.result.revision, 1);
  assert.equal(saved.duplicate, false);
  assert.deepEqual(f.submit('novel', who.id, 17, action), { ...saved, duplicate: true });
  assert.throws(() => f.submit('novel', 'student-b', 17, action), { code: 'request_used' });
  const replay = { ...action, previous: null };
  assert.throws(() => f.submit('elsewhere', who.id, 17, replay), { code: 'session_counter' });
  const exit = signedAct('exit', session, who, 3, { kind: 'exit', reason: '完成工作离开' });
  assert.equal(f.put('exit', who.id, 18, exit).status, 'ended');
  assert.equal(f.view('room', { room: 'east' }, 18).items[0].phase, 'available');
  assert.throws(() => f.item('expired', who, session, 18, { counter: 4, topic: 'novel' }), { code: 'session_active' });
  assert.equal(f.view('seat-history', { room: 'east', seat: 'east-a' }, 18).items[0].endReason, 'signed-out');
});

test('expiration and seat sweep release capacity without authorizing expired proofs', (t) => {
  const f = setup(t, { room: { sessionSeconds: 30 } });
  const a = f.identity();
  const b = f.identity('student-b', 'east', 6);
  const session = f.open(a, 'east-a', 'early', 10);
  const raw = { kind: 'challenge', person: b.id, room: 'east', seat: 'east-a', credential: b.credential };
  assert.throws(() => f.put('occupied', 'host', 41, raw), { code: 'seat_in_use' });
  assert.throws(() => f.item('timeout', a, session, 42), { code: 'session_active' });
  const after = f.put('next', 'host', 42, raw);
  assert.equal(after.seat, 'east-a');
  const expired = f.put('sweep-a', 'host', 132, { kind: 'sweep', room: 'east', limit: 1 });
  assert.equal(expired.next, 'east-a');
  assert.deepEqual(expired.done, [{ seat: 'east-a', ended: 1, expired: 1 }]);
  assert.throws(() => f.put('late-proof', b.id, 132, { kind: 'prove', challenge: after.challenge,
    signature: signBody(b.key.privateKey, 'presence', after) }), { code: 'challenge_time' });
  const page = f.put('sweep-b', 'host', 132, { kind: 'sweep', room: 'east', after: expired.next });
  assert.deepEqual(page.done, []);
  assert.equal(f.view('room', { room: 'east' }, 132).items[0].phase, 'available');
});

test('isolated workstations only reopen after independent review of unique evidence', (t) => {
  const f = setup(t);
  const who = f.identity();
  const active = f.open(who, 'east-a');
  const paused = f.put('seat-off', 'host', 14, { kind: 'disable-seat', seat: 'east-a', reason: '现场清理' });
  assert.deepEqual(paused.sessions, [active.session]);
  assert.equal(f.view('room', { room: 'east' }, 14).items[0].phase, 'disabled');
  const check = { kind: 'seat-check', seat: 'east-a', proof: hash('现场检查'), note: '合成工位复核' };
  const made = f.put('check', 'host', 15, check);
  const decision = { kind: 'review-seat-check', repair: made.repair, proof: check.proof, decision: 'accept', note: '准予复开' };
  assert.throws(() => f.put('not-admin', 'host', 16, decision), { code: 'role' });
  assert.throws(() => f.put('wrong-proof', 'admin', 16, { ...decision, proof: hash('另一份') }), { code: 'repair_binding' });
  assert.equal(f.put('allowed', 'admin', 16, decision).status, 'available');
  const history = f.view('seat-checks', { room: 'east', seat: 'east-a' }, 16);
  assert.equal(history.items[0].hindered, Date.parse(at(14)));
  assert.equal(history.items[0].reviewer, 'admin');
  assert.throws(() => f.item('old-still-invalid', who, active, 16), { code: 'session_active' });
  assert.notEqual(f.open(who, 'east-a', 'after', 17).session, active.session);
});

test('redirected signed actions are rejected before consuming another session counter', (t) => {
  const f = setup(t);
  const who = f.identity();
  const current = f.open(who, 'east-a');
  const signed = declaration('reserved', current, who);
  assert.throws(() => f.put('redirected', who.id, 13, signed), { code: 'signature' });
  assert.throws(() => f.put('reserved', who.id, 13, { ...signed, kind: 'exit', reason: '请求退出' }), { code: 'unexpected' });
  const original = f.put('reserved', who.id, 13, signed);
  assert.equal(original.revision, 1);
  const exit = signedAct('abandon', current, who, 2, { kind: 'exit', reason: '离开工位' });
  assert.throws(() => f.put('abandon', who.id, 14, { ...exit, reason: '展厅交接' }), { code: 'signature' });
  assert.equal(f.put('abandon', who.id, 14, exit).at, Date.parse(at(14)));
  assert.equal(f.view('seat-history', { room: 'east', seat: 'east-a' }, 14).items[0].counter, 2);
  assert.equal(f.view('audit', {}, 14).status, 'verified');
});
