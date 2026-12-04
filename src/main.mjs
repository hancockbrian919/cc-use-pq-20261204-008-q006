import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { Desk } from './db/desk.mjs';
import { offlineStatus } from './review/status-edition.mjs';
import { expect, fields, utc } from './trust/values.mjs';

const usage = [
  'desk FILE init ACTOR UTC REQUEST JSON',
  'desk FILE submit ACTOR UTC REQUEST JSON',
  'desk FILE query ACTOR UTC JSON',
  'desk offline-verify UTC JSON',
  'offline JSON: {publicKey,certificate,edition,scope[,successions,retirements]}',
].join('\n');

function document(path) {
  const stdin = path === '-';
  const file = stdin ? 0 : openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const max = 96 * 1024;
  try {
    const info = fstatSync(file);
    expect(stdin || info.isFile(), 'input_file', '需要普通文件或标准输入');
    expect(!info.isFile() || info.size <= max, 'input_size', '材料超出大小上限');
    const chunks = [];
    let total = 0;
    while (total <= max) {
      const chunk = Buffer.alloc(Math.min(8192, max + 1 - total));
      const got = readSync(file, chunk, 0, chunk.length, null);
      if (!got) break;
      chunks.push(chunk.subarray(0, got));
      total += got;
    }
    expect(total <= max, 'input_size', '材料超出大小上限');
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } catch {
      expect(false, 'input_json', '材料不是有效 UTF-8 JSON');
    }
  } finally {
    if (!stdin) closeSync(file);
  }
}

function main([file, action, actor, at, ...tail]) {
  if (!file || file === '--help') {
    console.log(usage);
    return;
  }
  if (file === 'offline-verify') {
    expect(action && actor && at === undefined && tail.length === 0, 'arguments', '需要核验时刻与核验材料');
    const raw = document(actor);
    fields(raw, ['publicKey', 'certificate', 'edition', 'scope'], ['successions', 'retirements']);
    console.log(JSON.stringify(offlineStatus(
      raw.publicKey, raw.certificate, raw.edition, raw.scope, utc(action),
      { successions: raw.successions ?? [], retirements: raw.retirements ?? [] })));
    return;
  }
  expect(['init', 'submit', 'query'].includes(action) && actor && at &&
    tail.length === (action === 'query' ? 1 : 2), 'arguments', '参数不符，请查看 --help');
  const raw = document(tail.at(-1));
  expect(action !== 'submit' || raw?.kind !== 'initialize', 'operation', '请用 init 建立名册');
  process.umask(0o077);
  const db = new Desk(resolve(file));
  try {
    let result;
    switch (action) {
      case 'init': result = db.initialize(actor, at, tail[0], raw); break;
      case 'submit': result = db.submit(actor, at, tail[0], raw); break;
      case 'query': result = db.query(actor, at, raw); break;
    }
    console.log(JSON.stringify(result));
    if (result.status === 'inconsistent') process.exitCode = 2;
  } finally {
    db.close();
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(JSON.stringify({ code: error.code ?? 'failed', message: error.message }) + '\n');
  process.exitCode = 1;
}
