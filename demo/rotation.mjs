// 发行密钥实际换代端到端办理：
// 旧钥签发 -> 两个展场真实签到 -> 管理员发起、独立 audit 核准更替（带窗口与检查点、旧钥签名出处）
// -> 新钥签发与新旧凭证受理 -> 离线旧公钥柜台经更替链核验 -> 窗口/检查点边界
// -> 提前停用旧资格、全展场判断收敛、已存签到与信任依据可查 -> 只持旧资料柜台的已知状态报告。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { checkSignature, makeKey, signBody } from '../src/trust/signatures.mjs';
import { at, declaration, issue, presence, review, room, roster, setupIdentity } from './fixture.mjs';

const cli = fileURLToPath(new URL('../src/main.mjs', import.meta.url));
const keep = process.env.ROTATION_KEEP;
const dir = keep ? resolve(keep) : mkdtempSync(join(tmpdir(), 'desk-rotation-'));
mkdirSync(dir, { recursive: true });
const db = join(dir, 'rotation.sqlite');
const evidence = { database: db, kept: Boolean(keep), phases: {} };
const checks = [];
function check(name, condition, detail) {
  assert.ok(condition, '核验未通过: ' + name + (detail ? ' ' + JSON.stringify(detail) : ''));
  checks.push({ name, ok: true, detail: detail ?? null });
}
function run(args, document, exit = 0) {
  const answer = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, ...args, '-'],
    { input: JSON.stringify(document), encoding: 'utf8' });
  if (answer.status !== exit) {
    console.error('CLI 调用不符预期:', args.join(' '), '期望退出', exit, '实际', answer.status);
    console.error('stdout:', answer.stdout);
    console.error('stderr:', answer.stderr);
    process.exit(1);
  }
  return JSON.parse(exit ? answer.stderr : answer.stdout);
}
const put = (id, who, seconds, raw, exit = 0) =>
  run([db, 'submit', who, at(seconds), id], raw, exit).result;
const expectRefusal = (id, who, seconds, raw, code) => {
  const error = run([db, 'submit', who, at(seconds), id], raw, 1);
  assert.equal(error.code, code, `期望拒绝码 ${code}，实际 ${error.code}（${error.message}）`);
  checks.push({ name: '拒绝:' + code + ':' + id, ok: true });
  return error;
};
const view = (name, args, seconds, who = 'audit') => run([db, 'query', who, at(seconds)], { view: name, args });
const offline = (seconds, document, exit = 0) => run(['offline-verify', at(seconds)], document, exit);
const scope = (room = 'east', audience = 'showcase', extra = {}) => ({
  site: init.result.site, room, audience, ...extra,
});

let init;
try {
  // ── 0. 台账初始化：取得第一把发行公钥（旧根钥） ──────────────────────────
  init = run([db, 'init', 'admin', at(0), 'init'], roster);
  const oldPub = init.result.publicKey;
  check('初始化发行代次为 issuer-1', init.result.issuer === 'issuer-1', init.result);
  put('east', 'admin', 1, room('east'));
  put('west', 'admin', 1, room('west'));

  // ── A. 旧资格时代：东翼学习者、旧凭证、东翼展场真实签到、旧状态册 ─────────
  const leaA = setupIdentity(put, 'lea-a', 'east', 4);
  const sessionA = presence(put, leaA, 'east-a', 'a-base', 10, 'host');
  const savedA = put('work-a', leaA.id, 13, declaration('work-a', sessionA, leaA));
  review(put, savedA, 14, 'reviewer');
  const certA = issue(put, savedA, 15, 'showcase', 'reviewer');
  check('旧凭证由 issuer-1 签发', certA.body.issuer === 'issuer-1');

  put('exhibit-east', 'reviewer', 16, { kind: 'exhibit', room: 'east', label: '东翼合成展场',
    starts: at(20), ends: at(420), capacity: 3, desks: ['desk-a', 'desk-b'] });
  put('approve-east', 'admin', 17, { kind: 'approve-exhibit', exhibit: 'exhibit-east', note: '场次独立核准' });
  const arrivalEastOld = put('arrival-east-old', 'checker', 20, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-east', desk: 'desk-a', certificate: certA,
  });
  check('轮换前东翼真实签到成功', arrivalEastOld.checkin === 'arrival-east-old' && arrivalEastOld.seatsLeft === 2, arrivalEastOld);

  const editionOld = put('edition-east-old', 'admin', 21, {
    kind: 'status-edition', room: 'east', audience: 'showcase', seconds: 120,
  });
  check('旧状态册由 issuer-1 签发', editionOld.body.issuer === 'issuer-1');
  const oldDeskFirst = offline(22, { publicKey: oldPub, certificate: certA, edition: editionOld, scope: scope() });
  check('旧公钥柜台核验旧凭证+旧状态册', oldDeskFirst.authentic === true && oldDeskFirst.eligibleAtEdition === true,
    { supportedAt: oldDeskFirst.supportedAt });
  const checkpointEarly = view('audit', {}, 22, 'audit');
  check('早期独立检查点可由 audit 取得', checkpointEarly.status === 'verified' && checkpointEarly.through >= 16,
    { through: checkpointEarly.through, hash: checkpointEarly.hash });
  evidence.phases.oldRegime = {
    certA: certA.body.id, editionOld: editionOld.body.edition,
    oldEditionSource: editionOld.body.source, checkpointEarly: { seq: checkpointEarly.through, head: checkpointEarly.hash },
    arrivalEastOld: arrivalEastOld.checkin,
  };

  // ── B. 西翼第二展场：旧凭证与轮换前签到（证明换代影响是全站性的） ──────────
  const leaW = setupIdentity(put, 'lea-w', 'west', 23);
  const sessionW = presence(put, leaW, 'west-a', 'w-base', 26, 'west-host');
  const savedW = put('work-w', leaW.id, 29, declaration('work-w', sessionW, leaW));
  review(put, savedW, 30, 'west-reviewer');
  const certW = issue(put, savedW, 31, 'showcase', 'west-reviewer');
  put('exhibit-west', 'west-reviewer', 32, { kind: 'exhibit', room: 'west', label: '西翼合成展场',
    starts: at(36), ends: at(420), capacity: 3, desks: ['west-desk-a'] });
  put('approve-west', 'admin', 33, { kind: 'approve-exhibit', exhibit: 'exhibit-west', note: '西翼场次核准' });
  const arrivalWestOld = put('arrival-west-old', 'west-checker', 36, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-west', desk: 'west-desk-a', certificate: certW,
  });
  check('轮换前西翼真实签到成功', arrivalWestOld.checkin === 'arrival-west-old');
  evidence.phases.westOld = { certW: certW.body.id, arrivalWestOld: arrivalWestOld.checkin };

  // ── C. 经独立核准的签发资格更替：明确窗口 + 旧钥签名信任出处 ───────────────
  const proposal = put('rotation-start', 'admin', 40, {
    kind: 'succession-start', starts: at(45), ends: at(300),
    note: '工作坊更换课堂凭证与状态册发行密钥，过渡窗口至 06:05:00',
  });
  check('更替提案生成第二代资格', proposal.generation === 2 && proposal.newIssuer.id === 'issuer-2'
    && proposal.newIssuer.publicKey !== oldPub, proposal);
  expectRefusal('rotation-approve-role', 'checker', 41,
    { kind: 'succession-approve', succession: 'rotation-start', note: '核验台人员不能核准更替' }, 'role');
  const approved = put('rotation-approve', 'audit', 42, {
    kind: 'succession-approve', succession: 'rotation-start',
    note: '独立核准新发行资格；窗口 06:00:45–06:05:00；旧钥签名更替文书留作信任出处',
  });
  check('更替经 audit 独立核准并激活', approved.status === 'approved'
    && approved.newIssuer.publicKey === proposal.newIssuer.publicKey, {
      window: approved.window, checkpoint: approved.checkpoint, approvedBy: approved.approval.by });
  const charterPacket = { body: approved.body, signature: approved.signature };
  checkSignature(oldPub, 'issuer-succession', charterPacket.body, charterPacket.signature);
  const issuerStatusAt42 = view('issuer-status', {}, 42, 'audit');
  check('现行发行资格已切换为 issuer-2', issuerStatusAt42.current.id === 'issuer-2'
    && issuerStatusAt42.successions[0].status === 'approved');
  check('更替后审计哈希链仍一致', view('audit', {}, 42, 'audit').status === 'verified');
  evidence.phases.succession = {
    charter: approved.body.succession,
    oldFingerprint: approved.oldIssuer.fingerprint, newFingerprint: approved.newIssuer.fingerprint,
    newPublicKey: approved.newIssuer.publicKey,
    window: approved.window, checkpoint: approved.checkpoint,
    approvedBy: approved.approval.by, approvedAt: approved.approval.at,
  };

  // ── D. 新窗口签发使用新资格；旧凭证在允许过渡的场次继续真实受理 ────────────
  const leaB = setupIdentity(put, 'lea-b', 'east', 44);
  const sessionB = presence(put, leaB, 'east-b', 'b-base', 47, 'host');
  const savedB = put('work-b', leaB.id, 50, declaration('work-b', sessionB, leaB));
  review(put, savedB, 51, 'reviewer');
  const certB = issue(put, savedB, 52, 'showcase', 'reviewer');
  check('新窗口凭证由 issuer-2 新资格签发', certB.body.issuer === 'issuer-2');

  put('exhibit-transition', 'reviewer', 53, { kind: 'exhibit', room: 'east', label: '过渡场次·旧凭证适用',
    starts: at(54), ends: at(280), capacity: 2, desks: ['desk-a'] });
  put('approve-transition', 'admin', 54, { kind: 'approve-exhibit', exhibit: 'exhibit-transition', note: '允许旧凭证过渡受理' });
  const arrivalTransitionOld = put('arrival-transition-old', 'checker', 55, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-transition', desk: 'desk-a', certificate: certA,
  });
  check('过渡场次用旧凭证真实受理成功', arrivalTransitionOld.checkin === 'arrival-transition-old'
    && arrivalTransitionOld.seatsLeft === 1, arrivalTransitionOld);
  const arrivalEastNew = put('arrival-east-new', 'checker', 56, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-east', desk: 'desk-b', certificate: certB,
  });
  check('东翼用新凭证真实受理成功', arrivalEastNew.checkin === 'arrival-east-new' && arrivalEastNew.seatsLeft === 1);

  const leaV = setupIdentity(put, 'lea-v', 'west', 57);
  const sessionV = presence(put, leaV, 'west-b', 'v-base', 60, 'west-host');
  const savedV = put('work-v', leaV.id, 63, declaration('work-v', sessionV, leaV));
  review(put, savedV, 64, 'west-reviewer');
  const certV = issue(put, savedV, 65, 'showcase', 'west-reviewer');
  const arrivalWestNew = put('arrival-west-new', 'west-checker', 66, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-west', desk: 'west-desk-a', certificate: certV,
  });
  check('西翼用新凭证真实受理成功', arrivalWestNew.checkin === 'arrival-west-new');

  // 换代后的现行状态册由新钥签发，但条目覆盖新旧两代凭证
  const editionEastNow = put('edition-east-now', 'admin', 70, {
    kind: 'status-edition', room: 'east', audience: 'showcase', seconds: 600,
  });
  const editionWestNow = put('edition-west-now', 'admin', 71, {
    kind: 'status-edition', room: 'west', audience: 'showcase', seconds: 600,
  });
  check('现行东翼状态册由 issuer-2 签发', editionEastNow.body.issuer === 'issuer-2');
  evidence.phases.newRegime = {
    certB: certB.body.id, certV: certV.body.id,
    editionEastNow: editionEastNow.body.edition, editionWestNow: editionWestNow.body.edition,
    arrivals: [arrivalEastOld.checkin, arrivalWestOld.checkin, arrivalTransitionOld.checkin,
      arrivalEastNew.checkin, arrivalWestNew.checkin],
  };

  // ── E. 只持旧公钥的离线核验：经更替链辨别有权新发行方 + 状态时点充分性 ──────
  const checkpointScope = { seq: checkpointEarly.through, head: checkpointEarly.hash };
  const newOffline = offline(72, {
    publicKey: oldPub, certificate: certB, edition: editionEastNow,
    successions: [charterPacket], scope: scope('east', 'showcase', { checkpoint: checkpointScope }),
  });
  check('旧钥柜台经更替链认可新钥签发的凭证与新状态册',
    newOffline.authentic && newOffline.decision.canAcceptNew
      && newOffline.trust.certificateIssuer.signerFingerprint === approved.newIssuer.fingerprint
      && newOffline.trust.successions[0].newIssuer === 'issuer-2',
    { state: newOffline.qualification.state, blockers: newOffline.decision.blockers });
  const oldViaChain = offline(72, {
    publicKey: oldPub, certificate: certA, edition: editionEastNow,
    successions: [charterPacket], scope: scope('east'),
  });
  check('旧凭证经新状态册+旧钥更替链在过渡窗口内可受理',
    oldViaChain.decision.canAcceptNew && oldViaChain.qualification.state === 'predecessor'
      && oldViaChain.knownThrough.seq === editionEastNow.body.source.seq,
    { state: oldViaChain.qualification.state });
  const westOldViaChain = offline(72, {
    publicKey: oldPub, certificate: certW, edition: editionWestNow,
    successions: [charterPacket], scope: scope('west'),
  });
  check('西翼旧凭证同样可经更替链与现行西翼状态册查证',
    westOldViaChain.decision.canAcceptNew && westOldViaChain.qualification.state === 'predecessor');

  // 状态册早于独立已知检查点：严格模式直接拒绝
  const stale = offline(72, {
    publicKey: oldPub, certificate: certA, edition: editionOld,
    scope: scope('east', 'showcase', { minimumSeq: editionEastNow.body.source.seq }),
  }, 1);
  check('早于独立检查点的旧状态册被拒绝', stale.code === 'edition_stale', stale);

  // 只持旧资料、未收到更替链的柜台：报告它最多确认到的已知状态
  const oldCounterAt72 = offline(72, {
    publicKey: oldPub, certificate: certA, edition: editionOld,
    scope: scope('east', 'showcase', { report: true }),
  });
  check('旧资料柜台明确报告知识边界与 knownThrough',
    oldCounterAt72.decision.basis === 'pinned-old-key-only'
      && oldCounterAt72.decision.successorKnown === false
      && oldCounterAt72.decision.knownThrough.seq === editionOld.body.source.seq
      && oldCounterAt72.decision.notice.includes('最多确认到'),
    oldCounterAt72.decision);
  const oldCounterBeyond = offline(150, {
    publicKey: oldPub, certificate: certA, edition: editionOld,
    scope: scope('east', 'showcase', { report: true }),
  });
  check('旧状态册超出其覆盖时点后只报告历史、不称当前有效',
    oldCounterBeyond.decision.canAcceptNew === false
      && oldCounterBeyond.decision.blockers.includes('edition-expired'),
    { blockers: oldCounterBeyond.decision.blockers, knownThrough: oldCounterBeyond.knownThrough });

  // 伪造更替链 / 未授权新钥签名必须被辨别
  const rogue = makeKey();
  const fakeChain = offline(72, {
    publicKey: oldPub, certificate: certB, edition: editionEastNow,
    successions: [{ body: charterPacket.body, signature: signBody(rogue.privateKey, 'issuer-succession', charterPacket.body) }],
    scope: scope('east'),
  }, 1);
  check('伪造旧钥签名的更替文书被拒', fakeChain.code === 'succession_chain', fakeChain);
  const rogueCert = { body: certB.body, signature: signBody(rogue.privateKey, 'certificate', certB.body) };
  const rogueDoc = offline(72, {
    publicKey: oldPub, certificate: rogueCert, edition: editionEastNow,
    successions: [charterPacket], scope: scope('east'),
  }, 1);
  check('未受更替链授权的密钥签名被拒', rogueDoc.code === 'signature', rogueDoc);
  evidence.phases.offline = {
    newIssuerVerifiedViaOldRoot: newOffline.trust.certificateIssuer.signerFingerprint,
    oldCounterKnownThrough: oldCounterAt72.decision.knownThrough,
    staleReject: stale.code, forgedChainReject: fakeChain.code, rogueKeyReject: rogueDoc.code,
  };

  // ── F. 超过允许窗口：旧凭证只剩历史核验，线上/线下都不能新受理 ─────────────
  const beforeEnd = view('verify', { certificate: certA, audience: 'showcase' }, 299, 'checker');
  check('窗口结束前旧凭证资格仍为 transition', beforeEnd.qualification.state === 'transition'
    && beforeEnd.qualification.admissible === true);
  const atEnd = view('verify', { certificate: certA, audience: 'showcase' }, 300, 'checker');
  check('到达窗口边界旧凭证资格收敛为 window-closed（材料状态仍可历史核验）',
    atEnd.status === 'current' && atEnd.qualification.state === 'window-closed'
      && atEnd.qualification.admissible === false, atEnd.qualification);
  const westAtEnd = view('verify', { certificate: certW, audience: 'showcase' }, 300, 'west-checker');
  check('西翼旧凭证同步 window-closed', westAtEnd.qualification.state === 'window-closed');
  expectRefusal('late-east-checkin', 'checker', 300, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-east', desk: 'desk-a', certificate: certA,
  }, 'issuer_qualification');
  expectRefusal('late-west-checkin', 'west-checker', 300, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-west', desk: 'west-desk-a', certificate: certW,
  }, 'issuer_qualification');
  const windowOfflineStrict = offline(300, {
    publicKey: oldPub, certificate: certA, edition: editionEastNow,
    successions: [charterPacket], scope: scope('east'),
  }, 1);
  check('离线严格核验在窗口边界拒绝旧凭证新受理', windowOfflineStrict.code === 'succession_window', windowOfflineStrict);
  const windowOfflineReport = offline(300, {
    publicKey: oldPub, certificate: certA, edition: editionEastNow,
    successions: [charterPacket], scope: scope('east', 'showcase', { report: true }),
  });
  check('离线报告模式给出 window-closed 裁决与 knownThrough',
    windowOfflineReport.decision.canAcceptNew === false
      && windowOfflineReport.decision.blockers.includes('succession-window')
      && windowOfflineReport.decision.knownThrough.seq === editionEastNow.body.source.seq);

  // ── G. 另行决定提前结束旧签发资格：全站现行判断立即收敛 ───────────────────
  const retired = put('retire-old-issuer', 'admin', 120, {
    kind: 'retire-issuer', issuer: 'issuer-1',
    reason: '各展场在线台已切换新链，旧资料离线台已收到停用文书，提前结束旧签发资格',
  });
  check('提前停用影响两个展场、三条旧凭证签到',
    retired.oldArrivalCount === 3
      && JSON.stringify(retired.affectedSites.sort()) === JSON.stringify(['east', 'west'])
      && retired.affectedExhibits.map((row) => row.exhibit).sort()
        .join(',') === ['exhibit-east', 'exhibit-transition', 'exhibit-west'].sort().join(','),
    { sites: retired.affectedSites, exhibits: retired.affectedExhibits.map((r) => ({ id: r.exhibit, n: r.oldArrivals })) });
  const retirementPacket = { body: retired.body, signature: retired.signature };
  checkSignature(oldPub, 'issuer-retirement', retirementPacket.body, retirementPacket.signature);
  expectRefusal('retire-again', 'admin', 121,
    { kind: 'retire-issuer', issuer: 'issuer-1', reason: '重复停用' }, 'issuer_retired');
  expectRefusal('retire-active', 'admin', 121,
    { kind: 'retire-issuer', issuer: 'issuer-2', reason: '停用当前资格' }, 'issuer_active');

  const eastRetired = view('verify', { certificate: certA, audience: 'showcase' }, 121, 'checker');
  const westRetired = view('verify', { certificate: certW, audience: 'showcase' }, 121, 'west-checker');
  const newStillOk = view('verify', { certificate: certB, audience: 'showcase' }, 121, 'checker');
  check('线上现行判断收敛：旧两代凭证 retired，新凭证仍有效',
    eastRetired.qualification.state === 'retired' && !eastRetired.qualification.admissible
      && westRetired.qualification.state === 'retired'
      && newStillOk.qualification.admissible === true);
  expectRefusal('conv-east', 'checker', 121, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-east', desk: 'desk-a', certificate: certA,
  }, 'issuer_qualification');
  expectRefusal('conv-transition', 'checker', 121, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-transition', desk: 'desk-a', certificate: certA,
  }, 'issuer_qualification');
  expectRefusal('conv-west', 'west-checker', 121, {
    kind: 'exhibit-checkin', exhibit: 'exhibit-west', desk: 'west-desk-a', certificate: certW,
  }, 'issuer_qualification');

  const ledgerEast = view('exhibit', { exhibit: 'exhibit-east' }, 121, 'checker');
  const ledgerTransition = view('exhibit', { exhibit: 'exhibit-transition' }, 121, 'checker');
  const ledgerWest = view('exhibit', { exhibit: 'exhibit-west' }, 121, 'west-checker');
  const rowA = ledgerEast.items.find((row) => row.certificate === certA.body.id);
  const rowB = ledgerEast.items.find((row) => row.certificate === certB.body.id);
  const rowW = ledgerWest.items.find((row) => row.certificate === certW.body.id);
  check('已存签到全部保留且时间/工位不变，现行资格标注收敛',
    ledgerEast.attended === 2 && rowA.checked === Date.parse(at(20)) && rowA.desk === 'desk-a'
      && rowA.qualification.state === 'retired' && rowB.qualification.state === 'active'
      && ledgerTransition.attended === 1
      && ledgerTransition.items[0].checked === Date.parse(at(55))
      && ledgerWest.attended === 2 && rowW.checked === Date.parse(at(36))
      && rowW.qualification.state === 'retired',
    { east: ledgerEast.items.map((r) => ({ id: r.id, checked: r.checked, state: r.qualification.state })) });

  // 以往实际签到与所用信任依据仍可查证（证书链、到场计数、哈希链、检查点前缀）
  const chainA = view('certificate-chain', { certificate: certA.body.id, material: certA.body.material }, 121, 'audit');
  const chainW = view('certificate-chain', { certificate: certW.body.id, material: certW.body.material }, 121, 'audit');
  check('旧凭证证书链与签到证明仍有效且指向 issuer-1',
    chainA.proof.proofValid === true && chainA.issuer.id === 'issuer-1' && chainA.arrivals === 2
      && chainA.qualification.state === 'retired'
      && chainW.proof.proofValid === true && chainW.arrivals === 1);
  const auditFinal = view('audit', {}, 121, 'audit');
  check('最终审计哈希链与关系一致', auditFinal.status === 'verified', { through: auditFinal.through });
  const prefix = view('audit', { through: checkpointEarly.through, expected: checkpointEarly.hash }, 121, 'audit');
  check('早期独立检查点前缀仍可独立验证', prefix.status === 'verified' && prefix.checkedCurrentState === false);
  const statusFinal = view('issuer-status', {}, 121, 'audit');
  check('发行资格台账记录更替与提前停用',
    statusFinal.current.id === 'issuer-2' && statusFinal.retirements.length === 1
      && statusFinal.issuers.find((i) => i.id === 'issuer-1').retired === Date.parse(at(120)));

  // 只持旧资料的离线柜台在停用后：无新材料 -> 只报已知边界；收到旧钥停用文书 -> 收敛
  const oldCounterAfterRetire = offline(121, {
    publicKey: oldPub, certificate: certA, edition: editionOld,
    scope: scope('east', 'showcase', { report: true }),
  });
  check('停用后仍只持旧资料的柜台如实报告已知状态上限',
    oldCounterAfterRetire.authentic === true
      && oldCounterAfterRetire.decision.successorKnown === false
      && oldCounterAfterRetire.decision.retirementKnown === false
      && oldCounterAfterRetire.decision.knownThrough.seq === editionOld.body.source.seq
      && oldCounterAfterRetire.decision.notice.includes('最多确认到'),
    oldCounterAfterRetire.decision);
  const counterWithRetirement = offline(121, {
    publicKey: oldPub, certificate: certA, edition: editionOld,
    retirements: [retirementPacket], scope: scope('east', 'showcase', { report: true }),
  });
  check('旧钥签名的停用文书可被旧公钥柜台核验并立即收敛裁决',
    counterWithRetirement.decision.canAcceptNew === false
      && counterWithRetirement.decision.blockers.includes('issuer-retired')
      && counterWithRetirement.trust.retirements[0].issuer === 'issuer-1');
  const fullAfterRetire = offline(122, {
    publicKey: oldPub, certificate: certA, edition: editionEastNow,
    successions: [charterPacket], retirements: [retirementPacket],
    scope: scope('east', 'showcase', { report: true }),
  });
  check('完整新材料包在提前停用后同样拒绝旧凭证新受理',
    fullAfterRetire.decision.canAcceptNew === false
      && fullAfterRetire.decision.blockers.includes('issuer-retired'));

  evidence.phases.retirement = {
    retiredAt: retired.retiredAt, retirement: retired.retirement,
    affectedSites: retired.affectedSites, affectedExhibits: retired.affectedExhibits,
    oldArrivalCount: retired.oldArrivalCount,
    auditThrough: auditFinal.through, auditHash: auditFinal.hash,
    chainA_arrivals: chainA.arrivals, chainW_arrivals: chainW.arrivals,
    oldCounterKnownThrough: oldCounterAfterRetire.decision.knownThrough,
  };
  evidence.checks = checks;
  evidence.summary = {
    totalChecks: checks.length,
    rotation: 'approved-by-audit with signed old-key charter and window [06:00:45,06:05:00)',
    oldCredentialsAcceptedDuringTransition: ['arrival-transition-old', 'arrival-east-old(before)', 'arrival-west-old(before)'],
    rejectedAfterWindow: ['late-east-checkin', 'late-west-checkin'],
    rejectedAfterEarlyRetirement: ['conv-east', 'conv-transition', 'conv-west'],
    survivingArrivals: evidence.phases.newRegime.arrivals,
  };
  writeFileSync(new URL('./rotation-report.json', import.meta.url), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({
    checks: checks.length, db,
    succession: evidence.phases.succession.checkpoint,
    oldArrivalCount: retired.oldArrivalCount,
    audit: { through: auditFinal.through, status: auditFinal.status },
    report: 'demo/rotation-report.json',
  }));
} finally {
  if (!keep) rmSync(dir, { recursive: true, force: true });
}
