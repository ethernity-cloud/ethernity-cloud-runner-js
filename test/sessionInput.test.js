// The inputs and the close a suite-2 session writes: each input sealed to the
// trustedzone's suite-2 key as an envelope of kind 0x04 naming the order,
// delivered through the intake, and its input row of version 2 (114 bytes,
// 0x03, the seq, the order, the input's SHA-256, the pointer of the sealed
// object and the tag under the order's proof key and the start's task
// wallet); an input of up to 260,432 bytes is one raw block (kind 2), a
// larger one a UnixFS tree (kind 3) (MATCHING-DESIGN.md D311); a reattached
// session resumes its seq from the input rows on chain; the close row is 0x02
// and the order. The chain and the intake are stand-ins.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { sessionChain } from './helpers/sessionChain.js';
import EthernityCloudRunner from '../runner.js';
import * as ipfs from '../ipfs.js';
import { configureHeldCache } from '../heldCache.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { bytesToHex, hexToBytes, readBe, sha256, utf8Bytes } from '../suite2Crypto.js';
import { EthernityCloudSession } from '../session.js';
import { inputTagMessage, proofKey, tagVerifies } from '../proofTags.js';
import { closeRow } from '../sessionRows.js';

const INTAKE = 'https://intake.invalid';
const delivered = {};
const networkFetch = globalThis.fetch;
let directory = '';

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'etny-held-'));
  configureHeldCache({ directory });
  globalThis.fetch = async (url, init = {}) => {
    const cid = String(url).split('/').pop();
    delivered[cid] = Uint8Array.from(init.body);
    return new Response('{}', { status: 200 });
  };
});

// The storage of the sessions under test: the intake, its deliveries
// recorded in `delivered`.
const storage = new ipfs.Storage();
storage.initializeIntake('bloxberg_testnet', INTAKE);

after(async () => {
  globalThis.fetch = networkFetch;
  configureResultKeyStore();
  await rm(directory, { recursive: true, force: true });
});

// A started session of suite2Session's start on a runner whose trustedzone
// key set is key-set.json's trustedzone image's.
const inputSession = async (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const ks = specOrSkip(t, 'key-set.json');
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const chain = sessionChain({ orderId: sr.orderId, pox: sr.pox, taskWallet: sr.session.taskWallet, attestation: sr.suite2Session.start.attestation });
  chain.start();
  const store = new MemoryResultKeyStore();
  configureResultKeyStore({ store });
  const runner = new EthernityCloudRunner('LOCAL');
  runner.dispatchECEvent = () => {};
  const record = {
    ...runner.newRecord({ session: true }),
    storage,
    chainId: 31337n,
    pox: sr.pox,
    account: '0xF79648481c486406F0872401bDCfdA2d6152a6E1',
    orderId: sr.orderId,
    challenge: { line: null, cid: null, digest: new Uint8Array(32).fill(5) },
    trustedZone: { name: null, imageHash: null, certificate: keyPem, keySet: { publicKey: hexToBytes(ks.vectors.images.trustedzone.publicKey), keyVersion: 1 } },
    poxContract: { getProvider: () => chain.provider, getContract: () => ({ _getOrder: async () => ['0x', '0x', 1n, 1n, 1n] }) }
  };
  await store.put(runner.resultKeyName(record), { seed: new Uint8Array(32), challenge: sr.suite2Session.challenge });
  const attach = async () => {
    const session = new EthernityCloudSession(runner, record);
    session.sessions = chain.contract;
    session.proofKey = await proofKey(sr.suite2Session.challenge);
    session.deadline = Date.now() + 3600 * 1000;
    session.doReq = 3;
    session.inputSeq = await session._countMyInputs();
    return session;
  };
  const order = { chainId: sr.chainId, pox: sr.pox, orderId: sr.orderId, taskWallet: sr.session.taskWallet };
  return { sr, chain, attach, order, key: await proofKey(sr.suite2Session.challenge) };
};

test('an input is sealed as kind 0x04 for its order and written as an input row of version 2 with its tag', async (t) => {
  const s = await inputSession(t);
  if (!s) return;
  const { sr, chain, attach, order, key } = s;
  const session = await attach();
  assert.equal(await session.sendInput('hello'), 0);
  assert.equal(await session.sendInput('again'), 1);
  const rows = chain.logs.InputRow.map((l) => ethers.getBytes(l.args.row));
  assert.equal(rows.length, 2);
  for (const [seq, text] of [[0, 'hello'], [1, 'again']]) {
    const row = rows[seq];
    assert.equal(row.length, 114);
    assert.equal(row[0], 0x03);
    assert.equal(readBe(row, 1, 8), BigInt(seq));
    assert.equal(readBe(row, 9, 8), BigInt(sr.orderId));
    assert.equal(bytesToHex(row.subarray(17, 49)), bytesToHex(await sha256(utf8Bytes(text))));
    assert.equal(row[49], 2);
    const cid = ipfs.pointerCid(2, row.subarray(50, 82));
    const envelope = delivered[cid];
    assert.ok(envelope, 'the intake received the sealed input under the row\'s CID');
    assert.equal(bytesToHex(await sha256(envelope)), bytesToHex(row.subarray(50, 82)));
    assert.equal(envelope[12], 0x04);
    assert.equal(readBe(envelope, 17, 8), BigInt(sr.orderId));
    assert.ok(await tagVerifies(key, inputTagMessage(order, row), row.subarray(82)));
  }
  const reattached = await attach();
  assert.equal(reattached.inputSeq, 2, 'a reattached session resumes its seq');
});

test('an input of 260,432 bytes is one raw block (kind 2); one byte more is a UnixFS tree (kind 3)', async (t) => {
  const s = await inputSession(t);
  if (!s) return;
  const { chain, attach } = s;
  const session = await attach();
  await session.sendInput('a'.repeat(260432));
  await session.sendInput('a'.repeat(260433));
  const kinds = chain.logs.InputRow.map((l) => ethers.getBytes(l.args.row)[49]);
  assert.deepEqual(kinds, [2, 3]);
});

test('the close row is 0x02 and the order', async (t) => {
  const s = await inputSession(t);
  if (!s) return;
  const { sr, chain, attach } = s;
  const session = await attach();
  assert.equal(await session.close(false), null);
  const rows = chain.logs.InputRow.map((l) => ethers.hexlify(l.args.row));
  assert.deepEqual(rows, [ethers.hexlify(closeRow(sr.orderId))]);
  await assert.rejects(session.sendInput('late'), /session is closed/);
});
