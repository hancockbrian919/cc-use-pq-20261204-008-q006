import { makeKey, publicIdentity, signBody } from '../trust/signatures.mjs';
import { canonical, code, expect, fields, text, utc } from '../trust/values.mjs';
import { role } from './roster.mjs';
import { issuerRef } from '../trust/succession.mjs';

export function seedRootIssuer(db, at, key) {
  const fingerprint = publicIdentity(key.publicKey).fingerprint;
  db.run('INSERT INTO issuers(id,generation,public,private,fingerprint,created,active) VALUES(?,?,?,?,?,?,1)',
    'issuer-1', 1, key.publicKey, key.privateKey, fingerprint, at);
  return { id: 'issuer-1', generation: 1, publicKey: key.publicKey, fingerprint };
}

export function issuerById(db, id) {
  const row = db.get('SELECT * FROM issuers WHERE id=?', code(id));
  expect(row, 'issuer_missing', '没有此发行资格代次');
  return row;
}

export function activeIssuer(db) {
  const row = db.get('SELECT * FROM issuers WHERE active=1');
  expect(row, 'issuer_missing', '发行资格尚未初始化');
  return row;
}

/** 签发只允许使用已进入生效窗口的现行资格。 */
export function activeIssuance(db, at) {
  const issuer = activeIssuer(db);
  const incoming = db.get("SELECT starts FROM successions WHERE new_issuer=? AND status='approved' ORDER BY generation DESC LIMIT 1",
    issuer.id);
  expect(!incoming || at >= incoming.starts, 'succession_window', '新发行资格的生效窗口尚未开始，不能签发');
  return issuer;
}

function latestHead(db) {
  const latest = db.get('SELECT seq,hash FROM events ORDER BY seq DESC LIMIT 1');
  expect(latest, 'ledger_empty', '台账事件链为空');
  return latest;
}

/**
 * 发行资格闸门：判断某张已发行凭证在 at 时点能否用于新的受理。
 * 历史核验始终可以进行；这里只回答“现在是否还允许新入场/签收”。
 */
export function issuerGate(db, certificate, at) {
  const issuer = db.get('SELECT * FROM issuers WHERE id=?', certificate.issuer);
  if (!issuer) {
    return { state: 'issuer-missing', admissible: false, blockers: ['issuer_missing'], issuer: null, window: null, retirement: null };
  }
  const ref = issuerRef(issuer);
  if (issuer.retired !== null && at >= issuer.retired) {
    const notice = db.get('SELECT id,retired_at,reason,decided_by FROM issuer_retirements WHERE issuer=? ORDER BY retired_at DESC LIMIT 1', issuer.id);
    return {
      state: 'retired', admissible: false, blockers: ['issuer-retired'], issuer: ref, window: null,
      retirement: notice ? { retirement: notice.id, retiredAt: notice.retired_at, reason: notice.reason, decidedBy: notice.decided_by } : { retiredAt: issuer.retired },
      message: '旧签发资格已提前停用，旧凭证只保留历史核验',
    };
  }
  const outgoing = db.get("SELECT * FROM successions WHERE old_issuer=? AND status='approved' ORDER BY generation DESC LIMIT 1", issuer.id);
  if (outgoing) {
    const window = { starts: outgoing.starts, ends: outgoing.window_end, succession: outgoing.id };
    if (at >= outgoing.window_end) {
      return { state: 'window-closed', admissible: false, blockers: ['succession-window'], issuer: ref, window, retirement: null,
        message: '已超过更替允许过渡窗口，旧凭证不能再进行新的受理' };
    }
    return { state: 'transition', admissible: true, blockers: [], issuer: ref, window, retirement: null,
      message: '旧发行资格处于独立核准的过渡窗口内' };
  }
  const incoming = db.get("SELECT * FROM successions WHERE new_issuer=? AND status='approved' ORDER BY generation DESC LIMIT 1", issuer.id);
  if (incoming && at < incoming.starts) {
    return { state: 'window-not-started', admissible: false, blockers: ['succession-window'], issuer: ref,
      window: { starts: incoming.starts, ends: null, succession: incoming.id }, retirement: null,
      message: '新发行资格的生效窗口尚未开始' };
  }
  return {
    state: issuer.active === 1 ? 'active' : 'historical-issuer',
    admissible: issuer.retired === null, blockers: issuer.retired === null ? [] : ['issuer-retired'],
    issuer: ref, window: null, retirement: null,
    message: issuer.active === 1 ? '当前发行资格有效' : '该发行资格已被后续更替取代',
  };
}

export function proposeSuccession(db, ctx, raw) {
  fields(raw, ['kind', 'starts', 'ends', 'note']);
  role(db, ctx.actor, ['admin']);
  const starts = utc(raw.starts);
  const windowEnd = utc(raw.ends);
  const note = text(raw.note);
  expect(starts >= ctx.at, 'succession_window', '更替生效起点不能早于办理时刻');
  expect(windowEnd > starts && windowEnd - starts <= 30 * 86400000, 'succession_window', '更替窗口长度无效');
  expect(ctx.at < windowEnd, 'succession_window', '更替窗口已经结束，不能发起');
  expect(!db.get("SELECT id FROM successions WHERE status='pending'"), 'succession_pending', '已有等待独立核准的更替');
  const old = activeIssuer(db);
  const generation = db.get('SELECT COALESCE(MAX(generation),0)+1 AS next FROM issuers').next;
  const key = makeKey();
  const fingerprint = publicIdentity(key.publicKey).fingerprint;
  const newId = 'issuer-' + generation;
  expect(!db.get('SELECT id FROM issuers WHERE id=?', newId), 'issuer_generation', '发行世代代号冲突');
  db.run('INSERT INTO issuers(id,generation,public,private,fingerprint,created,active) VALUES(?,?,?,?,?,?,0)',
    newId, generation, key.publicKey, key.privateKey, fingerprint, ctx.at);
  db.run('INSERT INTO successions(id,generation,old_issuer,new_issuer,starts,window_end,checkpoint_seq,checkpoint_head,' +
    'proposed_by,proposed_at,status) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    ctx.id, generation, old.id, newId, starts, windowEnd, 0, '0'.repeat(64), ctx.actor, ctx.at, 'pending');
  return {
    succession: ctx.id, status: 'pending', generation,
    oldIssuer: issuerRef(old),
    newIssuer: { id: newId, generation, publicKey: key.publicKey, fingerprint },
    window: { starts, ends: windowEnd }, note,
    awaiting: 'audit',
  };
}

export function approveSuccession(db, ctx, raw) {
  fields(raw, ['kind', 'succession', 'note']);
  role(db, ctx.actor, ['audit']);
  const note = text(raw.note);
  const row = db.get('SELECT * FROM successions WHERE id=?', code(raw.succession));
  expect(row && row.status === 'pending', 'succession_status', '更替申请不存在或已办理');
  expect(ctx.actor !== row.proposed_by, 'succession_independent', '更替核准人必须独立于发起人');
  expect(ctx.at < row.window_end, 'succession_window', '更替窗口已结束，不能核准');
  const oldIssuer = issuerById(db, row.old_issuer);
  const newIssuer = issuerById(db, row.new_issuer);
  const checkpoint = latestHead(db);
  const body = {
    schema: 1, kind: 'issuer-succession', site: ctx.site, succession: row.id, generation: row.generation,
    oldIssuer: issuerRef(oldIssuer), newIssuer: issuerRef(newIssuer),
    window: { starts: row.starts, ends: row.window_end },
    checkpoint: { seq: checkpoint.seq, head: checkpoint.hash },
    proposedBy: row.proposed_by, proposedAt: row.proposed_at,
    approvedBy: ctx.actor, approvedAt: ctx.at, approvalNote: note,
  };
  const signature = signBody(oldIssuer.private, 'issuer-succession', body);
  db.run('UPDATE issuers SET active=0 WHERE active=1');
  db.run('UPDATE issuers SET active=1 WHERE id=?', newIssuer.id);
  db.run('UPDATE settings SET signing=?,public=? WHERE singleton=1', newIssuer.private, newIssuer.public);
  db.run("UPDATE successions SET status='approved',instrument=?,signature=?,checkpoint_seq=?,checkpoint_head=?," +
    'approved_by=?,approved_at=?,approval_note=? WHERE id=?',
    canonical(body), signature, checkpoint.seq, checkpoint.hash, ctx.actor, ctx.at, note, row.id);
  return {
    succession: row.id, status: 'approved', generation: row.generation,
    oldIssuer: { id: oldIssuer.id, generation: oldIssuer.generation, fingerprint: oldIssuer.fingerprint },
    newIssuer: { id: newIssuer.id, generation: newIssuer.generation, publicKey: newIssuer.public, fingerprint: newIssuer.fingerprint },
    window: body.window, checkpoint: body.checkpoint,
    approval: { by: ctx.actor, at: ctx.at, note }, body, signature,
  };
}

export function cancelSuccession(db, ctx, raw) {
  fields(raw, ['kind', 'succession', 'note']);
  role(db, ctx.actor, ['admin', 'audit']);
  const note = text(raw.note);
  const row = db.get('SELECT * FROM successions WHERE id=?', code(raw.succession));
  expect(row && row.status === 'pending', 'succession_status', '只有待核准的更替可以取消');
  db.run("UPDATE successions SET status='cancelled',cancelled_at=?,cancel_note=? WHERE id=?", ctx.at, note, row.id);
  return { succession: row.id, status: 'cancelled', note };
}

function affectedExhibits(db, issuerId) {
  return db.all(
    'SELECT e.id AS exhibit, e.room AS room, r.title AS roomTitle, e.label AS label, ' +
    'COUNT(a.id) AS oldArrivals, ' +
    '(SELECT COUNT(*) FROM exhibit_arrivals a2 WHERE a2.exhibit=e.id) AS totalArrivals, ' +
    'MIN(a.checked) AS firstChecked, MAX(a.checked) AS lastChecked ' +
    'FROM exhibit_arrivals a JOIN certificates c ON c.id=a.certificate ' +
    'JOIN exhibits e ON e.id=a.exhibit JOIN rooms r ON r.id=e.room ' +
    'WHERE c.issuer=? GROUP BY e.id ORDER BY e.id', issuerId)
    .map((row) => ({
      exhibit: row.exhibit, room: row.room, roomTitle: row.roomTitle, label: row.label,
      oldArrivals: row.oldArrivals, totalArrivals: row.totalArrivals,
      firstChecked: row.firstChecked, lastChecked: row.lastChecked,
    }));
}

export function retireIssuer(db, ctx, raw) {
  fields(raw, ['kind', 'issuer', 'reason']);
  role(db, ctx.actor, ['admin']);
  const target = issuerById(db, raw.issuer);
  expect(target.active === 0, 'issuer_active', '当前在用发行资格不能直接停用，请先办理更替');
  expect(target.retired === null, 'issuer_retired', '该发行资格已经提前停用');
  const reason = text(raw.reason);
  const checkpoint = latestHead(db);
  const body = {
    schema: 1, kind: 'issuer-retirement', site: ctx.site, retirement: ctx.id,
    issuer: issuerRef(target), retiredAt: ctx.at, reason, decidedBy: ctx.actor,
    checkpoint: { seq: checkpoint.seq, head: checkpoint.hash },
  };
  const signature = signBody(target.private, 'issuer-retirement', body);
  db.run('UPDATE issuers SET retired=?,retire_reason=?,retire_by=? WHERE id=?', ctx.at, reason, ctx.actor, target.id);
  db.run('INSERT INTO issuer_retirements VALUES(?,?,?,?,?,?,?)',
    ctx.id, target.id, ctx.at, reason, canonical(body), signature, ctx.actor);
  const affected = affectedExhibits(db, target.id);
  const sites = [...new Set(affected.map((row) => row.room))];
  const oldArrivals = affected.reduce((sum, row) => sum + row.oldArrivals, 0);
  return {
    retirement: ctx.id, issuer: { id: target.id, generation: target.generation, fingerprint: target.fingerprint },
    retiredAt: ctx.at, reason, decidedBy: ctx.actor, checkpoint: body.checkpoint,
    affectedSites: sites, affectedExhibits: affected, oldArrivalCount: oldArrivals,
    convergence: 'immediate', body, signature,
  };
}

export function successionView(db, ctx, raw) {
  fields(raw, ['succession']);
  role(db, ctx.actor, ['audit', 'admin']);
  const row = db.get('SELECT * FROM successions WHERE id=?', code(raw.succession));
  expect(row, 'succession', '没有此更替办理');
  const packet = row.instrument ? { body: JSON.parse(row.instrument), signature: row.signature } : null;
  return {
    id: row.id, generation: row.generation, status: row.status,
    oldIssuer: row.old_issuer, newIssuer: row.new_issuer,
    window: { starts: row.starts, ends: row.window_end },
    checkpoint: { seq: row.checkpoint_seq, head: row.checkpoint_head },
    proposedBy: row.proposed_by, proposedAt: row.proposed_at,
    approvedBy: row.approved_by, approvedAt: row.approved_at, approvalNote: row.approval_note,
    cancelledAt: row.cancelled_at, cancelNote: row.cancel_note, packet,
  };
}

export function issuerStatusView(db, ctx, raw) {
  fields(raw, []);
  role(db, ctx.actor, ['admin', 'audit', 'verifier']);
  const issuers = db.all('SELECT id,generation,fingerprint,created,active,retired,retire_reason,retire_by FROM issuers ORDER BY generation');
  const successions = db.all('SELECT id,generation,old_issuer,new_issuer,starts,window_end,checkpoint_seq,checkpoint_head,' +
    'proposed_by,proposed_at,approved_by,approved_at,approval_note,status FROM successions ORDER BY generation');
  const retirements = db.all('SELECT id,issuer,retired_at,reason,decided_by FROM issuer_retirements ORDER BY retired_at');
  const current = activeIssuer(db);
  return {
    current: { id: current.id, generation: current.generation, fingerprint: current.fingerprint },
    issuers, successions, retirements,
  };
}
