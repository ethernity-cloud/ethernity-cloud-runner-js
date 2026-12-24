// The tags of a suite-2 order against pox-smart-contract-litvm
// spec/proof-tags.json (RFC 5869 A.1 through the proof key's function, the
// proof key of the vectors' challenge, the labels) and spec/result-fields.json
// v6t (the result's tag message of 160 bytes over the pointer of its object
// and its tag, and each suite-2 vector read by the runner's form and tag
// tests).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import { bytesToHex, hexToBytes, suite2Label, utf8Bytes } from '../suite2Crypto.js';
import { NO_POINTER, hkdfSha256, proofKey, resultTagMessage, tag, v6tCheck } from '../proofTags.js';
import { pointerOf, readStored, storedCid } from '../storedResult.js';

const hex = (bytes) => `0x${bytesToHex(bytes)}`;

test('RFC 5869 A.1 through the proof key\'s HKDF-SHA-256: proof-tags.json vectors.rfc5869', async (t) => {
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!pt) return;
  const v = pt.vectors.rfc5869;
  const { prk, okm } = await hkdfSha256(hexToBytes(v.ikm), hexToBytes(v.salt), hexToBytes(v.info), v.length);
  assert.equal(hex(prk), v.prk);
  assert.equal(hex(okm), v.okm);
});

test('the proof key of the vectors\' challenge: proof-tags.json vectors.proofKey', async (t) => {
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!pt) return;
  const v = pt.vectors.proofKey;
  assert.equal(hex(utf8Bytes(v.challenge)), v.challengeBytesHex);
  const { prk } = await hkdfSha256(utf8Bytes(v.challenge), hexToBytes(v.salt), hexToBytes(v.info), 32);
  assert.equal(hex(prk), v.prk);
  assert.equal(hex(await proofKey(v.challenge)), v.proofKey);
});

test('every label of proof-tags.json is its ASCII and 0x00', (t) => {
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!pt) return;
  for (const l of pt.labels.list) assert.equal(hex(suite2Label(l.label)), l.bytesHex, l.label);
});

// The order of a v6t vector, read from its stored result by the grammar:
// the result's transaction, its chain, its signer and its target, and the
// CID that follows it.
const orderOf = (r, v) => {
  const read = readStored(utf8Bytes(v.stored), 7);
  assert.equal(read.status, 'decoded', v.name);
  assert.equal(read.signer, r.v6t.taskWallet);
  assert.equal(read.to, r.v6t.pox);
  assert.equal(read.chainId, 31337n);
  return { chainId: read.chainId, pox: read.to, orderId: read.orderId, taskWallet: read.signer, result: read.result, cid: storedCid(read.rest) };
};

test('every suite-2 vector of result-fields.json v6t: the tag\'s message, the tag, and the runner\'s form and tag tests', async (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const key = await proofKey(r.v6t.proofKeyChallenge);
  assert.equal(r.v6t.vectors.length, 19);
  const suite2 = r.v6t.vectors.filter((v) => v.suite === 2);
  assert.equal(suite2.length, 18);
  for (const v of r.v6t.vectors) {
    const order = orderOf(r, v);
    assert.equal(order.result, v.result, v.name);
    assert.equal(v.result.slice(0, v.result.lastIndexOf(':')), v.body, v.name);
    const message = await resultTagMessage(order, utf8Bytes(v.body), pointerOf(v.object));
    assert.equal(message.length, 160, v.name);
    assert.equal(hex(message), v.tagMessage, v.name);
    assert.ok(order.cid === v.object || ['another-object', 'object-left-out'].includes(v.name), v.name);
    if (v.suite !== 2) continue;
    const why = await v6tCheck(v.result, key, order, pointerOf(order.cid));
    assert.equal(why, v.expected.tag ? null : v.expected.why, v.name);
    if (v.expected.tag) assert.equal(bytesToHex(await tag(key, message)), v.result.slice(-64), v.name);
  }
});

test('the longest v6t result of result-fields.json reads as tagged', async (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const key = await proofKey(r.v6t.proofKeyChallenge);
  const l = r.v6t.longest;
  const stored = utf8Bytes(l.stored);
  assert.equal(stored.length, l.storedBytes);
  const read = readStored(stored, 7);
  assert.equal(read.status, l.expected.status);
  assert.equal(read.result, l.result);
  assert.equal(read.chainId, BigInt(l.transaction.chainId));
  assert.equal(read.rest.length, 62);
  assert.equal(storedCid(read.rest), null);
  assert.equal(await v6tCheck(l.result, key, { chainId: read.chainId, pox: read.to, orderId: read.orderId, taskWallet: read.signer }, NO_POINTER), l.expected.tag ? null : 'tag');
});

test('the result message\'s pointer stands at 127 and 128, and 33 zero bytes where no object is stored', async () => {
  const order = { chainId: 8995, pox: `0x${'ab'.repeat(20)}`, orderId: 7, taskWallet: `0x${'cd'.repeat(20)}` };
  for (const pointer of [NO_POINTER, Uint8Array.of(2, ...new Uint8Array(32).fill(0x11))]) {
    const message = await resultTagMessage(order, utf8Bytes('v6t:0'), pointer);
    assert.equal(message.length, 160);
    assert.equal(hex(message.subarray(0, 15)), hex(suite2Label('ecld-s2-result')));
    assert.equal(hex(message.subarray(47, 67)), order.pox);
    assert.equal(hex(message.subarray(75, 95)), order.taskWallet);
    assert.equal(hex(message.subarray(127)), hex(pointer));
  }
  assert.equal(NO_POINTER.length, 33);
  assert.ok(NO_POINTER.every((b) => b === 0));
});
