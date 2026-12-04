import { roomBy, roomRole, personBy, role } from '../identity/roster.mjs';
import { certificateBy, checkCertificate, currentState } from '../work/certificates.mjs';
import { declarationBy } from '../work/declarations.mjs';
import { sessionBy } from '../ceremony/sessions.mjs';
import { credentialBy } from '../identity/credentials.mjs';
import { checkSignature } from '../trust/signatures.mjs';
import { code, expect, fields, integer, sha } from '../trust/values.mjs';

export function roomView(db, ctx, args) {
  fields(args, ['room'], ['after', 'limit']);
  const room = roomBy(db, args.room);
  roomRole(db, ctx.actor, room.id, ['witness', 'reviewer', 'audit', 'admin']);
  const limit = integer(args.limit ?? 20, 1, 50);
  const after = args.after === undefined ? '' : code(args.after);
  const rows = db.all('SELECT id,label,disabled FROM seats WHERE room=? AND id>? ORDER BY id LIMIT ?', room.id, after, limit + 1);
  const items = [];
  for (const seat of rows.slice(0, limit)) {
    const session = db.get('SELECT id,expires FROM sessions WHERE seat=? AND ended IS NULL AND expires>? ORDER BY opened DESC LIMIT 1',
      seat.id, ctx.at);
    const challenge = db.get('SELECT id,expires,proved FROM challenges WHERE seat=? AND closed IS NULL AND expires>? ORDER BY created DESC LIMIT 1',
      seat.id, ctx.at);
    const phase = seat.disabled !== null ? 'disabled' : session ? 'occupied' : challenge ? 'waiting' : 'available';
    items.push({ id: seat.id, label: seat.label, phase, session: session?.id ?? null,
      until: session?.expires ?? challenge?.expires ?? null, waitingWitness: challenge?.proved != null });
  }
  return { room: room.id, title: room.title, open: room.closed === null && ctx.at >= room.starts && ctx.at < room.ends,
    items, next: rows.length > limit ? items.at(-1).id : null };
}

export function personView(db, ctx, args) {
  fields(args, ['person']);
  const person = personBy(db, args.person);
  role(db, ctx.actor, ['audit', 'registrar', 'guardian']);
  return {
    person: person.id, label: person.label, epoch: person.epoch, suspended: person.suspended,
    credentials: db.all('SELECT id,epoch,fingerprint,starts,ends,revoked FROM credentials WHERE person=? ORDER BY epoch,id', person.id),
    memberships: db.all('SELECT room,admitted,removed FROM memberships WHERE person=? ORDER BY room', person.id),
    recoveries: db.all('SELECT id,epoch,opened,expires,ended,confirmed_by,reason FROM recoveries WHERE person=? ORDER BY opened,id', person.id),
  };
}

function verifyPresence(db, session, key) {
  const challenge = db.get('SELECT * FROM challenges WHERE id=?', session.challenge);
  const { site } = db.get('SELECT site FROM settings WHERE singleton=1');
  expect(challenge && challenge.closed === session.opened && challenge.proved !== null &&
    challenge.reason === 'witnessed' && challenge.credential === session.credential &&
    challenge.person === session.person && challenge.epoch === session.epoch &&
    challenge.seat === session.seat && challenge.room === session.room &&
    challenge.proved < challenge.expires && session.opened < challenge.expires,
  'presence_lineage', '现场会话与原见证材料不同');
  checkSignature(key.pub, 'presence', {
    site, challenge: challenge.id, person: challenge.person, room: challenge.room, seat: challenge.seat,
    credential: challenge.credential, epoch: challenge.epoch, nonce: challenge.nonce, expires: challenge.expires,
  }, challenge.proof);
  return challenge.id;
}

export function declarationProof(db, ctx, args) {
  fields(args, ['declaration']);
  const item = declarationBy(db, args.declaration);
  role(db, ctx.actor, ['audit']);
  const session = sessionBy(db, item.session);
  const key = credentialBy(db, session.credential);
  expect(session.person === item.person && session.room === item.room && key.person === session.person &&
    key.epoch === session.epoch && key.starts <= session.opened && session.expires <= key.ends &&
    session.opened <= item.submitted && item.submitted < session.expires &&
    (session.ended === null || item.submitted <= session.ended),
  'declaration_lineage', '原声明与会话的身份、位置或时间不符');
  const challenge = verifyPresence(db, session, key);
  const action = { kind: 'declare', topic: item.topic, material: item.material, assistance: item.assistance, previous: item.previous };
  checkSignature(key.pub, 'session-act', {
    action, request: item.id, session: session.id, person: item.person, room: item.room,
    epoch: session.epoch, counter: item.counter,
  }, item.author_signature);
  return { declaration: item.id, challenge, session: session.id, witness: session.witness, reviewer: item.reviewer,
    decision: item.decision, room: item.room, material: item.material, credential: key.id,
    confirmedAt: session.opened, submitted: item.submitted, proofValid: true, epoch: session.epoch };
}

export function verifyView(db, ctx, args) {
  fields(args, ['certificate', 'audience']);
  return checkCertificate(db, ctx.actor, args.certificate, args.audience, ctx.at);
}

export function receiptView(db, ctx, args) {
  fields(args, ['certificate'], ['after', 'limit']);
  const cert = certificateBy(db, args.certificate);
  const statement = declarationBy(db, cert.declaration);
  roomRole(db, ctx.actor, statement.room, ['audit', 'verifier']);
  const after = args.after === undefined ? '' : code(args.after);
  const limit = integer(args.limit ?? 20, 1, 50);
  const rows = db.all('SELECT id,verifier,slot,checked FROM verifications WHERE certificate=? AND id>? ORDER BY id LIMIT ?',
    cert.id, after, limit + 1);
  const items = rows.slice(0, limit);
  return { certificate: cert.id, status: currentState(db, cert, ctx.at), items, next: rows.length > limit ? items.at(-1).id : null };
}

export function studentView(db, ctx, args) {
  fields(args, ['room'], ['after', 'limit']);
  const person = personBy(db, ctx.actor);
  const room = roomBy(db, args.room);
  expect(db.get('SELECT person FROM memberships WHERE person=? AND room=?', person.id, room.id),
    'member', '没有该课堂记录');
  const after = args.after === undefined ? '' : code(args.after);
  const limit = integer(args.limit ?? 25, 1, 60);
  const rows = db.all('SELECT d.id,d.topic,d.revision,d.material,d.assistance,d.decision,c.id AS certificate ' +
    'FROM declarations d LEFT JOIN certificates c ON c.declaration=d.id WHERE d.person=? AND d.room=? AND d.id>? ORDER BY d.id LIMIT ?',
  person.id, room.id, after, limit + 1);
  const items = rows.slice(0, limit).map((row) => ({
    ...row, certificateStatus: row.certificate ? currentState(db, certificateBy(db, row.certificate), ctx.at) : null,
  }));
  return { room: room.id, epoch: person.epoch, items, next: rows.length > limit ? items.at(-1).id : null };
}

export function lookupMaterial(db, ctx, args) {
  fields(args, ['room', 'digest'], ['after', 'limit']);
  const room = roomBy(db, args.room);
  roomRole(db, ctx.actor, room.id, ['audit', 'reviewer']);
  const digest = sha(args.digest);
  const after = args.after === undefined ? '' : code(args.after);
  const limit = integer(args.limit ?? 25, 1, 60);
  const rows = db.all('SELECT id,topic,revision,decision,submitted FROM declarations ' +
    'WHERE room=? AND material=? AND id>? ORDER BY id LIMIT ?', room.id, digest, after, limit + 1);
  const items = rows.slice(0, limit);
  return { room: room.id, material: digest, items, next: rows.length > limit ? items.at(-1).id : null };
}
