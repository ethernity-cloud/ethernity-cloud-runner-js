// The tags of a suite-2 order against pox-smart-contract-litvm
// spec/proof-tags.json (RFC 5869 A.1 through the proof key's function, the
// proof key of the vectors' challenge, the labels) and spec/result-fields.json
// v6t (the result's tag message and tag, and each suite-2 vector read by the
// runner's form and tag tests).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import { bytesToHex, hexToBytes, suite2Label, utf8Bytes } from '../suite2Crypto.js';
import { hkdfSha256, proofKey, resultTagMessage, tag, v6tCheck } from '../proofTags.js';
import { parseTransactionBytes } from '../utils.js';
import contractBloxberg from '../contract/abi/etnyAbi.js';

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

// The order of a v6t vector: the result's transaction, its chain, its signer
// and its target.
const orderOf = (r, v) => {
  const tx = parseTransactionBytes(contractBloxberg.abi, v.stored.split(':')[1]);
  assert.equal(tx.from.toLowerCase(), r.v6t.taskWallet);
  assert.equal(tx.to.toLowerCase(), r.v6t.pox);
  assert.equal(tx.chainId, 31337n);
  return { chainId: tx.chainId, pox: tx.to, orderId: tx.orderId, taskWallet: tx.from, result: tx.result };
};

test('every suite-2 vector of result-fields.json v6t: the tag\'s message, the tag, and the runner\'s form and tag tests', async (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const key = await proofKey(r.v6t.proofKeyChallenge);
  const suite2 = r.v6t.vectors.filter((v) => v.suite === 2);
  assert.equal(suite2.length, 5);
  for (const v of suite2) {
    const order = orderOf(r, v);
    assert.equal(order.result, v.result, v.name);
    assert.equal(v.result.slice(0, v.result.lastIndexOf(':')), v.body, v.name);
    const message = await resultTagMessage(order, v.body);
    assert.equal(hex(message), v.tagMessage, v.name);
    const why = await v6tCheck(v.result, key, order);
    assert.equal(why, v.expected.tag ? null : v.expected.why, v.name);
    if (v.expected.tag) assert.equal(bytesToHex(await tag(key, message)), v.result.slice(-64), v.name);
  }
});

test('the longest v6t result of result-fields.json reads as tagged', async (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const key = await proofKey(r.v6t.proofKeyChallenge);
  const l = r.v6t.longest;
  const tx = parseTransactionBytes(contractBloxberg.abi, l.stored.split(':')[1]);
  assert.equal(tx.result, l.result);
  assert.equal(tx.chainId, BigInt(l.transaction.chainId));
  assert.equal(await v6tCheck(l.result, key, { chainId: tx.chainId, pox: tx.to, orderId: tx.orderId, taskWallet: tx.from }), l.expected.tag ? null : 'tag');
});
