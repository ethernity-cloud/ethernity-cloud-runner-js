// The runner's reading of result.txt against pox-smart-contract-litvm
// spec/result-seal.json: every why it gives a name of reader.tests, the info,
// the shared secret, the key and the base nonce of the hello vector, and
// every case of vectors.cases in the tests' order, read where the stored result
// names the case's CID (each variant built as the generator builds it and
// held to the file's SHA-256 of its text first). The bound of a result.txt
// is the one of the plaintext the trustedzone takes (handover.json
// objects.backMaxBytes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { specOrSkip } from './helpers/litvmSpec.js';
import { KEM_MLKEM768_X25519, bytesToHex, decapsulate, hexToBytes, keySchedule, utf8Bytes, xwingKeyPair } from '../suite2Crypto.js';
import {
  BACK_MAX_BYTES, RESULT_HEADER_BYTES, RESULT_TXT_MAX_BYTES, newResultKey, openResult, resultSealInfo
} from '../resultSeal.js';
import { unixfsCid } from '../ipfs.js';

const hex = (bytes) => `0x${bytesToHex(bytes)}`;
const textSha256 = (text) => `0x${createHash('sha256').update(text, 'ascii').digest('hex')}`;

// The reading of the text `text` (lower-case hex or not) where the stored
// result names `cid`, the CID of its bytes where none is given.
const opened = (text, read, cid = null) => {
  const bytes = utf8Bytes(text);
  return openResult(bytes, { ...read, cid: cid === null ? unixfsCid(bytes) : cid });
};

// The text of each case of vectors.cases `v.cases` by its name: the hello
// vector, the empty one and the one not UTF-8, and the hello vector changed
// as the case says.
const caseTexts = (v) => {
  const hello = v.hello.resultTxt;
  const order8 = hexToBytes(hello);
  order8.set([0, 0, 0, 0, 0, 0, 0, 8], 12);
  const ctBit = hexToBytes(hello);
  ctBit[RESULT_HEADER_BYTES + 1120 + 3] ^= 0x01;
  return {
    hello,
    empty: v.empty.resultTxt,
    'read-for-order-8': hello,
    'header-order-8': bytesToHex(order8),
    'ct-bit': bytesToHex(ctBit),
    'other-field-2': hello,
    'upper-case': hello.toUpperCase(),
    'other-cid': hello,
    'not-utf8': v.notUtf8.resultTxt
  };
};

// Each case of vectors.cases as the reader reads it: [the case, its text,
// what openResult answers].
const readCases = async (rs, cb) => {
  const seed = hexToBytes(cb.vectors.resultKey.seed);
  const v = rs.vectors;
  const texts = caseTexts(v);
  const read = [];
  for (const c of v.cases) {
    read.push([c, texts[c.name], await opened(texts[c.name], { orderId: c.orderId ?? v.orderId, seed, chainId: v.chainId, pox: v.pox, field2: c.field2 ?? v.hello.field2 }, c.cid)]);
  }
  return read;
};

test('every why the reader gives over vectors.cases is a name of reader.tests', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const names = rs.reader.tests.map((x) => x.why);
  const whys = (await readCases(rs, specOrSkip(t, 'challenge-blob.json'))).map(([, , got]) => got.why).filter((why) => why !== null);
  assert.ok(whys.length > 0);
  for (const why of whys) assert.ok(names.includes(why), why);
});

test('the bound of a result.txt is twice the envelope of the largest plaintext the trustedzone takes', (t) => {
  const h = specOrSkip(t, 'handover.json');
  if (!h) return;
  assert.equal(BACK_MAX_BYTES, h.objects.backMaxBytes);
  assert.equal(RESULT_TXT_MAX_BYTES, 2 * (26 + 1120 + BACK_MAX_BYTES + 16));
  assert.equal(RESULT_TXT_MAX_BYTES, 16779540);
});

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
  const v = rs.vectors;
  assert.equal(v.cases.length, 9);
  assert.deepEqual(v.cases.map((c) => c.name), Object.keys(caseTexts(v)));
  for (const [c, text, got] of await readCases(rs, specOrSkip(t, 'challenge-blob.json'))) {
    assert.equal(textSha256(text), c.resultTxtSha256, c.name);
    assert.deepEqual(got, c.expected, c.name);
  }
});

test('a result opens only with the key of its request and on its chain and PoX', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const cb = specOrSkip(t, 'challenge-blob.json');
  const v = rs.vectors;
  const read = { orderId: v.orderId, seed: hexToBytes(cb.vectors.resultKey.seed), chainId: v.chainId, pox: v.pox, field2: v.hello.field2 };
  assert.equal((await opened(v.hello.resultTxt, read)).result, v.hello.result);
  assert.deepEqual(await opened(v.hello.resultTxt, { ...read, seed: newResultKey().seed }), { why: 'aead' });
  assert.deepEqual(await opened(v.hello.resultTxt, { ...read, chainId: v.chainId + 1 }), { why: 'aead' });
  assert.deepEqual(await opened(v.hello.resultTxt, { ...read, pox: '0x0000000000000000000000000000000000000001' }), { why: 'aead' });
});

test('an odd count of hex digits is refused as hex, after the pointer', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const cb = specOrSkip(t, 'challenge-blob.json');
  const v = rs.vectors;
  const read = { orderId: v.orderId, seed: hexToBytes(cb.vectors.resultKey.seed), chainId: v.chainId, pox: v.pox, field2: v.hello.field2 };
  assert.deepEqual(await opened(`${v.hello.resultTxt}0`, read), { why: 'hex' });
  assert.deepEqual(await opened(`${v.hello.resultTxt}0`, read, unixfsCid(utf8Bytes(v.hello.resultTxt))), { why: 'pointer' });
});

test('a new result key is 32 random bytes and the public key of that seed', () => {
  const a = newResultKey();
  const b = newResultKey();
  assert.equal(a.seed.length, 32);
  assert.equal(a.publicKey.length, 1216);
  assert.notEqual(bytesToHex(a.seed), bytesToHex(b.seed));
  assert.equal(bytesToHex(xwingKeyPair(a.seed).publicKey), bytesToHex(a.publicKey));
});
