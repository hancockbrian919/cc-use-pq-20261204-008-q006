import { createHash, randomBytes } from 'node:crypto';

export class Refusal extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function expect(test, code, message) {
  if (!test) throw new Refusal(code, message);
}

export function fields(value, required, optional = []) {
  expect(value && Object.getPrototypeOf(value) === Object.prototype, 'object', '需要 JSON 对象');
  const allowed = new Set([...required, ...optional]);
  expect(required.every((name) => Object.hasOwn(value, name)), 'required', '材料缺少字段');
  expect(Object.keys(value).every((name) => allowed.has(name)), 'unexpected', '材料含有未知字段');
}

export function text(value, limit = 240) {
  expect(typeof value === 'string' && value.length > 0 && value.length <= limit &&
    value === value.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value), 'text', '文本格式不符');
  return value;
}

export function code(value) {
  expect(typeof value === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(value), 'identifier', '标识无效');
  return value;
}

export function sha(value) {
  expect(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value), 'digest', '需要小写 SHA-256 摘要');
  return value;
}

export function utc(value) {
  expect(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value),
    'time', '时间应为带毫秒的 UTC 文本');
  const ms = Date.parse(value);
  expect(Number.isFinite(ms) && new Date(ms).toISOString() === value, 'time', '无效时间');
  return ms;
}

export function integer(value, low, high) {
  expect(Number.isSafeInteger(value) && value >= low && value <= high, 'integer', '数值超出范围');
  return value;
}

export function one(value, choices) {
  expect(choices.includes(value), 'choice', '选项无效');
  return value;
}

export function yes(value) {
  expect(typeof value === 'boolean', 'boolean', '需要布尔值');
  return value;
}

export function ordered(value, min, max, parse) {
  expect(Array.isArray(value) && value.length >= min && value.length <= max, 'list', '列表数量不符');
  const items = value.map(parse);
  expect(new Set(items).size === items.length, 'duplicate', '列表条目重复');
  return items.sort();
}

export function canonical(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isSafeInteger(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  expect(value && Object.getPrototypeOf(value) === Object.prototype, 'canonical', '无法编码材料');
  return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

export function hash(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

export function random() {
  return randomBytes(32).toString('hex');
}

export function bytes(value, size) {
  expect(typeof value === 'string' && value.length <= Math.ceil(size / 3) * 4 &&
    /^[A-Za-z0-9+/]*={0,2}$/.test(value), 'base64', '编码不符');
  const result = Buffer.from(value, 'base64');
  expect(result.length === size && result.toString('base64') === value, 'base64', '编码或字节数不符');
  return result;
}
