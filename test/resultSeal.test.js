// The runner's reading of result.txt against pox-smart-contract-litvm
// spec/result-seal.json: the info, the shared secret, the key and the base
// nonce of the hello vector, and every case of vectors.cases in the tests'
// order (each variant built as the generator builds it and held to the
// file's SHA-256 of its text first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { specOrSkip } from './helpers/litvmSpec.js';
import { KEM_MLKEM768_X25519, bytesToHex, decapsulate, hexToBytes, keySchedule, xwingKeyPair } from '../suite2Crypto.js';
import { RESULT_HEADER_BYTES, newResultKey, openResult, resultSealInfo } from '../resultSeal.js';

const hex = (bytes) => `0x${bytesToHex(bytes)}`;
const textSha256 = (text) => `0x${createHash('sha256').update(text, 'ascii').digest('hex')}`;

test('the hello vector: info, shared secret, key and base nonce of the runner\'s reading', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const cb = specOrSkip(t, 'challenge-blob.json');
  const seed = hexToBytes(cb.vectors.resultKey.seed);
  const v = rs.vectors;
  const b = hexToBytes(v.hello.resultTxt);
  const header = b.subarray(0, RESULT_HEADER_BYTES);
  const info = resultSealInfo({ chainId: v.chainId, pox: v.pox, header });
  assert.equal(hex(info), v.hello.info);
  const sharedSecret = decapsulate(KEM_MLKEM768_X25519, b.subarray(RESULT_HEADER_BYTES, RESULT_HEADER_BYTES + 1120), seed);
  assert.equal(hex(sharedSecret), v.hello.sharedSecret);
  const { key, baseNonce } = await keySchedule(KEM_MLKEM768_X25519, sharedSecret, info);
  assert.equal(hex(key), v.hello.key);
  assert.equal(hex(baseNonce), v.hello.baseNonce);
});

test('every case of result-seal.json vectors.cases reads as the file says', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const cb = specOrSkip(t, 'challenge-blob.json');
  const seed = hexToBytes(cb.vectors.resultKey.seed);
  const v = rs.vectors;
  const hello = v.hello.resultTxt;
  const order8 = (() => {
    const b = hexToBytes(hello);
    b.set([0, 0, 0, 0, 0, 0, 0, 8], 12);
    return bytesToHex(b);
  })();
  const ctBit = (() => {
    const b = hexToBytes(hello);
    b[RESULT_HEADER_BYTES + 1120 + 3] ^= 0x01;
    return bytesToHex(b);
  })();
  const texts = { hello, empty: v.empty.resultTxt, 'read-for-order-8': hello, 'header-order-8': order8, 'ct-bit': ctBit, 'other-field-2': hello, 'upper-case': hello.toUpperCase() };
  assert.deepEqual(v.cases.map((c) => c.name), Object.keys(texts));
  for (const c of v.cases) {
    const text = texts[c.name];
    assert.equal(textSha256(text), c.resultTxtSha256, c.name);
    const got = await openResult(text, { orderId: c.orderId ?? v.orderId, seed, chainId: v.chainId, pox: v.pox, field2: c.field2 ?? v.hello.field2 });
    assert.deepEqual(got, c.expected, c.name);
  }
});

test('a result opens only with the key of its request and on its chain and PoX', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const cb = specOrSkip(t, 'challenge-blob.json');
  const v = rs.vectors;
  const read = { orderId: v.orderId, seed: hexToBytes(cb.vectors.resultKey.seed), chainId: v.chainId, pox: v.pox, field2: v.hello.field2 };
  assert.equal((await openResult(v.hello.resultTxt, read)).result, v.hello.result);
  assert.deepEqual(await openResult(v.hello.resultTxt, { ...read, seed: newResultKey().seed }), { why: 'aead' });
  assert.deepEqual(await openResult(v.hello.resultTxt, { ...read, chainId: v.chainId + 1 }), { why: 'aead' });
  assert.deepEqual(await openResult(v.hello.resultTxt, { ...read, pox: '0x0000000000000000000000000000000000000001' }), { why: 'aead' });
});

test('a new result key is 32 random bytes and the public key of that seed', () => {
  const a = newResultKey();
  const b = newResultKey();
  assert.equal(a.seed.length, 32);
  assert.equal(a.publicKey.length, 1216);
  assert.notEqual(bytesToHex(a.seed), bytesToHex(b.seed));
  assert.equal(bytesToHex(xwingKeyPair(a.seed).publicKey), bytesToHex(a.publicKey));
});
