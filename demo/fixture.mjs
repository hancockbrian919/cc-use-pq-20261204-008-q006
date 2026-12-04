import { makeKey, signBody } from '../src/trust/signatures.mjs';
import { hash } from '../src/trust/values.mjs';

export function at(seconds) {
  return new Date(Date.UTC(2026, 11, 4, 6, 0, seconds)).toISOString();
}

export const staff = [
  { id: 'admin', role: 'admin' }, { id: 'registry', role: 'registrar' },
  { id: 'guardian', role: 'guardian' }, { id: 'host', role: 'witness' },
  { id: 'reviewer', role: 'reviewer' }, { id: 'checker', role: 'verifier' },
  { id: 'audit', role: 'audit' }, { id: 'west-host', role: 'witness' },
  { id: 'west-checker', role: 'verifier' }, { id: 'west-reviewer', role: 'reviewer' },
];

export const roster = { site: '协作练习工作坊', staff };

export function room(wing = 'east', changes = {}) {
  const prefix = wing === 'east' ? '' : 'west-';
  return { kind: 'room', title: '合成课堂 ' + wing, starts: at(10), ends: at(1800), sessionSeconds: 100,
    staff: ['host', 'reviewer', 'checker'].map((actor) => prefix + actor),
    seats: ['a', 'b', 'c'].map((suffix) => ({ id: wing + '-' + suffix, label: '工位 ' + suffix })), ...changes };
}

export function setupIdentity(put, who = 'student-a', target = 'east', seconds = 4, key = makeKey()) {
  put(who, 'registry', seconds, { kind: 'person', label: '合成练习者 ' + who });
  put('admit-' + who, 'registry', seconds + 1, { kind: 'admit', person: who, room: target });
  const bind = put('key-' + who, 'guardian', seconds + 2, { kind: 'bind', person: who, publicKey: key.publicKey, ends: at(1000) });
  return { id: who, credential: bind.credential, key, target };
}

export function presence(put, identity, seat, label = 'base', seconds = 10, witness = 'host') {
  const request = put(label + '-challenge', witness, seconds, {
    kind: 'challenge', person: identity.id, room: identity.target, seat, credential: identity.credential,
  });
  const proof = put(label + '-proof', identity.id, seconds + 1, {
    kind: 'prove', challenge: request.challenge, signature: signBody(identity.key.privateKey, 'presence', request),
  });
  return put(label + '-session', witness, seconds + 2, {
    kind: 'witness', challenge: request.challenge, proof: proof.proof, note: '现场身份已核对',
  });
}

export function signedAct(id, session, identity, counter, action) {
  const body = { action, request: id, session: session.session, person: identity.id,
    room: identity.target, epoch: session.epoch, counter };
  return { ...action, session: session.session, counter, signature: signBody(identity.key.privateKey, 'session-act', body) };
}

export function declaration(id, session, identity, options = {}) {
  return signedAct(id, session, identity, options.counter ?? 1, {
    kind: 'declare', topic: options.topic ?? 'worksheet', material: options.material ?? hash('合成作品-' + id),
    assistance: options.assistance ?? 'assisted', previous: options.previous ?? null,
  });
}

export function review(put, item, at, actor = 'reviewer', decision = 'accept') {
  return put('review-' + item.id, actor, at,
    { kind: 'review', declaration: item.id, material: item.material, decision, note: '独立审核合成材料' });
}

export function issue(put, item, seconds, audience = 'showcase', actor = 'reviewer') {
  return put('issue-' + item.id, actor, seconds, { kind: 'issue', declaration: item.id, audience, ends: at(2000) });
}
