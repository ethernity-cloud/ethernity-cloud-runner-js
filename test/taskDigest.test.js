// The digests of a suite-2 request, of its result and of its session's rows
// against pox-smart-contract-litvm spec/proof-tags.json: the request digest
// key and the result digest key of vectors.proofKey's challenge, each
// vectors.digests entry by its message and its digest; the output row's
// digest of session-rows.json suite2Session's first output and the input
// row's digest of suite2Inputs.accepted input-v2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import { bytesToHex, concatBytes, hexToBytes, suite2Label, utf8Bytes } from '../suite2Crypto.js';
import { hkdfSha256, inputRowDigest, orderHead, outputRowDigest, proofKey } from '../proofTags.js';
import { requestDigest, requestDigestKey, resultDigest, resultDigestKey } from '../taskDigest.js';

const hex = (bytes) => `0x${bytesToHex(bytes)}`;

test('the request digest key and the result digest key of proof-tags.json vectors: their salt, info, PRK and key', async (t) => {
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!pt) return;
  const { challenge } = pt.vectors.proofKey;
  for (const [name, make, label] of [
    ['requestDigestKey', requestDigestKey, 'ecld-s2-request-digest-key'],
    ['resultDigestKey', resultDigestKey, 'ecld-s2-result-digest-key']
  ]) {
    const v = pt.vectors[name];
    assert.equal(hex(new Uint8Array(32)), v.salt, name);
    assert.equal(hex(suite2Label(label)), v.info, name);
    const { prk, okm } = await hkdfSha256(utf8Bytes(challenge), new Uint8Array(32), suite2Label(label), 32);
    assert.equal(hex(prk), v.prk, name);
    assert.equal(hex(okm), v.key, name);
    assert.equal(hex(await make(challenge)), v.key, name);
  }
  assert.notEqual(hex(await requestDigestKey(challenge)), hex(await resultDigestKey(challenge)));
  assert.notEqual(hex(await requestDigestKey(challenge)), hex(await proofKey(challenge)));
});

test('each digest of proof-tags.json vectors.digests: its message and its digest under its key', async (t) => {
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!pt) return;
  const { challenge } = pt.vectors.proofKey;
  const keys = { requestDigestKey: await requestDigestKey(challenge), resultDigestKey: await resultDigestKey(challenge) };
  const roles = { 'ecld-s2-request-payload-digest': 'payload', 'ecld-s2-request-input-digest': 'input' };
  assert.deepEqual(pt.vectors.digests.map((v) => v.name), ['payload', 'input', 'empty-input', 'result-order-7', 'result-order-8', 'empty-result', 'fixed-text-as-a-result']);
  for (const v of pt.vectors.digests) {
    const plaintext = utf8Bytes(v.plaintext);
    if (v.label === 'ecld-s2-result-digest') {
      const order = { chainId: v.chainId, pox: v.pox, orderId: v.orderId, taskWallet: v.taskWallet };
      assert.equal(v.key, 'resultDigestKey', v.name);
      assert.equal(hex(concatBytes(orderHead(v.label, order), plaintext)), v.message, v.name);
      assert.equal(hex(await resultDigest(keys.resultDigestKey, order, plaintext)), `0x${v.digest}`, v.name);
    } else {
      assert.equal(v.key, 'requestDigestKey', v.name);
      assert.equal(hex(concatBytes(suite2Label(v.label), plaintext)), v.message, v.name);
      assert.equal(hex(await requestDigest(keys.requestDigestKey, roles[v.label], plaintext)), `0x${v.digest}`, v.name);
    }
  }
  assert.throws(() => requestDigest(keys.requestDigestKey, 'result', new Uint8Array(0)), TypeError);
});

test('the output row\'s digest of suite2Session\'s first output at its position, and not at another position, order or task wallet', async (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return;
  const key = await proofKey(sr.suite2Session.challenge);
  const order = { chainId: sr.chainId, pox: sr.pox, orderId: sr.orderId, taskWallet: sr.session.taskWallet };
  const output = sr.suite2Session.outputs[0];
  assert.equal(output.position, 0);
  const inRow = bytesToHex(hexToBytes(output.row).subarray(47, 79));
  const content = utf8Bytes(output.content);
  assert.equal(bytesToHex(await outputRowDigest(key, order, 0, content)), inRow);
  assert.notEqual(bytesToHex(await outputRowDigest(key, order, 1, content)), inRow);
  assert.notEqual(bytesToHex(await outputRowDigest(key, { ...order, orderId: sr.orderId + 1 }, 0, content)), inRow);
  assert.notEqual(bytesToHex(await outputRowDigest(key, { ...order, taskWallet: `0x${'45'.repeat(20)}` }, 0, content)), inRow);
});

test('the input row\'s digest of suite2Inputs.accepted input-v2: session.inputs[0]\'s content at seq 0', async (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return;
  const key = await proofKey(sr.suite2Session.challenge);
  const order = { chainId: sr.chainId, pox: sr.pox, orderId: sr.orderId, taskWallet: sr.session.taskWallet };
  const row = hexToBytes(sr.suite2Inputs.accepted.find((c) => c.name === 'input-v2').row);
  const content = utf8Bytes(sr.session.inputs[0].content);
  assert.equal(bytesToHex(await inputRowDigest(key, order, 0, content)), bytesToHex(row.subarray(17, 49)));
  assert.notEqual(bytesToHex(await inputRowDigest(key, order, 1, content)), bytesToHex(row.subarray(17, 49)));
});
