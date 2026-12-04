import { role } from '../identity/roster.mjs';
import { fields, hash, integer, sha } from '../trust/values.mjs';

export const origin = '0'.repeat(64);

export function traceBody(row) {
  return { seq: row.seq, request: row.request, actor: row.actor, at: row.at, kind: row.kind,
    payload: row.payload, result: row.result, previous: row.previous };
}

function discrepancy(db) {
  const rules = [
    ['session-scope', 'SELECT s.id AS id FROM sessions s JOIN challenges c ON c.id=s.challenge ' +
      'JOIN credentials k ON k.id=s.credential WHERE s.person<>c.person OR s.seat<>c.seat OR s.room<>c.room OR s.epoch<>k.epoch ' +
      'OR s.credential<>c.credential OR s.opened<>c.closed OR s.expires>k.ends OR s.expires<=s.opened'],
    ['session-authority', 'SELECT s.id AS id FROM sessions s JOIN people p ON p.id=s.person ' +
      'JOIN memberships m ON s.person=m.person AND s.room=m.room ' +
      'JOIN rooms r ON r.id=s.room JOIN seats t ON t.id=s.seat JOIN credentials c ON c.id=s.credential ' +
      'WHERE s.ended IS NULL AND (p.suspended IS NOT NULL OR p.epoch<>s.epoch OR m.removed IS NOT NULL ' +
      'OR r.closed IS NOT NULL OR t.disabled IS NOT NULL OR c.revoked IS NOT NULL)'],
    ['double-session', 'SELECT a.id AS id FROM sessions a JOIN sessions b ON a.id<b.id AND (a.person=b.person OR a.seat=b.seat) ' +
      'WHERE a.opened<MIN(b.expires,COALESCE(b.ended,b.expires)) AND b.opened<MIN(a.expires,COALESCE(a.ended,a.expires))'],
    ['declaration-scope', 'SELECT d.id AS id FROM declarations d JOIN sessions s ON s.id=d.session ' +
      'WHERE d.person<>s.person OR d.room<>s.room OR d.counter>s.counter OR d.submitted<s.opened OR d.submitted>=s.expires'],
    ['certificate-review', "SELECT c.id AS id FROM certificates c JOIN declarations d ON d.id=c.declaration " +
      "WHERE d.reviewer<>c.reviewed_by OR d.decision IS NOT 'accept' OR c.issued<d.decided OR c.expires<=c.issued"],
    ['arrival-scope', 'SELECT a.id AS id FROM exhibit_arrivals a JOIN exhibits e ON a.exhibit=e.id ' +
      'JOIN certificates c ON a.certificate=c.id JOIN declarations d ON c.declaration=d.id ' +
      "WHERE d.room<>e.room OR c.audience<>'showcase' OR a.alias<>c.pseudonym OR a.checked<c.issued " +
      'OR a.checked>=c.expires OR a.checked<e.starts OR a.checked>=e.ends ' +
      'OR (e.closed IS NOT NULL AND a.checked>e.closed)'],
    ['exhibit-capacity', 'SELECT e.id AS id FROM exhibits e WHERE (SELECT COUNT(*) FROM exhibit_arrivals a ' +
      'WHERE a.exhibit=e.id)>e.capacity'],
    ['seat-repair', 'SELECT h.id AS id FROM seat_repairs h WHERE h.decision IS NOT NULL ' +
      'AND (h.reviewer IS NULL OR h.decided<h.opened OR h.reviewer=h.proposer OR h.opened<h.hindered)'],
    ['receipt-scope', 'SELECT v.id AS id FROM verifications v JOIN certificates c ON c.id=v.certificate ' +
      'WHERE v.audience<>c.audience OR v.checked<c.issued OR v.checked>=c.expires OR (c.revoked IS NOT NULL AND v.checked>c.revoked)'],
    ['certificate-issuer', 'SELECT c.id AS id FROM certificates c LEFT JOIN issuers i ON i.id=c.issuer WHERE i.id IS NULL'],
    ['edition-issuer', 'SELECT e.id AS id FROM status_editions e LEFT JOIN issuers i ON i.id=e.issuer WHERE i.id IS NULL'],
    ['issuer-active-match', "SELECT i.id AS id FROM issuers i JOIN settings s ON s.singleton=1 " +
      'WHERE i.active=1 AND (s.public<>i.public OR s.signing<>i.private)'],
    ['issuer-active-count', "SELECT 'issuers' AS id WHERE (SELECT COUNT(*) FROM issuers WHERE active=1)<>1"],
    ['succession-approval', "SELECT s.id AS id FROM successions s WHERE s.status='approved' AND (" +
      's.instrument IS NULL OR s.signature IS NULL OR s.approved_by IS NULL OR s.approved_by=s.proposed_by OR ' +
      "NOT EXISTS (SELECT 1 FROM staff st WHERE st.id=s.approved_by AND st.role='audit'))"],
    ['succession-window', "SELECT id AS id FROM successions WHERE status='approved' AND window_end<=starts"],
    ['retirement-record', 'SELECT r.id AS id FROM issuer_retirements r JOIN issuers i ON i.id=r.issuer ' +
      'WHERE i.retired<>r.retired_at OR i.retire_by<>r.decided_by OR i.retire_reason<>r.reason'],
  ];
  return rules.flatMap(([rule, sql]) => db.all(sql + ' ORDER BY id LIMIT 100').map(({ id }) => ({ id, rule })));
}

export function audit(db, ctx, args) {
  fields(args, [], ['through', 'expected']);
  role(db, ctx.actor, ['audit']);
  const head = db.get('SELECT seq,hash,at FROM events ORDER BY seq DESC LIMIT 1');
  const bound = args.through === undefined ? head.seq : integer(args.through, 1, head.seq);
  const expected = args.expected === undefined ? null : sha(args.expected);
  const problems = [];
  let digest = origin;
  let position = 0;
  let lastAt = Number.MIN_SAFE_INTEGER;
  for (const row of db.iterate('SELECT * FROM events WHERE seq<=? ORDER BY seq', bound)) {
    if (row.seq !== position + 1 || row.previous !== digest || row.hash !== hash(traceBody(row)) || row.at < lastAt) {
      problems.push({ id: row.request, rule: 'event-chain' });
      break;
    }
    digest = row.hash;
    position = row.seq;
    lastAt = row.at;
  }
  if (expected && expected !== digest) problems.push({ id: String(bound), rule: 'trusted-head' });
  const current = bound === head.seq;
  if (current) {
    problems.push(...discrepancy(db));
    const store = db.get('SELECT clock FROM settings');
    if (head.at !== store.clock) problems.push({ id: String(head.seq), rule: 'ledger-clock' });
  }
  return { through: position, hash: digest, checkedCurrentState: current,
    status: problems.length ? 'inconsistent' : 'verified', problems };
}

export function timeline(db, ctx, args) {
  fields(args, [], ['after', 'limit']);
  role(db, ctx.actor, ['audit']);
  const after = integer(args.after ?? 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = integer(args.limit ?? 25, 1, 100);
  const rows = db.all('SELECT seq,request,actor,at,kind,previous,hash FROM events WHERE seq>? ORDER BY seq LIMIT ?', after, limit + 1);
  const items = rows.slice(0, limit);
  return { items, next: rows.length > limit ? items.at(-1).seq : null };
}
