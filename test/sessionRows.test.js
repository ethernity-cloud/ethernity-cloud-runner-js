// The rows of a suite-2 session against pox-smart-contract-litvm
// spec/session-rows.json: the start (its tag's message, its tag, its head;
// suite2Starts accepted and refused through the runner's start check under
// capability-record.json's trustedzone key), the output rows (their tags,
// digests, signers and heads; suite2Outputs refused), the runner's input row
// of version 2 (suite2Inputs.accepted input-v2) and its close rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import { bytesToHex, hexToBytes, utf8Bytes, sha256 } from '../suite2Crypto.js';
import { outputTagMessage, proofKey, startTagMessage, tag } from '../proofTags.js';
import { closeRow, foldHead, inputRow, outputDigest, outputSigner, readOutputRow, startCheck, startHead } from '../sessionRows.js';

const hex = (bytes) => `0x${bytesToHex(bytes)}`;

const sessionOf = (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const order = { chainId: sr.chainId, pox: sr.pox, orderId: sr.orderId, taskWallet: sr.session.taskWallet };
  return { sr, keyPem, order };
};

test('the start of suite2Session: its tag\'s message, its tag, its head, and the runner\'s start check', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, keyPem, order } = s;
  const key = await proofKey(sr.suite2Session.challenge);
  assert.equal(hex(key), sr.suite2Session.proofKey);
  const start = sr.suite2Session.start;
  assert.equal(hex(startTagMessage(order)), start.tagMessage);
  assert.equal(hex(await tag(key, startTagMessage(order))), start.tag);
  const attestation = hexToBytes(start.attestation);
  assert.equal(attestation.length, start.attestationBytes);
  assert.equal(startHead({ ...order, attestation }), start.startHead);
  assert.equal(await startCheck({ attestation, keyPem, key, order }), null);
});

test('every start of suite2Starts accepted and refused, read in the order der, length, tag', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, keyPem, order } = s;
  const key = await proofKey(sr.suite2Session.challenge);
  assert.deepEqual(sr.suite2Starts.order, ['der', 'length', 'tag']);
  for (const c of sr.suite2Starts.accepted) {
    const attestation = hexToBytes(c.attestation);
    assert.equal(await startCheck({ attestation, keyPem, key, order }), null, c.name);
    assert.equal(startHead({ ...order, attestation }), c.expected.startHead, c.name);
  }
  for (const c of sr.suite2Starts.refused) {
    assert.equal(await startCheck({ attestation: hexToBytes(c.attestation), keyPem, key, order }), c.expected.why, c.name);
  }
});

test('a start signed under another key fails der', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, order } = s;
  const { default: jsrsasign } = await import('jsrsasign');
  const other = jsrsasign.KEYUTIL.generateKeypair('EC', 'secp384r1');
  const otherPem = jsrsasign.KEYUTIL.getPEM(other.pubKeyObj);
  const key = await proofKey(sr.suite2Session.challenge);
  assert.equal(await startCheck({ attestation: hexToBytes(sr.suite2Session.start.attestation), keyPem: otherPem, key, order }), 'der');
});

test('every output row of suite2Session: its tag\'s message and tag, its fields, its digest, its signer and the heads', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, order } = s;
  const key = await proofKey(sr.suite2Session.challenge);
  let head = sr.suite2Session.start.startHead;
  for (const o of sr.suite2Session.outputs) {
    const row = hexToBytes(o.row);
    assert.equal(row.length, o.rowBytes);
    assert.equal(hex(outputTagMessage(order, o.position, row)), o.tagMessage);
    assert.equal(hex(await tag(key, outputTagMessage(order, o.position, row))), o.tag);
    const read = await readOutputRow({ row, position: o.position, key, order });
    assert.equal(read.why, null);
    assert.equal(read.ack, BigInt(o.ack));
    assert.equal(read.status, o.status);
    assert.equal(read.code, o.code);
    if (o.content !== '') assert.equal(bytesToHex(read.sha256), bytesToHex(await sha256(utf8Bytes(o.content))));
    const digest = outputDigest({ ...order, position: o.position, row });
    assert.equal(digest, o.digest);
    assert.equal(outputSigner(digest, o.signature).toLowerCase(), order.taskWallet);
    assert.equal(head, o.previousHead);
    head = foldHead(head, row);
    assert.equal(head, o.headAfter);
  }
  assert.equal(head, sr.suite2Session.outputHead);
});

test('every output row of suite2Outputs.refused fails its test', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, order } = s;
  const key = await proofKey(sr.suite2Session.challenge);
  assert.deepEqual(sr.suite2Outputs.order, ['length', 'version', 'tag']);
  for (const c of sr.suite2Outputs.refused) {
    assert.equal((await readOutputRow({ row: hexToBytes(c.row), position: c.position, key, order })).why, c.expected, c.name);
  }
});

test('the runner\'s input row of version 2 and its tag: suite2Inputs.accepted input-v2', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, order } = s;
  const key = await proofKey(sr.suite2Session.challenge);
  const v1 = hexToBytes(sr.session.inputs[0].row);
  const c = sr.suite2Inputs.accepted.find((x) => x.name === 'input-v2');
  assert.equal(bytesToHex(v1.subarray(17, 49)), bytesToHex(await sha256(utf8Bytes(sr.session.inputs[0].content))));
  const row = await inputRow({ seq: 0, checksum: v1.subarray(17, 49), kind: v1[49], digest: v1.subarray(50, 82), key, order });
  assert.equal(hex(row), c.row);
  assert.equal(row.length, c.rowBytes);
});

test('the close rows of suite2Inputs.accepted: close and close-with-depth', (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr } = s;
  const byName = Object.fromEntries(sr.suite2Inputs.accepted.map((c) => [c.name, c]));
  assert.equal(hex(closeRow(sr.orderId)), byName.close.row);
  assert.equal(hex(closeRow(sr.orderId, 1)), byName['close-with-depth'].row);
});
