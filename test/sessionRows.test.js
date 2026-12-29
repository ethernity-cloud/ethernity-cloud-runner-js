// The rows of a suite-2 session against pox-smart-contract-litvm
// spec/session-rows.json: the start (its tag's message, its tag, its head;
// suite2Starts accepted and refused through the runner's start check under
// capability-record.json's trustedzone key), the output rows (their tags over
// 190 bytes, their fields with their block, their heads; suite2Outputs
// refused), the order's input rows read as the trustedzone reads them
// (suite2Inputs accepted, refused and list), the runner's input row of
// version 2 with its checksum and its close rows, and the pointer of a sealed
// session input (suite2Inputs.pointerHoldVectors.runnerPointers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { labelBytes } from './helpers/labelBytes.js';
import { KEMS, KEM_MLKEM1024_P384, beBytes, bytesToHex, concatBytes, hexToBytes, utf8Bytes } from '../suite2Crypto.js';
import { KIND, sealEnvelope } from '../suite2Envelope.js';
import { cidPointer, unixfsCid } from '../ipfs.js';
import { inputRowDigest, outputRowDigest, outputTagMessage, proofKey, startTagMessage, tag } from '../proofTags.js';
import {
  OUTPUT_STATUS, closeRow, foldHead, inputRow, readInputRow, readOutputRow, startCheck, startHead
} from '../sessionRows.js';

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

test('the statuses of an output row are outputStatus\'s, save among them', (t) => {
  const s = sessionOf(t);
  if (!s) return;
  assert.deepEqual(Object.fromEntries(Object.entries(OUTPUT_STATUS).map(([n, name]) => [name, Number(n)])), s.sr.outputStatus);
});

test('every output row of suite2Session: its tag\'s message of 190 bytes and its tag, its fields with its block, and the heads', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, order } = s;
  const key = await proofKey(sr.suite2Session.challenge);
  let head = sr.suite2Session.start.startHead;
  for (const o of sr.suite2Session.outputs) {
    const row = hexToBytes(o.row);
    assert.equal(row.length, o.rowBytes);
    const message = outputTagMessage(order, o.position, row);
    assert.equal(message.length, 190);
    assert.equal(hex(message), o.tagMessage);
    assert.equal(hex(await tag(key, message)), o.tag);
    const read = await readOutputRow({ row, position: o.position, key, order });
    assert.equal(read.why, null);
    assert.equal(read.ack, BigInt(o.ack));
    assert.equal(read.status, o.status);
    assert.equal(read.code, o.code);
    assert.equal(read.block, BigInt(o.block));
    if (o.content !== '') assert.equal(bytesToHex(read.sha256), bytesToHex(await outputRowDigest(key, order, o.position, utf8Bytes(o.content))));
    assert.equal((await readOutputRow({ row, position: o.position + 1, key, order })).why, 'tag', 'the tag holds the position');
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
  assert.equal(sr.suite2Outputs.refused.length, 7);
  for (const c of sr.suite2Outputs.refused) {
    assert.equal((await readOutputRow({ row: hexToBytes(c.row), position: c.position, key, order })).why, c.expected, c.name);
  }
});

// The reading of the input row `row` of suite2Session's order, in the form of
// the file's expected values.
const inputReading = async (row, key, order) => {
  const read = await readInputRow({ row, key, order });
  if (read.kind === 'input') return { kind: 'input', seq: read.seq.toString() };
  if (read.kind === 'close') return { kind: 'close', depth: read.depth };
  return { kind: null, why: read.why };
};

test('every input row of suite2Inputs accepted and refused reads as the trustedzone reads it', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, order } = s;
  const key = await proofKey(sr.suite2Session.challenge);
  assert.deepEqual(sr.suite2Inputs.whys, ['length', 'version', 'otherOrder', 'pointerKind', 'tag']);
  assert.equal(sr.suite2Inputs.accepted.length, 4);
  assert.equal(sr.suite2Inputs.refused.length, 8);
  for (const c of [...sr.suite2Inputs.accepted, ...sr.suite2Inputs.refused]) {
    assert.deepEqual(await inputReading(hexToBytes(c.row), key, order), c.expected, c.name);
  }
});

test('the rows of suite2Inputs.list: an input taken, one outside the layouts by its tag, the close; their head', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, order } = s;
  const key = await proofKey(sr.suite2Session.challenge);
  const { rows, outcome } = sr.suite2Inputs.list;
  let head = ethers.ZeroHash;
  for (const [i, text] of rows.entries()) {
    const row = hexToBytes(text);
    const read = await readInputRow({ row, key, order });
    const want = outcome[i];
    if (want.read === 'taken') assert.deepEqual([read.kind, read.seq.toString()], ['input', want.seq]);
    if (want.read === 'outsideLayout') assert.deepEqual([read.kind, read.why], [null, want.why]);
    if (want.read === 'close') assert.deepEqual([read.kind, read.depth], ['close', want.depth]);
    head = foldHead(head, row);
  }
  assert.equal(head, sr.suite2Inputs.list.head);
});

test('the runner\'s input row of version 2, its checksum the input row\'s digest and its tag: suite2Inputs.accepted input-v2', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr, order } = s;
  const key = await proofKey(sr.suite2Session.challenge);
  const v1 = hexToBytes(sr.session.inputs[0].row);
  const c = sr.suite2Inputs.accepted.find((x) => x.name === 'input-v2');
  const checksum = await inputRowDigest(key, order, 0, utf8Bytes(sr.session.inputs[0].content));
  assert.equal(bytesToHex(checksum), bytesToHex(hexToBytes(c.row).subarray(17, 49)));
  const row = await inputRow({ seq: 0, checksum, kind: v1[49], digest: v1.subarray(50, 82), key, order });
  assert.equal(hex(row), c.row);
  assert.equal(row.length, c.rowBytes);
});

test('the close rows of suite2Inputs.accepted: the runner\'s close row of 9 bytes, and close-with-depth its 9 bytes and the depth of 4', (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr } = s;
  const byName = Object.fromEntries(sr.suite2Inputs.accepted.map((c) => [c.name, c]));
  assert.equal(closeRow(sr.orderId).length, 9);
  assert.equal(closeRow(sr.orderId, 1).length, 9, 'a depth given is not written');
  assert.equal(hex(closeRow(sr.orderId)), byName.close.row);
  assert.equal(hex(concatBytes(closeRow(sr.orderId), beBytes(1, 4))), byName['close-with-depth'].row);
});

test('a sealed session input is one raw block (kind 2) up to an envelope of 262,144 bytes, kind 3 above: pointerHoldVectors.runnerPointers', async (t) => {
  const s = sessionOf(t);
  if (!s) return;
  const { sr } = s;
  const { publicKey } = KEMS[KEM_MLKEM1024_P384].kem.keygen(ethers.getBytes(ethers.id('session-rows pointer hold key')));
  const pointers = sr.suite2Inputs.pointerHoldVectors.runnerPointers;
  assert.deepEqual(pointers.map((c) => c.name), ['one-block', 'two-leaves']);
  for (const c of pointers) {
    const label = c.name.replace('-', ' ');
    const plaintext = labelBytes('session-rows', `pointer hold ${label}`, c.plaintextBytes);
    const envelope = await sealEnvelope({
      kind: KIND.sessionInput, publicKey, keyVersion: 1, orderId: sr.orderId, chainId: sr.chainId, pox: sr.pox, plaintext,
      randomness: labelBytes('session-rows', `${label} randomness`, 80)
    });
    assert.equal(envelope.length, c.envelopeBytes, c.name);
    const cid = unixfsCid(envelope);
    assert.equal(cid, c.pointer.cid, c.name);
    const pointer = cidPointer(cid);
    assert.equal(pointer.kind, c.pointer.kind, c.name);
    assert.equal(hex(pointer.digest), c.pointer.digest, c.name);
  }
});
