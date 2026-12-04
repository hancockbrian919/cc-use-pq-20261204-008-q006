import { checkSignature, signBody } from '../trust/signatures.mjs';
import { canonical, code, expect, fields, integer, one, sha, hash } from '../trust/values.mjs';
import { roomBy, roomRole } from '../identity/roster.mjs';
import { currentState } from '../work/certificates.mjs';

const purposes = ['classroom', 'showcase'];
const dispositions = ['current', 'withdrawn', 'expired', 'identity-changed', 'membership-ended', 'superseded'];
const maxEditionLifetime = 10 * 60000;
const maxItems = 500;

function rowsFor(db, room, audience) {
  return db.all('SELECT c.* FROM certificates c JOIN declarations d ON d.id=c.declaration ' +
    'WHERE d.room=? AND c.audience=? ORDER BY c.id LIMIT ?', room, audience, maxItems + 1);
}

export function issueEdition(db, ctx, raw) {
  fields(raw, ['kind', 'room', 'audience', 'seconds']);
  const room = roomBy(db, raw.room);
  roomRole(db, ctx.actor, room.id, ['admin']);
  const audience = one(raw.audience, purposes);
  const length = integer(raw.seconds, 20, maxEditionLifetime / 1000);
  const rows = rowsFor(db, room.id, audience);
  expect(rows.length <= maxItems, 'edition_limit', '课堂凭证数量超过可离线核对的上限');
  const { signing } = db.get('SELECT signing FROM settings');
  const latest = db.get('SELECT seq,hash FROM events ORDER BY seq DESC LIMIT 1');
  const body = {
    schema: 1, site: ctx.site, edition: ctx.id, room: room.id, audience, issued: ctx.at,
    expires: ctx.at + length * 1000, source: { seq: latest.seq, head: latest.hash },
    entries: rows.map((item) => ({
      id: item.id, document: hash({ body: JSON.parse(item.body), signature: item.signature }),
      state: currentState(db, item, ctx.at), expires: item.expires,
    })),
  };
  const signature = signBody(signing, 'status-edition', body);
  db.run('INSERT INTO status_editions VALUES(?,?,?,?,?,?,?)', ctx.id, room.id, audience,
    ctx.at, body.expires, canonical(body), signature);
  return { body, signature };
}

function editionBody(raw) {
  fields(raw, ['body', 'signature']);
  const edition = raw.body;
  fields(edition, ['schema', 'site', 'edition', 'room', 'audience', 'issued', 'expires', 'source', 'entries']);
  expect(edition.schema === 1, 'edition_format', '不支持这种凭证状态册');
  code(edition.edition);
  code(edition.room);
  one(edition.audience, purposes);
  integer(edition.issued, 1, Number.MAX_SAFE_INTEGER);
  expect(Number.isSafeInteger(edition.expires) && edition.expires > edition.issued &&
    edition.expires - edition.issued <= maxEditionLifetime, 'edition_time', '状态册期限异常');
  fields(edition.source, ['seq', 'head']);
  integer(edition.source.seq, 1, Number.MAX_SAFE_INTEGER);
  sha(edition.source.head);
  expect(Array.isArray(edition.entries) && edition.entries.length <= maxItems, 'edition_size', '状态册条目超上限');
  let last = '';
  for (const entry of edition.entries) {
    fields(entry, ['id', 'document', 'state', 'expires']);
    expect(code(entry.id) > last, 'edition_order', '状态册标识重复或无序');
    sha(entry.document);
    one(entry.state, dispositions);
    integer(entry.expires, 1, Number.MAX_SAFE_INTEGER);
    last = entry.id;
  }
  return edition;
}

export function offlineStatus(publicKey, presented, editionRaw, scope, at) {
  fields(scope, ['site', 'room', 'audience'], ['minimumSeq']);
  const edition = editionBody(editionRaw);
  expect(edition.site === scope.site && edition.room === code(scope.room) && edition.audience === one(scope.audience, purposes),
    'edition_scope', '状态册不适用于核验场合');
  checkSignature(publicKey, 'status-edition', edition, editionRaw.signature);
  expect(edition.issued <= at && at < edition.expires &&
    edition.source.seq >= integer(scope.minimumSeq ?? 1, 1, Number.MAX_SAFE_INTEGER),
  'edition_stale', '状态册未生效、已经过期或早于独立保存的检查点');
  fields(presented, ['body', 'signature']);
  const passport = presented.body;
  fields(passport, ['schema', 'site', 'id', 'room', 'audience', 'alias', 'material', 'assistance', 'revision', 'issued', 'expires']);
  expect(passport.schema === 1 && passport.site === edition.site && passport.room === edition.room &&
    passport.audience === edition.audience, 'edition_certificate_scope', '凭证与状态册场合不同');
  checkSignature(publicKey, 'certificate', passport, presented.signature);
  const match = edition.entries.find((entry) => entry.id === code(passport.id));
  expect(match && match.document === hash(presented), 'edition_missing', '状态册中没有该份发行件');
  return { id: passport.id, supportedAt: edition.issued, validUntil: Math.min(edition.expires, match.expires),
    source: edition.source, authentic: true, status: at >= match.expires ? 'expired' : match.state,
    eligibleAtEdition: match.state === 'current' && at < match.expires };
}

export function editionView(db, ctx, raw) {
  fields(raw, ['edition']);
  const edition = db.get('SELECT * FROM status_editions WHERE id=?', code(raw.edition));
  expect(edition, 'edition', '没有此状态册');
  roomRole(db, ctx.actor, edition.room, ['admin', 'audit', 'verifier']);
  const packet = { body: JSON.parse(edition.body), signature: edition.signature };
  checkSignature(db.get('SELECT public FROM settings').public, 'status-edition', packet.body, packet.signature);
  return packet;
}
