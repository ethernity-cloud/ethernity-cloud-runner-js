// storedResult against pox-smart-contract-litvm spec/ at SPEC_COMMIT: the
// grammar of every vector of result-fields.json `stored`; each vector of
// `v6t.vectors` and `v6t.longest` read in the members' order (the grammar,
// the order, the PoX, the chain, the signer the file states, the form and the
// tag over the pointer of the CID that follows the transaction, the code)
// with its closing position and its run's block by position; `v6.writers` by
// position; agent-objects.json `vectors.result`, `endedBeforeLoop` and
// `terminated`. Then readResult over stored results signed here by the task
// wallet a client challenge and field 3 derive, each test of its order
// failing in turn, and no test made after the first that fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { bytesToHex, hexToBytes, utf8Bytes } from '../suite2Crypto.js';
import { NO_POINTER, proofKey, resultTagMessage, tag, v6tCheck } from '../proofTags.js';
import {
  ADD_RESULT_SELECTOR, READ_TESTS, closingPosition, pointerOf, readResult, readStored, runBlock, storedCid
} from '../storedResult.js';
import { unixfsCid } from '../ipfs.js';

const TRANSACTION_STATUSES = ['decoded', 'otherOrder', 'noCode'];
const coder = ethers.AbiCoder.defaultAbiCoder();
const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

// What the grammar read against what a vector of `stored` states.
const expectedRead = (expected, read, name) => {
  assert.equal(read.status, expected.status, name);
  assert.equal(TRANSACTION_STATUSES.includes(read.status), expected.transaction, name);
  if (expected.transaction) {
    assert.equal(read.orderId, BigInt(expected.orderId), name);
    assert.equal(read.signer, expected.signer, name);
  }
  assert.equal(read.code, expected.code === undefined ? null : BigInt(expected.code), name);
};

test('every stored vector of result-fields.json reads as the file states', (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  assert.equal(r.stored.length, 54);
  for (const v of r.stored) expectedRead(v.expected, readStored(utf8Bytes(v.stored), 7), v.name);
});

test('the rest after the transaction is held as bytes and named as a CID only in its canonical spelling', (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const vectors = Object.fromEntries(r.stored.map((v) => [v.name, v]));
  assert.equal(new TextDecoder().decode(readStored(utf8Bytes(vectors.canonical.stored), 7).rest), 'bafkreiresultcid');
  assert.equal(readStored(utf8Bytes(vectors['no-rest'].stored), 7).rest, null);
  assert.equal(readStored(utf8Bytes(vectors['empty-rest'].stored), 7).rest.length, 0);
  assert.equal(storedCid(utf8Bytes('bafkreiresultcid')), null);
  assert.equal(storedCid(new Uint8Array(0)), null);
  assert.equal(storedCid(null), null);
  const cid = unixfsCid(utf8Bytes('result-fields result object'));
  assert.equal(storedCid(utf8Bytes(cid)), cid);
  assert.equal(storedCid(utf8Bytes(cid.toUpperCase())), null);
  assert.equal(storedCid(utf8Bytes(`${cid.slice(0, -1)}b`)), null);
  assert.equal(storedCid(utf8Bytes(`${cid}\n`)), null);
  const tree = unixfsCid(new Uint8Array(262145).fill(0x61));
  assert.ok(tree.startsWith('bafybei'));
  assert.equal(pointerOf(storedCid(utf8Bytes(tree)))[0], 3);
  assert.equal(pointerOf(cid)[0], 2);
  assert.equal(bytesToHex(pointerOf(cid).subarray(1)), sha256Hex('result-fields result object'));
  assert.equal(pointerOf(null), NO_POINTER);
});

// The members' reading of a stored result for `order`: the grammar, the
// binding to the order, the signer it states, the form and the tag. The
// first failing test or null, with the grammar's reading.
const membersReading = async (stored, order, key) => {
  const read = readStored(stored, order.orderId);
  assert.equal(read.status, 'decoded');
  assert.equal(read.to, order.pox.toLowerCase());
  assert.ok(read.chainId === 0n || read.chainId === BigInt(order.chainId));
  assert.equal(read.signer, order.taskWallet.toLowerCase());
  return [await v6tCheck(read.result, key, order, pointerOf(storedCid(read.rest))), read];
};

const v6tOrder = (r) => ({ chainId: r.transaction.chainId, pox: r.v6t.pox, orderId: 7, taskWallet: r.v6t.taskWallet });

test('each v6t vector reads as the members read it, with its fields by position', async (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!r || !pt) return;
  const key = await proofKey(r.v6t.proofKeyChallenge);
  assert.equal(bytesToHex(key), pt.vectors.proofKey.proofKey.slice(2));
  const order = v6tOrder(r);
  assert.equal(r.v6t.vectors.length, 19);
  for (const v of r.v6t.vectors) {
    const [why, read] = await membersReading(utf8Bytes(v.stored), order, key);
    const fields = read.result.split(':');
    if (v.suite === 1) {
      assert.equal(why, null, v.name);
      assert.equal(read.code, BigInt(v.expected.code), v.name);
      continue;
    }
    assert.equal(why, v.expected.tag ? null : v.expected.why, v.name);
    if (why !== null) continue;
    assert.equal(read.code, BigInt(v.expected.code), v.name);
    const stated = v.expected.closingPosition;
    assert.deepEqual(closingPosition(fields, fields[11] !== '0f'), stated === null ? null : { closeBlock: BigInt(stated.closeBlock), closeRows: BigInt(stated.closeRows) }, v.name);
    assert.deepEqual(runBlock(fields.slice(0, -1)), typeof v.run === 'object' ? v.run : BigInt(v.run), v.name);
  }
});

test('field 20 is read from a suite-2 result of twenty-two fields alone', (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const vectors = Object.fromEntries(r.v6t.vectors.map((v) => [v.name, v]));
  const twenty = vectors['v6t-of-twenty-fields'].result.split(':');
  assert.equal(twenty.length, 21);
  assert.deepEqual(runBlock(twenty.slice(0, -1)), { invalid: { field: 20, why: 'absent' } });
  assert.equal(runBlock(vectors['no-session'].result.split(':').slice(0, -1)), 30001190n);
});

test('the longest stored result reads on its chain over no pointer', async (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const l = r.v6t.longest;
  const stored = utf8Bytes(l.stored);
  assert.equal(stored.length, l.storedBytes);
  assert.equal(stored.length, 2768);
  const read = readStored(stored, 7);
  assert.equal(read.status, 'decoded');
  assert.equal(read.chainId, BigInt(l.transaction.chainId));
  assert.equal(read.rest.length, 62);
  assert.equal(storedCid(read.rest), null);
  const [why] = await membersReading(stored, { ...v6tOrder(r), chainId: BigInt(l.transaction.chainId) }, await proofKey(r.v6t.proofKeyChallenge));
  assert.equal(why, null);
  assert.deepEqual(l.expected, { status: 'decoded', tag: true });
});

test('each writer vector reads by position', (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  assert.equal(r.v6.writers.length, 34);
  for (const w of r.v6.writers) {
    const fields = w.result.split(':');
    assert.equal(fields.length, w.fieldCount, w.name);
    const stated = w.expected.closingPosition;
    const expected = 'invalid' in w.expected
      ? { invalid: w.expected.invalid }
      : (stated === null ? null : { closeBlock: BigInt(stated.closeBlock), closeRows: BigInt(stated.closeRows) });
    assert.deepEqual(closingPosition(fields, w.sessionRequest), expected, w.name);
    assert.deepEqual(runBlock(fields), typeof w.run === 'object' ? w.run : BigInt(w.run), w.name);
  }
});

// agent-objects.json's vectors with the order they name and the proof key of
// session-rows.json suite2Session.
const agentOrSkip = (t) => {
  const objects = specOrSkip(t, 'agent-objects.json');
  const rows = specOrSkip(t, 'session-rows.json');
  if (!objects || !rows) return null;
  const v = objects.vectors;
  return { v, rows, order: { chainId: v.chainId, pox: v.pox, orderId: v.orderId, taskWallet: v.taskWallet }, key: hexToBytes(rows.suite2Session.proofKey) };
};

test('the agent\'s stored results read with their code and their CID', async (t) => {
  const a = agentOrSkip(t);
  if (!a) return;
  for (const vector of [a.v.result.session, a.v.result.plain, a.v.endedBeforeLoop, a.v.terminated]) {
    const stored = utf8Bytes(vector.stored);
    assert.equal(stored.length, vector.storedBytes);
    const [why, read] = await membersReading(stored, a.order, a.key);
    assert.equal(why, null);
    assert.equal(String(read.code), vector.read.code);
    assert.equal(storedCid(read.rest), vector.read.cid);
  }
});

// The stored result of `result`: v3:, the hex of the legacy transaction
// `key` signs for _addResultToOrder(orderId, result) to `to` (EIP-155 on
// `chainId`, v 27 or 28 for 0), and `rest` after a colon where it is given.
const signedStored = async (result, key, chainId, to, orderId, rest, gasLimit = 1000000n) => {
  const data = ethers.concat([ADD_RESULT_SELECTOR, coder.encode(['uint256', 'string'], [orderId, result])]);
  const raw = await new ethers.Wallet(key).signTransaction({ type: 0, nonce: 0, gasPrice: 1000000, gasLimit, to, value: 0, data, chainId });
  const text = utf8Bytes(`v3:${raw}`);
  return rest === null ? text : ethers.getBytes(ethers.concat([text, utf8Bytes(':'), rest]));
};

test('the stored result above the bound is the agent\'s of 2769 bytes, read as any stored result', async (t) => {
  const a = agentOrSkip(t);
  const v5 = specOrSkip(t, 'result-v5.json');
  if (!a || !v5) return;
  const above = a.v.result.aboveBound;
  const plain = v5.examples.plain.result.split(':');
  const body = ['v6t', ...plain.slice(1, 13), `etny-cu-delivered-gflops=${'7'.repeat(above.digits)}`, ...plain.slice(14), '0', '0', '0', '0', '0', '30001190'].join(':');
  const cid = a.v.result.session.resultTxtCid;
  const tagHex = bytesToHex(await tag(a.key, await resultTagMessage(a.order, utf8Bytes(body), pointerOf(cid))));
  const stored = await signedStored(`${body}:${tagHex}`, a.rows.session.taskWalletPrivateKey, a.order.chainId, a.order.pox, a.order.orderId, utf8Bytes(cid), (1n << BigInt(8 * above.gasLimitBytes)) - 1n);
  assert.equal(stored.length, above.storedBytes);
  assert.equal(stored.length, 2769);
  assert.equal(`0x${createHash('sha256').update(stored).digest('hex')}`, above.storedSha256);
  const [why, read] = await membersReading(stored, a.order, a.key);
  assert.equal(why, null);
  assert.equal(read.code, 0n);
  assert.equal(storedCid(read.rest), cid);
});

// ---- readResult over results the derived task wallet signs ----

const CHALLENGE = 'c2f32ba661f2e628556f528ed4c593f58eaaf65c7dcde6e5abdbcf82798e64ba';
const POX = ethers.getAddress(`0x${'5a'.repeat(20)}`);
const CHAIN = 8995;
const ORDER = 7;
const FIELD3 = 'k7p2x9qv4m1zr8t3hw6n';
const OBJECT = unixfsCid(utf8Bytes('the result\'s object'));

// The task wallet's key a trustedzone derives from the two challenges.
const taskKey = (challenge, field3) => `0x${sha256Hex(sha256Hex(challenge + field3))}`;

// [stored result, the CID its tag covers] of a result string of `code`,
// `bodyFields` fields and its tag, tagged under `challenge`'s proof key over
// the pointer of `tagged` (null: no object), signed by the task wallet
// `challenge` and `field3` derive, with `rest` after the transaction and a
// colon (null: no colon).
const signed = async ({
  code = '0', field0 = 'v6t', field3 = FIELD3, challenge = CHALLENGE, chainId = CHAIN, to = POX, orderId = ORDER,
  tagged = OBJECT, rest = utf8Bytes(OBJECT), bodyFields = 21
} = {}) => {
  const key = taskKey(challenge, field3);
  const body = [field0, code, 'a'.repeat(64), field3, '0'.repeat(64), '00', '', '0'.repeat(64), '0', '1'.repeat(64), '0', '0f',
    'etny-esr-commits=0', 'etny-cu-delivered-gflops=', 'etny-esr-gas=0', '0', '1795464060', '0', '0', '0', '30001190'].slice(0, bodyFields).join(':');
  const order = { chainId: CHAIN, pox: POX, orderId: ORDER, taskWallet: new ethers.Wallet(key).address };
  const tagHex = bytesToHex(await tag(await proofKey(challenge), await resultTagMessage(order, utf8Bytes(body), pointerOf(tagged))));
  return [await signedStored(`${body}:${tagHex}`, key, chainId, to, orderId, rest), tagged];
};

test('a stored result of the derived wallet reads with its code and its CID', async () => {
  const [stored, cid] = await signed();
  const reading = await readResult(stored, ORDER, CHAIN, POX.toLowerCase(), CHALLENGE);
  assert.equal(reading.why, null);
  assert.equal(reading.code, 0n);
  assert.equal(reading.cid, cid);
  assert.equal(reading.read.signer, new ethers.Wallet(taskKey(CHALLENGE, FIELD3)).address.toLowerCase());
  const [preEip155] = await signed({ chainId: 0 });
  assert.equal((await readResult(preEip155, ORDER, CHAIN, POX, CHALLENGE)).why, null);
});

test('a result with no object reads over no pointer and names no CID', async () => {
  const [stored] = await signed({ tagged: null, rest: null });
  assert.ok(!new TextDecoder().decode(stored).includes(':bafk'));
  const reading = await readResult(stored, ORDER, CHAIN, POX, CHALLENGE);
  assert.equal(reading.why, null);
  assert.equal(reading.cid, null);
  assert.equal((await readResult((await signed({ tagged: null, rest: utf8Bytes('bafkreiresultcid') }))[0], ORDER, CHAIN, POX, CHALLENGE)).why, null);
  assert.equal((await readResult((await signed({ tagged: null }))[0], ORDER, CHAIN, POX, CHALLENGE)).why, 'tag');
});

test('each test of the reading fails in its place, every test before it standing', async () => {
  const cases = [
    ['notV3', async () => [utf8Bytes('Order 7: Task execution failed'), null]],
    ['noTransaction', async () => [utf8Bytes('v3:Order 7: Task execution failed, no transaction.call was read'), null]],
    ['otherOrder', () => signed({ orderId: 8 })],
    ['pox', () => signed({ to: `0x${'5b'.repeat(20)}` })],
    ['chain', () => signed({ chainId: CHAIN + 1 })],
    ['signer', () => signed(), 'd'.repeat(64)],
    ['form', () => signed({ field0: 'v6' })],
    ['tag', () => signed({ rest: utf8Bytes(unixfsCid(utf8Bytes('another object'))) })],
    ['fields', () => signed({ bodyFields: 20 })],
    ['noCode', () => signed({ code: '+0' })]
  ];
  assert.deepEqual(cases.map(([why]) => why), READ_TESTS);
  for (const [why, made, challenge = CHALLENGE] of cases) {
    const [stored] = await made();
    const reading = await readResult(stored, ORDER, CHAIN, POX, challenge);
    assert.equal(reading.why, why, why);
    assert.equal(reading.code, null, why);
  }
});

test('the tests are the members\' order, with the count of fields before the code', () => {
  assert.deepEqual(READ_TESTS, ['notV3', 'noTransaction', 'otherOrder', 'pox', 'chain', 'signer', 'form', 'tag', 'fields', 'noCode']);
});

test('a test that fails ends the reading: no test after it is made', async () => {
  const otherPox = `0x${'5b'.repeat(20)}`;
  const otherObject = utf8Bytes(unixfsCid(utf8Bytes('another object')));
  const cases = [
    ['otherOrder', await signed({ orderId: 8, to: otherPox, chainId: CHAIN + 1 })],
    ['pox', await signed({ to: otherPox, chainId: CHAIN + 1, field0: 'v6' })],
    ['chain', await signed({ chainId: CHAIN + 1, code: '+0' })],
    ['signer', await signed({ field0: 'v6', challenge: 'e'.repeat(64) })],
    ['form', await signed({ field0: 'v6', bodyFields: 20 })],
    ['tag', await signed({ rest: otherObject, bodyFields: 20, code: '+0' })],
    ['fields', await signed({ bodyFields: 20, code: '+0' })]
  ];
  for (const [why, [stored]] of cases) assert.equal((await readResult(stored, ORDER, CHAIN, POX, CHALLENGE)).why, why, why);
});

test('the selector of the call the trustedzone signs is _addResultToOrder(uint256,string)\'s', () => {
  assert.equal(ethers.hexlify(ADD_RESULT_SELECTOR), ethers.id('_addResultToOrder(uint256,string)').slice(0, 10));
});
