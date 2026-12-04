import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { bytes, canonical, expect } from './values.mjs';

export function makeKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
}

export function publicIdentity(value) {
  const content = bytes(value, 44);
  let key;
  try {
    key = createPublicKey({ key: content, format: 'der', type: 'spki' });
  } catch {
    expect(false, 'public_key', '无法读取 Ed25519 公钥');
  }
  expect(key.asymmetricKeyType === 'ed25519' && key.export({ type: 'spki', format: 'der' }).equals(content),
    'public_key', '公钥类型或编码不正确');
  return { key, fingerprint: createHash('sha256').update(content).digest('hex') };
}

function payload(domain, body) {
  return Buffer.from('classroom-desk/v1/' + domain + '\0' + canonical(body), 'utf8');
}

export function signBody(privateKey, domain, body) {
  const key = createPrivateKey({ key: bytes(privateKey, 48), type: 'pkcs8', format: 'der' });
  expect(key.asymmetricKeyType === 'ed25519', 'key_type', '签发密钥类型不匹配');
  return sign(null, payload(domain, body), key).toString('base64');
}

export function checkSignature(key, domain, body, signature) {
  expect(verify(null, payload(domain, body), publicIdentity(key).key, bytes(signature, 64)),
    'signature', '签名与办理材料不匹配');
}

export function signatureValid(key, domain, body, signature) {
  try {
    checkSignature(key, domain, body, signature);
    return true;
  } catch {
    return false;
  }
}
