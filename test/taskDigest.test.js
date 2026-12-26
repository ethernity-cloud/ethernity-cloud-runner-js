// The digests of a suite-2 request, of its result and of its session's rows
// against pox-smart-contract-litvm spec/proof-tags.json: the request digest
// key and the result digest key of vectors.proofKey's challenge, each
// vectors.digests entry by its message and its digest; the output row's
// digest of session-rows.json suite2Session's first output and the input
// row's digest of suite2Inputs.accepted input-v2; the result digest key a
// runner exports of a request its key store holds, and a text held to a
// field 2 with it (textIsField2).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { specOrSkip } from './helpers/litvmSpec.js';
import { runnerWorld } from './helpers/runnerWorld.js';
import { cidv1Raw } from '../ipfs.js';
import { MemoryResultKeyStore, ResultKeyStoreError, configureResultKeyStore } from '../resultKeyStore.js';
import { bytesToHex, concatBytes, hexToBytes, suite2Label, utf8Bytes } from '../suite2Crypto.js';
import { hkdfSha256, inputRowDigest, orderHead, outputRowDigest, proofKey } from '../proofTags.js';
import { requestDigest, requestDigestKey, resultDigest, resultDigestKey, textIsField2 } from '../taskDigest.js';

const hex = (bytes) => `0x${bytesToHex(bytes)}`;

after(() => configureResultKeyStore());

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

// The result digest key a runner exports of a request of the vectors'
// challenge its key store holds, and the store and the CID it is kept
// under.
const exported = async (pt) => {
  const store = new MemoryResultKeyStore();
  configureResultKeyStore({ store });
  const w = runnerWorld();
  const cid = cidv1Raw(utf8Bytes('the challenge line of the vectors\' request'));
  await (await w.runner.keyRing()).keep(cid, { clientChallenge: pt.vectors.proofKey.challenge, seed: new Uint8Array(32).fill(3) });
  return { w, store, cid, key: await w.runner.exportResultDigestKey(cid) };
};

test('a runner exports the result digest key of a request its key store holds, 64 lower-case hex digits, and ends with the store\'s sentence for a request it does not hold', async (t) => {
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!pt) return;
  const { w, store, key } = await exported(pt);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(key, pt.vectors.resultDigestKey.key.slice(2));
  const other = cidv1Raw(utf8Bytes('a request the store does not hold'));
  await assert.rejects(w.runner.exportResultDigestKey(other), (e) => e instanceof ResultKeyStoreError && e.message === `${store.location()} holds no keys of the request of ${other}.`);
  await assert.rejects(w.runner.exportResultKey(other), (e) => e instanceof ResultKeyStoreError && e.message === `${store.location()} holds no keys of the request of ${other}.`);
});

test('textIsField2 holds the result digests of proof-tags.json vectors.digests with the key a runner exports, and no other head, key or form', async (t) => {
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!pt) return;
  const { key } = await exported(pt);
  const results = pt.vectors.digests.filter((v) => v.label === 'ecld-s2-result-digest');
  assert.deepEqual(results.map((v) => v.name), ['result-order-7', 'result-order-8', 'empty-result', 'fixed-text-as-a-result']);
  const other = bytesToHex(await resultDigestKey('another challenge'));
  for (const v of results) {
    const given = { text: v.plaintext, field2: v.digest, resultDigestKey: key, chainId: v.chainId, pox: v.pox, orderId: v.orderId, taskWallet: v.taskWallet };
    assert.equal(await textIsField2(given), true, v.name);
    assert.equal(await textIsField2({ ...given, text: utf8Bytes(v.plaintext) }), true, v.name);
    assert.equal(await textIsField2({ ...given, resultDigestKey: hexToBytes(key) }), true, v.name);
    assert.equal(await textIsField2({ ...given, resultDigestKey: key.toUpperCase() }), true, v.name);
    assert.equal(await textIsField2({ ...given, resultDigestKey: `0x${key}` }), true, v.name);
    assert.equal(await textIsField2({ ...given, resultDigestKey: `0x${key.toUpperCase()}` }), true, v.name);
    for (const changed of [
      { chainId: v.chainId + 1 }, { pox: `0x${'5b'.repeat(20)}` }, { orderId: v.orderId + 1 }, { taskWallet: `0x${'5c'.repeat(20)}` },
      { resultDigestKey: other }, { field2: createHash('sha256').update(utf8Bytes(v.plaintext)).digest('hex') }, { text: `${v.plaintext} ` },
      { field2: v.digest.toUpperCase() }, { field2: `0x${v.digest}` }, { field2: v.digest.slice(1) }, { field2: null }
    ]) {
      assert.equal(await textIsField2({ ...given, ...changed }), false, `${v.name} ${JSON.stringify(Object.keys(changed))}`);
    }
    assert.equal(await textIsField2({ ...given, chainId: BigInt(v.chainId), orderId: BigInt(v.orderId) }), true, v.name);
  }
  const [v] = results;
  const given = { text: v.plaintext, field2: v.digest, resultDigestKey: key, chainId: v.chainId, pox: v.pox, orderId: v.orderId, taskWallet: v.taskWallet };
  for (const refused of [
    { text: null }, { text: 7 }, { resultDigestKey: key.slice(2) }, { resultDigestKey: new Uint8Array(31) }, { resultDigestKey: null },
    { pox: v.pox.slice(2) }, { pox: null }, { taskWallet: `${v.taskWallet}0` }, { orderId: -1 }, { orderId: 2n ** 64n }, { orderId: 1.5 }, { orderId: '7' },
    { chainId: -1n }, { chainId: 2n ** 256n }, { chainId: '31337' }
  ]) {
    await assert.rejects(textIsField2({ ...given, ...refused }), TypeError, JSON.stringify(Object.keys(refused)));
  }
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
