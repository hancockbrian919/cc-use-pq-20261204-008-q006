import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at } from '../demo/fixture.mjs';
import { checkSignature, makeKey, signBody } from '../src/trust/signatures.mjs';
import { offlineStatus } from '../src/review/status-edition.mjs';
import { setup } from './support.mjs';

const scopeOf = (f, room = 'east', audience = 'showcase') =>
  ({ site: f.initialized.result.site, room, audience });

function checkPacketSignature(publicKey, domain, packet) {
  checkSignature(publicKey, domain, packet.body, packet.signature);
}

function rotate(f, options = {}) {
  const proposeAt = options.proposeAt ?? 30;
  const approveAt = options.approveAt ?? proposeAt + 2;
  const proposed = f.put('rot-start', 'admin', proposeAt, {
    kind: 'succession-start',
    starts: options.starts ?? at(proposeAt + 1),
    ends: options.ends ?? at(200),
    note: '轮换课堂签发密钥',
  });
  assert.equal(proposed.status, 'pending');
  assert.equal(proposed.generation, 2);
  assert.notEqual(proposed.newIssuer.publicKey, f.initialized.result.publicKey);
  assert.throws(() => f.put('rot-bad-role', 'checker', proposeAt + 1, {
    kind: 'succession-approve', succession: 'rot-start', note: '越权核准',
  }), { code: 'role' });
  const approved = f.put('rot-approve', 'audit', approveAt, {
    kind: 'succession-approve', succession: 'rot-start', note: '独立核准新资格与过渡窗口',
  });
  assert.equal(approved.status, 'approved');
  assert.equal(f.db.get('SELECT public FROM settings').public, approved.newIssuer.publicKey);
  return { proposed, approved };
}

test('independently approved succession switches issuance key and keeps old facts verifiable', (t) => {
  const f = setup(t);
  const oldPub = f.initialized.result.publicKey;
  const { cert } = f.full();
  const oldEdition = f.put('old-edition', 'admin', 16, {
    kind: 'status-edition', room: 'east', audience: 'showcase', seconds: 600,
  });
  const { approved } = rotate(f);
  const charterPacket = { body: approved.body, signature: approved.signature };
  checkPacketSignature(oldPub, 'issuer-succession', charterPacket);
  assert.equal(f.view('audit', {}, 32).status, 'verified');
  const status = f.view('issuer-status', {}, 32, 'checker');
  assert.equal(status.current.id, 'issuer-2');
  assert.equal(status.successions[0].status, 'approved');

  const oldVerify = f.view('verify', { certificate: cert, audience: 'showcase' }, 33, 'checker');
  assert.equal(oldVerify.authentic, true);
  assert.equal(oldVerify.status, 'current');
  assert.equal(oldVerify.issuer.id, 'issuer-1');
  assert.equal(oldVerify.qualification.state, 'transition');
  assert.equal(oldVerify.qualification.admissible, true);

  const b = f.identity('student-b', 'east', 34);
  const sessionB = f.open(b, 'east-b', 'new-regime', 37);
  const pieceB = f.item('b-piece', b, sessionB, 40);
  f.decide(pieceB, 41);
  const newCert = f.packet(pieceB, 42);
  assert.equal(newCert.body.issuer, 'issuer-2');
  const newVerify = f.view('verify', { certificate: newCert, audience: 'showcase' }, 43, 'checker');
  assert.equal(newVerify.issuer.id, 'issuer-2');
  assert.equal(newVerify.qualification.admissible, true);

  f.put('fair', 'reviewer', 44, { kind: 'exhibit', room: 'east', label: '过渡展评',
    starts: at(45), ends: at(260), capacity: 2, desks: ['desk-a', 'desk-b'] });
  f.put('fair-ok', 'admin', 45, { kind: 'approve-exhibit', exhibit: 'fair', note: '核准场次' });
  const oldArrival = f.put('old-transition', 'checker', 46, {
    kind: 'exhibit-checkin', exhibit: 'fair', desk: 'desk-a', certificate: cert,
  });
  assert.equal(oldArrival.seatsLeft, 1);
  const newArrival = f.put('new-regime-checkin', 'checker', 47, {
    kind: 'exhibit-checkin', exhibit: 'fair', desk: 'desk-b', certificate: newCert,
  });
  assert.equal(newArrival.seatsLeft, 0);

  const edition = f.put('new-edition', 'admin', 48, {
    kind: 'status-edition', room: 'east', audience: 'showcase', seconds: 300,
  });
  const chain = { successions: [charterPacket] };
  const newOffline = offlineStatus(oldPub, newCert, edition, scopeOf(f), Date.parse(at(49)), chain);
  assert.equal(newOffline.authentic, true);
  assert.equal(newOffline.decision.canAcceptNew, true);
  assert.equal(newOffline.trust.successions[0].newIssuer, 'issuer-2');
  assert.equal(newOffline.trust.certificateIssuer.signerFingerprint, approved.newIssuer.fingerprint);
  const oldOffline = offlineStatus(oldPub, cert, edition, scopeOf(f), Date.parse(at(49)), chain);
  assert.equal(oldOffline.decision.canAcceptNew, true);
  assert.equal(oldOffline.qualification.state, 'predecessor');
  assert.equal(oldOffline.decision.knownThrough.seq, edition.body.source.seq);

  assert.equal(f.view('verify', { certificate: cert, audience: 'showcase' }, 199, 'checker')
    .qualification.state, 'transition');
  const closed = f.view('verify', { certificate: cert, audience: 'showcase' }, 200, 'checker');
  assert.equal(closed.qualification.state, 'window-closed');
  assert.equal(closed.qualification.admissible, false);
  assert.throws(() => f.put('late-old-checkin', 'checker', 200, {
    kind: 'exhibit-checkin', exhibit: 'fair', desk: 'desk-a', certificate: cert,
  }), { code: 'issuer_qualification' });
  assert.throws(() => offlineStatus(oldPub, cert, edition, scopeOf(f), Date.parse(at(200)), chain),
    { code: 'succession_window' });
  const reported = offlineStatus(oldPub, cert, edition, { ...scopeOf(f), report: true }, Date.parse(at(200)), chain);
  assert.equal(reported.decision.canAcceptNew, false);
  assert.ok(reported.decision.blockers.includes('succession-window'));
  assert.equal(reported.decision.knownThrough.seq, edition.body.source.seq);

  assert.throws(() => offlineStatus(oldPub, cert, oldEdition,
    { ...scopeOf(f), minimumSeq: edition.body.source.seq }, Date.parse(at(17))), { code: 'edition_stale' });
  const staleReport = offlineStatus(oldPub, cert, oldEdition,
    { ...scopeOf(f), report: true, minimumSeq: edition.body.source.seq }, Date.parse(at(17)));
  assert.equal(staleReport.decision.canAcceptNew, false);
  assert.ok(staleReport.decision.blockers.includes('checkpoint-behind'));

  const rootOnly = offlineStatus(oldPub, cert, oldEdition,
    { ...scopeOf(f), report: true }, Date.parse(at(17)));
  assert.equal(rootOnly.decision.basis, 'pinned-old-key-only');
  assert.equal(rootOnly.decision.successorKnown, false);
  assert.equal(rootOnly.decision.knownThrough.seq, oldEdition.body.source.seq);
  assert.ok(rootOnly.decision.notice.includes('最多确认到'));
  const beyond = offlineStatus(oldPub, cert, oldEdition,
    { ...scopeOf(f), report: true }, Date.parse(at(700)));
  assert.equal(beyond.decision.canAcceptNew, false);
  assert.ok(beyond.decision.blockers.includes('edition-expired'));

  const rogue = makeKey();
  assert.throws(() => offlineStatus(oldPub, cert, edition, scopeOf(f), Date.parse(at(49)), {
    successions: [{ body: charterPacket.body, signature: signBody(rogue.privateKey, 'issuer-succession', charterPacket.body) }],
  }), { code: 'succession_chain' });
  const rogueCert = { body: newCert.body, signature: signBody(rogue.privateKey, 'certificate', newCert.body) };
  assert.throws(() => offlineStatus(oldPub, rogueCert, edition, scopeOf(f), Date.parse(at(49)), chain),
    { code: 'signature' });

  assert.equal(f.view('audit', {}, 49).status, 'verified');
});

test('cancelling a pending succession releases the proposal slot', (t) => {
  const f = setup(t);
  f.put('draft-rotation', 'admin', 30, { kind: 'succession-start', starts: at(31), ends: at(200), note: '待定' });
  assert.throws(() => f.put('double-draft', 'admin', 31, {
    kind: 'succession-start', starts: at(32), ends: at(201), note: '重复',
  }), { code: 'succession_pending' });
  const cancelled = f.put('cancel-draft', 'admin', 32, {
    kind: 'succession-cancel', succession: 'draft-rotation', note: '材料不齐',
  });
  assert.equal(cancelled.status, 'cancelled');
  const again = f.put('new-draft', 'admin', 33, {
    kind: 'succession-start', starts: at(34), ends: at(200), note: '重新发起',
  });
  assert.equal(again.status, 'pending');
  assert.equal(again.generation, 3);
  assert.equal(f.view('audit', {}, 33).status, 'verified');
});

test('new qualification cannot sign before its stated window starts', (t) => {
  const f = setup(t);
  f.put('early-rot', 'admin', 30, {
    kind: 'succession-start', starts: at(60), ends: at(200), note: '核准后窗口稍后生效',
  });
  f.put('early-approve', 'audit', 31, {
    kind: 'succession-approve', succession: 'early-rot', note: '独立核准但生效起点在 60 秒',
  });
  const who = f.identity('student-c', 'east', 33);
  const session = f.open(who, 'east-c', 'c-base', 36);
  const item = f.item('c-piece', who, session, 39);
  f.decide(item, 40);
  assert.throws(() => f.packet(item, 41), { code: 'succession_window' });
  const cert = f.packet(item, 61);
  assert.equal(cert.body.issuer, 'issuer-2');
  assert.equal(f.view('audit', {}, 61).status, 'verified');
});

test('early old-issuer retirement converges every site while arrivals and trust proofs survive', (t) => {
  const f = setup(t);
  const oldPub = f.initialized.result.publicKey;
  const { cert } = f.full();
  const oldEdition = f.put('east-old-edition', 'admin', 16, {
    kind: 'status-edition', room: 'east', audience: 'showcase', seconds: 600,
  });
  f.put('east-fair', 'reviewer', 16, { kind: 'exhibit', room: 'east', label: '东展',
    starts: at(20), ends: at(300), capacity: 2, desks: ['desk-a', 'desk-b'] });
  f.put('east-fair-ok', 'admin', 17, { kind: 'approve-exhibit', exhibit: 'east-fair', note: '核准' });
  f.put('east-arrival', 'checker', 20, {
    kind: 'exhibit-checkin', exhibit: 'east-fair', desk: 'desk-a', certificate: cert,
  });

  const w = f.identity('student-w', 'west', 21);
  const ws = f.open(w, 'west-a', 'west-base', 24, 'west-host');
  const wd = f.item('w-piece', w, ws, 27);
  f.decide(wd, 28, 'west-reviewer');
  const wc = f.packet(wd, 29, 'showcase', 'west-reviewer');
  f.put('west-fair', 'west-reviewer', 30, { kind: 'exhibit', room: 'west', label: '西展',
    starts: at(32), ends: at(300), capacity: 2, desks: ['west-desk-a'] });
  f.put('west-fair-ok', 'admin', 31, { kind: 'approve-exhibit', exhibit: 'west-fair', note: '核准' });
  f.put('west-arrival', 'west-checker', 32, {
    kind: 'exhibit-checkin', exhibit: 'west-fair', desk: 'west-desk-a', certificate: wc,
  });

  const { approved } = rotate(f, { proposeAt: 40, approveAt: 41, starts: at(42), ends: at(400) });
  const charterPacket = { body: approved.body, signature: approved.signature };

  const b = f.identity('student-b', 'east', 44);
  const bs = f.open(b, 'east-b', 'b-base', 47);
  const bd = f.item('b-piece', b, bs, 50);
  f.decide(bd, 51);
  const newCert = f.packet(bd, 52);
  f.put('new-arrival', 'checker', 53, {
    kind: 'exhibit-checkin', exhibit: 'east-fair', desk: 'desk-b', certificate: newCert,
  });

  const retired = f.put('retire-old', 'admin', 120, {
    kind: 'retire-issuer', issuer: 'issuer-1', reason: '离线台已收齐更替链，提前停用旧签发资格',
  });
  assert.equal(retired.retiredAt, Date.parse(at(120)));
  assert.equal(retired.oldArrivalCount, 2);
  assert.deepEqual(retired.affectedSites.sort(), ['east', 'west']);
  assert.deepEqual(retired.affectedExhibits.map((row) => row.exhibit).sort(), ['east-fair', 'west-fair']);
  checkPacketSignature(oldPub, 'issuer-retirement', retired);
  const retirementPacket = { body: retired.body, signature: retired.signature };
  assert.throws(() => f.put('retire-again', 'admin', 121, {
    kind: 'retire-issuer', issuer: 'issuer-1', reason: '重复',
  }), { code: 'issuer_retired' });
  assert.throws(() => f.put('retire-active', 'admin', 121, {
    kind: 'retire-issuer', issuer: 'issuer-2', reason: '停用当前',
  }), { code: 'issuer_active' });

  const eastNow = f.view('verify', { certificate: cert, audience: 'showcase' }, 121, 'checker');
  assert.equal(eastNow.status, 'current');
  assert.equal(eastNow.qualification.state, 'retired');
  assert.equal(eastNow.qualification.admissible, false);
  const westNow = f.view('verify', { certificate: wc, audience: 'showcase' }, 121, 'west-checker');
  assert.equal(westNow.qualification.state, 'retired');
  assert.equal(f.view('verify', { certificate: newCert, audience: 'showcase' }, 121, 'checker').qualification.admissible, true);

  assert.throws(() => f.put('east-reject', 'checker', 121, {
    kind: 'exhibit-checkin', exhibit: 'east-fair', desk: 'desk-a', certificate: cert,
  }), { code: 'issuer_qualification' });
  assert.throws(() => f.put('west-reject', 'west-checker', 121, {
    kind: 'exhibit-checkin', exhibit: 'west-fair', desk: 'west-desk-a', certificate: wc,
  }), { code: 'issuer_qualification' });

  const eastLedger = f.view('exhibit', { exhibit: 'east-fair' }, 121, 'checker');
  assert.equal(eastLedger.attended, 2);
  const oldRow = eastLedger.items.find((row) => row.certificate === cert.body.id);
  assert.equal(oldRow.checked, Date.parse(at(20)));
  assert.equal(oldRow.qualification.state, 'retired');
  const newRow = eastLedger.items.find((row) => row.certificate === newCert.body.id);
  assert.equal(newRow.qualification.state, 'active');
  const westLedger = f.view('exhibit', { exhibit: 'west-fair' }, 121, 'west-checker');
  assert.equal(westLedger.attended, 1);
  assert.equal(westLedger.items[0].qualification.state, 'retired');

  const chainEast = f.view('certificate-chain', { certificate: cert.body.id, material: cert.body.material }, 121);
  assert.equal(chainEast.proof.proofValid, true);
  assert.equal(chainEast.issuer.id, 'issuer-1');
  assert.equal(chainEast.arrivals, 1);
  assert.equal(chainEast.qualification.state, 'retired');
  const chainWest = f.view('certificate-chain', { certificate: wc.body.id, material: wc.body.material }, 121);
  assert.equal(chainWest.proof.proofValid, true);
  assert.equal(chainWest.arrivals, 1);
  assert.equal(f.view('audit', {}, 121).status, 'verified');
  const head = f.view('audit', {}, 121);
  assert.equal(f.view('audit', { through: head.through, expected: head.hash }, 121).status, 'verified');
  const issuerStatus = f.view('issuer-status', {}, 121, 'audit');
  assert.equal(issuerStatus.retirements.length, 1);
  assert.equal(issuerStatus.issuers[0].retired, Date.parse(at(120)));

  const oldCounter = offlineStatus(oldPub, cert, oldEdition, { ...scopeOf(f), report: true }, Date.parse(at(121)));
  assert.equal(oldCounter.authentic, true);
  assert.equal(oldCounter.decision.successorKnown, false);
  assert.equal(oldCounter.decision.knownThrough.seq, oldEdition.body.source.seq);
  assert.ok(oldCounter.decision.notice.includes('最多确认到'));
  const withRetirement = offlineStatus(oldPub, cert, oldEdition, { ...scopeOf(f), report: true },
    Date.parse(at(121)), { retirements: [retirementPacket] });
  assert.equal(withRetirement.decision.canAcceptNew, false);
  assert.ok(withRetirement.decision.blockers.includes('issuer-retired'));
  assert.equal(withRetirement.trust.retirements[0].issuer, 'issuer-1');
  const edition = f.put('post-retire-edition', 'admin', 122, {
    kind: 'status-edition', room: 'east', audience: 'showcase', seconds: 300,
  });
  const full = offlineStatus(oldPub, cert, edition, { ...scopeOf(f), report: true }, Date.parse(at(122)),
    { successions: [charterPacket], retirements: [retirementPacket] });
  assert.equal(full.decision.canAcceptNew, false);
  assert.ok(full.decision.blockers.includes('issuer-retired'));
});
