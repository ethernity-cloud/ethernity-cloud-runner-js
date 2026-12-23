// What a request is sealed for and followed by lives in the record of that
// request (runner.newRecord) and nowhere else: each attempt of a run has a
// record of its own, empty at its start, the gate read again for it; a
// session handle holds a copy of its request's record and reads no field of
// the runner; each runner holds its own storage, which its requests name.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EthernityCloudRunner from '../runner.js';
import { ECAddress } from '../enums.js';
import { Storage } from '../ipfs.js';
import { KIND } from '../suite2Envelope.js';
import { hexToBytes, readBe } from '../suite2Crypto.js';
import { EthernityCloudSession } from '../session.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { configureHeldCache } from '../heldCache.js';
import { specOrSkip } from './helpers/litvmSpec.js';

const KEY = '0x' + '11'.repeat(32);
const providerOn = (chainId) => ({ getNetwork: async () => ({ chainId: BigInt(chainId) }) });
// The fields a run kept on the runner before each request had a record.
const REQUEST_FIELDS = [
  'nodeAddress', 'requestedNodeAddress', 'challengeHash', 'challengeIPFSHash', 'challengeDigest', 'binding', 'orderId',
  'order', 'ordersOffset', 'doHash', 'doRequest', 'scriptHash', 'fileSetHash', 'orderDeadline', 'resultDeadline',
  'trustedZoneImage', 'runTrustedZoneImage', 'resources', 'enclaveImageIPFSHash', 'enclavePublicKey',
  'enclaveDockerComposeIPFSHash', 'trustedZoneImageIPFSHash', 'enclaveKeySet', 'imageRegistryContract', 'v2Terms'
];

let directory = '';
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'etny-record-'));
  configureHeldCache({ directory });
});
after(async () => {
  configureResultKeyStore();
  await rm(directory, { recursive: true, force: true });
});

// A bloxberg testnet runner whose reads before a request answer at once and
// whose wallet is connected; its events are recorded.
const runnerOn = async () => {
  const runner = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { provider: providerOn(8995), signer: { getAddress: async () => '0xF79648481c486406F0872401bDCfdA2d6152a6E1' } });
  runner.events = [];
  runner.dispatchECEvent = (message) => runner.events.push(message);
  runner.checkWalletBalance = async () => {};
  runner.verifyProtocol = async () => {};
  runner.verifyNodeAddress = async () => '';
  runner.initializeWeb3Connection = async () => {};
  await runner.initializeStorage('http://127.0.0.1:9');
  return runner;
};

test('a runner holds none of the values a request is sealed for: they stand in the record of each request', async () => {
  const runner = await runnerOn();
  for (const field of REQUEST_FIELDS) assert.equal(field in runner, false, field);
  const record = runner.newRecord({ secureLock: 'demo', trustedZone: 'etny-pynithy-testnet-pox20', node: '' });
  assert.equal(record.storage, runner.storage);
  assert.equal(record.poxContract, runner.pox);
  assert.deepEqual(record.secureLock, { name: 'demo', imageHash: null, compose: null });
  assert.deepEqual(record.trustedZone, { name: 'etny-pynithy-testnet-pox20', imageHash: null, keySet: null, certificate: null });
  for (const field of ['chainId', 'pox', 'account', 'contracts', 'clientChallenge', 'seed', 'challenge', 'addHash', 'doRequestId', 'orderId', 'order', 'orderDeadline', 'resultDeadline']) {
    assert.equal(record[field], null, field);
  }
});

test('a second run whose image read fails ends there and names no image of the first', async () => {
  const runner = await runnerOn();
  const records = [];
  let reads = 0;
  runner.initializeImageRegistry = async (record) => {
    records.push(record);
    reads += 1;
    if (reads === 2) throw new Error('the registry did not answer');
    record.secureLock.imageHash = 'bafkreifirstimage';
    record.trustedZone.imageHash = 'bafkreifirstzone';
  };
  const added = [];
  runner.checkAllowance = async () => {};
  runner.getV3ImageMetadata = async (record) => `v3:${record.secureLock.imageHash}`;
  runner.getV3CodeMetadata = async () => 'v4:code';
  runner.getV3InputMedata = async () => 'v4::';
  runner.createDORequest = async (record, image) => { added.push(image); throw new Error('stopped after the add'); };
  await assert.rejects(runner.run(null, 'demo', 'f()'), /stopped after the add/);
  await assert.rejects(runner.run(null, 'demo', 'f()'), /the registry did not answer/);
  assert.deepEqual(added, ['v3:bafkreifirstimage']);
  assert.notEqual(records[1], records[0]);
  assert.equal(records[1].secureLock.imageHash, null);
  assert.equal(records[1].trustedZone.imageHash, null);
});

test('the gate is read at each attempt: a trustedzone registered between two attempts is the second\'s', async () => {
  const runner = await runnerOn();
  runner.taskRetryDelayMs = 0;
  const zones = ['bafkreizoneone', 'bafkreizonetwo'];
  const sealedFor = [];
  runner.initializeImageRegistry = async (record) => {
    record.trustedZone.imageHash = zones.shift();
  };
  runner.processTaskAttempt = async function attempt(record, code) {
    await this.initializeImageRegistry(record);
    sealedFor.push(record.trustedZone.imageHash);
    if (sealedFor.length === 1) throw Object.assign(new Error('the node failed the order'), { operatorFault: true });
    return true;
  };
  await runner.processTask('f()', { resources: null, secureLock: 'demo', trustedZone: 'etny-pynithy-testnet-pox20' });
  assert.deepEqual(sealedFor, ['bafkreizoneone', 'bafkreizonetwo']);
});

test('a later run holds no deadline of a run before: a new record reads its result until its own deadline', async () => {
  const runner = await runnerOn();
  const first = runner.newRecord();
  first.orderDeadline = Date.now() - 3 * 3600 * 1000;
  first.resultDeadline = Date.now() - 2 * 3600 * 1000;
  const second = runner.newRecord();
  assert.equal(second.resultDeadline, null);
  assert.ok(runner.resultReadDeadline(second) >= Date.now() + 119000);
});

test('a session\'s input is sealed to its own request\'s key set after a run of the same runner, and its close reads with its own record', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const runner = await runnerOn();
  const storage = new Storage();
  storage.initializeIntake('bloxberg_testnet', 'https://intake.invalid');
  const keySet = (version) => ({ publicKey: hexToBytes(ks.vectors.images.trustedzone.publicKey), keyVersion: version });
  const record = {
    ...runner.newRecord({ session: true }),
    storage,
    chainId: 8995n,
    pox: ECAddress.BLOXBERG.TESTNET_PROTOCOL_ADDRESS,
    account: '0xF79648481c486406F0872401bDCfdA2d6152a6E1',
    orderId: 31,
    challenge: { line: null, cid: null, digest: new Uint8Array(32).fill(3) },
    trustedZone: { name: 'etny-pynithy-testnet-pox20', imageHash: 'bafkreisessionzone', certificate: null, keySet: keySet(1) },
    poxContract: {
      getProvider: () => ({ send: async () => ({ status: '0x1', blockNumber: '0x1', logs: [] }) }),
      getContract: () => ({ _getOrder: async () => ['0x', '0x', 1n, 1n, 2n] })
    }
  };
  const session = new EthernityCloudSession(runner, record);
  session.sessions = { addInput: Object.assign(async () => ({ hash: `0x${'01'.repeat(32)}` }), { estimateGas: async () => 100000n }) };
  // A run of the same runner after the session's making seals to another
  // key version; the session's record is its own.
  const later = runner.newRecord({ trustedZone: 'etny-pynithy-testnet-pox20' });
  later.trustedZone.keySet = keySet(2);
  record.trustedZone.keySet = keySet(3);
  const { cid } = await runner._sealArtefact(session.record, 'hello', KIND.sessionInput, session.orderId);
  assert.equal(readBe(storage.pending.get(cid), 13, 4), 1n);
  let readWith = null;
  runner.getResultFromOrder = async (r) => { readWith = r; return null; };
  session.pollOutputs = async () => [];
  session.startRefusal = null;
  assert.equal(await session.close(true, 1), null);
  assert.equal(readWith.orderId, 31);
  assert.equal(readWith.challenge.digest, record.challenge.digest);
  assert.equal('orderId' in runner, false);
});

test('two runners hold two storages: each request\'s files go to its own, and a storage chosen meanwhile leaves the other\'s queue', async () => {
  const posted = [];
  const networkFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { posted.push(String(url)); return new Response('{}', { status: 200 }); };
  try {
    const bloxberg = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { privateKey: KEY, provider: providerOn(8995) });
    const amoy = new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { privateKey: KEY, provider: providerOn(80002) });
    bloxberg.initializePublicIntake('https://intake.invalid');
    const cid = await bloxberg.storage.uploadToIPFS('alpha');
    const record = bloxberg.newRecord();
    amoy.initializePublicIntake('https://intake.invalid');
    assert.notEqual(amoy.storage, bloxberg.storage);
    assert.equal(record.storage, bloxberg.storage);
    await record.storage.flushPending(901, [cid]);
    assert.deepEqual(posted, [`https://intake.invalid/payload/bloxberg_testnet/901/${cid}`]);
    const cidB = await amoy.storage.uploadToIPFS('beta');
    await amoy.storage.flushPending(902, [cidB]);
    assert.equal(posted[1], `https://intake.invalid/payload/polygon_amoy/902/${cidB}`);
  } finally {
    globalThis.fetch = networkFetch;
  }
});
