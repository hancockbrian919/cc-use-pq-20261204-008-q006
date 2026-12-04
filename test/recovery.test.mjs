import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, declaration } from '../demo/fixture.mjs';
import { makeKey, signBody } from '../src/trust/signatures.mjs';
import { offlineStatus } from '../src/review/status-edition.mjs';
import { setup } from './support.mjs';

test('a suspended identity cannot continue a challenge or issue an approved revision', (t) => {
  const f = setup(t);
  const { who, session, cert } = f.full();
  const pending = f.item('new-item', who, session, 16, { counter: 2, topic: 'other' });
  const impact = f.view('impact', { person: who.id, limit: 1 }, 16, 'guardian');
  assert.deepEqual(impact.items[0].sessions, [session.session]);
  assert.deepEqual(impact.items[0].pending, [pending.id]);
  assert.equal(impact.items[0].current, 1);
  const problem = f.put('suspend', 'guardian', 17, { kind: 'suspend', person: who.id, reason: '身份待独立复核' });
  assert.equal(problem.epoch, 2);
  assert.deepEqual(problem.credentials, [who.credential]);
  assert.throws(() => f.item('new-action', who, session, 17, { counter: 3, topic: 'next' }), { code: 'session_active' });
  assert.throws(() => f.decide(pending, 17), { code: 'suspended' });
  assert.equal(f.view('review-inbox', { room: 'east', state: 'identity-changed' }, 17, 'reviewer').items[0].id, pending.id);
  assert.equal(f.view('verify', { certificate: cert, audience: 'showcase' }, 17).status, 'identity-changed');
  assert.equal(f.decide(pending, 17, 'reviewer', 'return').decision, 'return');
  assert.throws(() => f.put('old-issue', 'reviewer', 17, { kind: 'issue', declaration: 'first',
    audience: 'showcase', ends: at(134) }), { code: 'suspended' });
  const audit = f.view('audit', {}, 17);
  assert.equal(audit.status, 'verified');
});

test('recovery binds a newly proved credential without making earlier signed work current', (t) => {
  const f = setup(t);
  const { who, session, statement, cert } = f.full();
  f.put('pause', 'guardian', 17, { kind: 'suspend', person: who.id, reason: '更换凭据' });
  const key = makeKey();
  const raw = { kind: 'recovery-start', person: who.id, publicKey: key.publicKey, note: '重新核对本人' };
  assert.throws(() => f.put('old-key', 'registry', 18, { ...raw, publicKey: who.key.publicKey }), { code: 'key_registered' });
  const recovered = f.put('prepared', 'registry', 18, raw);
  const approve = { kind: 'recovery-confirm', recovery: recovered.recovery, ends: at(600), note: '已核独立证明' };
  assert.throws(() => f.put('not-proved', 'guardian', 18, approve), { code: 'recovery_approval' });
  const proof = { kind: 'recovery-proof', recovery: recovered.recovery, signature: signBody(key.privateKey, 'recovery', recovered) };
  assert.throws(() => f.put('wrong-signer', 'registry', 19, proof), { code: 'recovery_proof' });
  assert.throws(() => f.put('wrong-nonce', who.id, 19, { ...proof,
    signature: signBody(key.privateKey, 'recovery', { ...recovered, nonce: 'a'.repeat(64) }) }), { code: 'signature' });
  f.put('legitimate', who.id, 19, proof);
  assert.equal(f.view('recovery-case', { recovery: recovered.recovery }, 19).status, 'proved');
  assert.throws(() => f.put('not-independent', 'registry', 20, approve), { code: 'role' });
  const restored = f.put('rebind', 'guardian', 20, approve);
  assert.equal(restored.epoch, 2);
  assert.equal(f.view('recovery-case', { recovery: recovered.recovery }, 20).replacement.id, restored.credential);
  assert.throws(() => f.item('expired', who, session, 20, { counter: 2 }), { code: 'session_active' });
  const replacement = f.open({ ...who, key, credential: restored.credential }, 'east-a', 'replacement', 21);
  assert.notEqual(replacement.session, session.session);
  const statement2 = f.item('next', { ...who, key }, replacement, 24, { previous: statement.id });
  assert.equal(statement2.revision, 2);
  assert.equal(f.view('verify', { certificate: cert, audience: 'showcase' }, 24).status, 'identity-changed');
  assert.equal(f.view('declaration-proof', { declaration: statement.id }, 24).proofValid, true);
  assert.equal(f.view('declaration-proof', { declaration: statement.id }, 24).credential, who.credential);
});

test('offline status evidence is bounded by issuance, scope and independently pinned freshness', (t) => {
  const f = setup(t);
  const { who, cert } = f.full();
  const getEdition = (id, seconds) => f.put(id, 'admin', seconds, {
    kind: 'status-edition', room: 'east', audience: 'showcase', seconds: 30,
  });
  const first = getEdition('first-status', 16);
  const scope = { site: f.initialized.result.site, room: 'east', audience: 'showcase' };
  const key = f.initialized.result.publicKey;
  const check = (edition, seconds, options = {}) => offlineStatus(key, cert, edition, { ...scope, ...options }, Date.parse(at(seconds)));
  assert.throws(() => check(first, 15), { code: 'edition_stale' });
  assert.throws(() => check(first, 16, { audience: 'classroom' }), { code: 'edition_scope' });
  assert.equal(check(first, 16).eligibleAtEdition, true);
  const tampered = structuredClone(first);
  tampered.body.entries[0].state = 'expired';
  assert.throws(() => check(tampered, 16), { code: 'signature' });
  f.put('pause', 'guardian', 17, { kind: 'suspend', person: who.id, reason: '凭据复核' });
  const second = getEdition('second-status', 18);
  assert.equal(check(second, 18).eligibleAtEdition, false);
  assert.equal(check(first, 18).eligibleAtEdition, true);
  assert.throws(() => check(first, 18, { minimumSeq: second.body.source.seq }), { code: 'edition_stale' });
  assert.throws(() => check(first, 46), { code: 'edition_stale' });
  assert.deepEqual(f.view('edition', { edition: 'second-status' }, 18, 'checker'), second);
  assert.throws(() => f.view('edition', { edition: 'second-status' }, 18, 'west-checker'), { code: 'room_scope' });
});

test('membership withdrawal closes only its room while other scope remains eligible', (t) => {
  const f = setup(t);
  const who = f.identity();
  f.put('also-west', 'registry', 7, { kind: 'admit', person: who.id, room: 'west' });
  const opened = f.open(who, 'east-a');
  const east = f.item('piece', who, opened, 13);
  f.decide(east, 14);
  const cert = f.packet(east, 15);
  const result = f.put('remove-east', 'registry', 16, { kind: 'remove-member', person: who.id, room: 'east', note: '离开课堂' });
  assert.equal(result.sessions, 1);
  assert.equal(f.view('verify', { certificate: cert, audience: 'showcase' }, 16).status, 'membership-ended');
  const west = { ...who, target: 'west' };
  assert.equal(f.open(west, 'west-a', 'west', 17, 'west-host').room, 'west');
  assert.equal(f.view('person', { person: who.id }, 19).epoch, 1);
  assert.equal(f.view('person', { person: who.id }, 19).memberships[1].removed, null);
  assert.equal(f.view('audit', {}, 19).status, 'verified');
});

test('expired and cancelled recovery requests cannot lend proof to their successor', (t) => {
  const f = setup(t);
  const { who, cert } = f.full();
  f.put('pause', 'guardian', 17, { kind: 'suspend', person: who.id, reason: '更新本人凭据' });
  const key = makeKey();
  const raw = { kind: 'recovery-start', person: who.id, publicKey: key.publicKey, note: '重新领用公钥' };
  const first = f.put('request-old', 'registry', 18, raw);
  assert.throws(() => f.put('overlap', 'registry', 19, raw), { code: 'recovery_pending' });
  const sign = (id, body) => ({ kind: 'recovery-proof', recovery: id, signature: signBody(key.privateKey, 'recovery', body) });
  assert.equal(f.view('recovery-case', { recovery: first.recovery }, 918).status, 'expired');
  assert.throws(() => f.put('late', who.id, 918, sign(first.recovery, first)), { code: 'recovery_status' });
  const next = f.put('request-two', 'registry', 918, raw);
  assert.notEqual(next.nonce, first.nonce);
  assert.throws(() => f.put('former', who.id, 919, sign(next.recovery, first)), { code: 'signature' });
  assert.equal(f.put('good-proof', who.id, 919, sign(next.recovery, next)).status, 'proved');
  f.put('cancel', 'guardian', 920, { kind: 'recovery-cancel', recovery: next.recovery, note: '现场未通过人工复核' });
  assert.equal(f.view('recovery-case', { recovery: next.recovery }, 920).status, 'cancelled');
  assert.throws(() => f.put('cancelled-approval', 'guardian', 920, { kind: 'recovery-confirm', recovery: next.recovery,
    ends: at(1100), note: '尝试决定' }), { code: 'recovery_status' });
  const third = f.put('request-three', 'registry', 921, raw);
  assert.equal(f.view('recovery-case', { recovery: third.recovery }, 921).recordedProof, false);
  assert.equal(f.view('verify', { certificate: cert, audience: 'showcase' }, 921).status, 'identity-changed');
});
