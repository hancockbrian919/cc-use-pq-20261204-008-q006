import { Desk } from '../src/db/desk.mjs';
import { at, declaration, issue, presence, review, room, roster, setupIdentity } from '../demo/fixture.mjs';

export function setup(t, options = {}) {
  const db = new Desk(options.path ?? ':memory:');
  if (t) t.after(() => db.close());
  const initialized = db.initialize('admin', at(0), 'init', options.roster ?? roster);
  const submit = (id, who, seconds, raw) => db.submit(who, at(seconds), id, raw);
  const put = (id, who, seconds, raw) => submit(id, who, seconds, raw).result;
  const view = (view, args, seconds, who = 'audit') => db.query(who, at(seconds), { view, args });
  put('east', 'admin', 1, room('east', options.room));
  put('west', 'admin', 1, room('west'));
  const identity = (who, target, seconds) => setupIdentity(put, who, target, seconds);
  const open = (who, seat, label, seconds, witness) => presence(put, who, seat, label, seconds, witness);
  const item = (id, who, session, seconds, options) => put(id, who.id, seconds, declaration(id, session, who, options));
  const decide = (value, seconds, actor, decision) => review(put, value, seconds, actor, decision);
  const packet = (value, seconds, audience, actor) => issue(put, value, seconds, audience, actor);
  function full(options = {}) {
    const who = identity();
    const session = open(who, 'east-a', 'base', options.open ?? 10);
    const statement = item('first', who, session, (options.open ?? 10) + 3);
    decide(statement, (options.open ?? 10) + 4);
    return { who, session, statement, cert: packet(statement, (options.open ?? 10) + 5, options.audience) };
  }
  return { db, initialized, submit, put, view, identity, open, item, decide, packet, full };
}
