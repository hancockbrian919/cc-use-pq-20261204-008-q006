import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { at, roster } from '../demo/fixture.mjs';
import { Desk } from '../src/db/desk.mjs';
import { setup } from './support.mjs';

test('invalid initialization never leaves partial staff, keys, or a clock', (t) => {
  const db = new Desk(':memory:');
  t.after(() => db.close());
  assert.throws(() => db.initialize('audit', at(0), 'boot', roster), { code: 'bootstrap_role' });
  assert.equal(db.all('SELECT id FROM staff').length, 0);
  assert.equal(db.get('SELECT site FROM settings'), undefined);
  assert.throws(() => db.initialize('admin', at(0), 'boot', { ...roster, staff: roster.staff.filter((row) => row.role !== 'guardian') }),
    { code: 'staff' });
  assert.equal(db.all('SELECT id FROM staff').length, 0);
  assert.equal(db.get('SELECT id FROM people'), undefined);
  assert.equal(db.initialize('admin', at(0), 'boot', roster).seq, 1);
  assert.throws(() => db.submit('registry', at(1), 'host', { kind: 'person', label: '重复代号' }),
    { code: 'person_namespace' });
  assert.equal(db.query('audit', at(1), { view: 'audit', args: {} }).through, 1);
});

test('a trusted head protects history independently of present materialized relations', (t) => {
  const f = setup(t);
  const { who, cert, statement } = f.full();
  const before = f.view('audit', {}, 15);
  const pause = f.submit('pause', 'guardian', 16, { kind: 'suspend', person: who.id, reason: '试验中的身份暂停' });
  assert.equal(pause.seq, before.through + 1);
  const earlier = f.view('audit', { through: before.through, expected: before.hash }, 16);
  assert.equal(earlier.status, 'verified');
  assert.equal(earlier.checkedCurrentState, false);
  assert.equal(f.view('audit', { expected: before.hash }, 16).problems[0].rule, 'trusted-head');
  assert.equal(f.view('timeline', { after: before.through, limit: 2 }, 16).items[0].kind, 'suspend');
  assert.throws(() => f.view('timeline', {}, 16, 'guardian'), { code: 'role' });
  f.db.run('UPDATE declarations SET counter=? WHERE id=?', 500, statement.id);
  assert.equal(f.view('audit', {}, 16).problems[0].rule, 'declaration-scope');
  assert.throws(() => f.view('certificate-chain', { certificate: cert.body.id, material: statement.material }, 16),
    { code: 'signature' });
  assert.equal(f.view('verify', { certificate: cert, audience: 'showcase' }, 16).authentic, true);
  f.db.run("UPDATE events SET result='{}' WHERE seq=?", before.through);
  assert.equal(f.view('audit', {}, 16).problems[0].rule, 'event-chain');
});

function cli(db, request, raw) {
  const bin = fileURLToPath(new URL('../src/main.mjs', import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', bin, db,
      'submit', 'host', at(10), request, '-'], { stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (buffer) => { stdout += buffer; });
    child.stderr.on('data', (buffer) => { stderr += buffer; });
    child.once('error', reject);
    child.once('close', (exit) => {
      try { resolve({ exit, output: JSON.parse(exit === 0 ? stdout : stderr) }); }
      catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(raw));
  });
}

test('concurrent witnessed openings cannot reserve one seat for two people', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-contention-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, 'work.sqlite');
  const f = setup(null, { path: database });
  let people;
  try {
    people = [f.identity(), f.identity('student-b', 'east', 6)];
  } finally {
    f.db.close();
  }
  const results = await Promise.all(people.map((person) => cli(database, 'ask-' + person.id, {
    kind: 'challenge', person: person.id, seat: 'east-a', room: 'east', credential: person.credential,
  })));
  assert.deepEqual(results.map((row) => row.exit).sort(), [0, 1]);
  assert.equal(results.find((row) => row.exit).output.code, 'challenge_pending');
  const fresh = new Desk(database);
  try {
    const winner = results.find((row) => !row.exit).output;
    assert.equal(fresh.get('SELECT id FROM challenges WHERE closed IS NULL').id, winner.result.challenge);
    assert.equal(fresh.get('SELECT COUNT(*) AS n FROM challenges').n, 1);
    assert.equal(fresh.query('audit', at(10), { view: 'audit', args: {} }).status, 'verified');
  } finally {
    fresh.close();
  }
});
