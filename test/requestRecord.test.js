// What a request is sealed for and followed by lives in the record of that
// request (runner.newRecord) and nowhere else: each attempt of a run has a
// record of its own, empty at its start, the gate read again for it; a
// session handle holds a copy of its request's record and reads no field of
// the runner; each runner holds its own storage, which its requests name.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import EthernityCloudRunner from '../runner.js';
import { ECAddress } from '../enums.js';
import { Storage, unixfsCid } from '../ipfs.js';
import { hexToBytes } from '../suite2Crypto.js';
import { EthernityCloudSession } from '../session.js';
import { configureResultKeyStore } from '../resultKeyStore.js';
import { specOrSkip } from './helpers/litvmSpec.js';
import { bodyBytes, filePart } from './helpers/kubo.js';

const KEY = '0x' + '11'.repeat(32);
const providerOn = (chainId) => ({ getNetwork: async () => ({ chainId: BigInt(chainId) }) });
// The fields a run kept on the runner before each request had a record.
const REQUEST_FIELDS = [
  'nodeAddress', 'requestedNodeAddress', 'challengeHash', 'challengeIPFSHash', 'challengeDigest', 'binding', 'orderId',
  'order', 'ordersOffset', 'doHash', 'doRequest', 'scriptHash', 'fileSetHash', 'orderDeadline', 'resultDeadline',
  'trustedZoneImage', 'runTrustedZoneImage', 'resources', 'enclaveImageIPFSHash', 'enclavePublicKey',
  'enclaveDockerComposeIPFSHash', 'trustedZoneImageIPFSHash', 'enclaveKeySet', 'imageRegistryContract', 'v2Terms'
];

after(() => configureResultKeyStore());

// A bloxberg testnet runner whose reads before a request answer at once and
// whose wallet is connected; its events are recorded.
const runnerOn = async () => {
  const runner = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { provider: providerOn(8995), signer: { getAddress: async () => '0xF79648481c486406F0872401bDCfdA2d6152a6E1' } });
  runner.events = [];
  runner.dispatchECEvent = (message) => runner.events.push(message);
  runner.connect = async () => {};
  runner.verifyProtocol = async () => {};
  runner.checkTerms = async () => {};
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
  for (const field of ['chainId', 'pox', 'account', 'contracts', 'clientChallenge', 'seed', 'challenge', 'addHash', 'doRequestId', 'orderId', 'order']) {
    assert.equal(record[field], null, field);
  }
  for (const field of ['orderDeadline', 'resultDeadline']) assert.equal(field in record, false, field);
});

test('a second run whose image read fails ends there and names no image of the first', async () => {
  const runner = await runnerOn();
  const records = [];
  let reads = 0;
  runner.readImages = async (record) => {
    records.push(record);
    reads += 1;
    if (reads === 2) throw new Error('the registry did not answer');
    record.secureLock.imageHash = 'bafkreifirstimage';
    record.trustedZone.imageHash = 'bafkreifirstzone';
  };
  const added = [];
  runner.getV3ImageMetadata = async (record) => `v3:${record.secureLock.imageHash}`;
  runner.getV3CodeMetadata = async () => 'v4:code';
  runner.getV3InputMedata = async () => 'v4::';
  runner.addRequest = async (record, [image]) => { added.push(image); throw new Error('stopped after the add'); };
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
  runner.readImages = async (record) => {
    record.trustedZone.imageHash = zones.shift();
  };
  runner.processTaskAttempt = async function attempt(record, code) {
    await this.readImages(record);
    sealedFor.push(record.trustedZone.imageHash);
    if (sealedFor.length === 1) throw Object.assign(new Error('the node failed the order'), { sendAgain: true });
    return true;
  };
  await runner.processTask('f()', { resources: null, secureLock: 'demo', trustedZone: 'etny-pynithy-testnet-pox20' });
  assert.deepEqual(sealedFor, ['bafkreizoneone', 'bafkreizonetwo']);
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
  // key version; the session's record is its own, and so is the key set its
  // inputs are sealed to.
  const later = runner.newRecord({ trustedZone: 'etny-pynithy-testnet-pox20' });
  later.trustedZone.keySet = keySet(2);
  record.trustedZone.keySet = keySet(3);
  assert.equal(session.record.trustedZone.keySet.keyVersion, 1);
  assert.equal(session.record.storage, storage);
  let readWith = null;
  runner.getResultFromOrder = async (r) => { readWith = r; return null; };
  session.pollOutputs = async () => [];
  session.startRefusal = null;
  assert.equal(await session.close(true, 1), null);
  assert.equal(readWith.orderId, 31);
  assert.equal(readWith.challenge.digest, record.challenge.digest);
  assert.equal('orderId' in runner, false);
});

test('two runners hold two storages: each request\'s files go to its own, and a storage chosen meanwhile leaves the other\'s', async () => {
  const posted = [];
  const networkFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    posted.push(String(url).split('?')[0]);
    const content = filePart(await bodyBytes(init.body), init.headers['Content-Type']);
    return new Response(JSON.stringify({ Hash: unixfsCid(content) }), { status: 200 });
  };
  try {
    const bloxberg = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { privateKey: KEY, provider: providerOn(8995) });
    const amoy = new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { privateKey: KEY, provider: providerOn(80002) });
    await bloxberg.initializeStorage('http://one.invalid:5001');
    const record = bloxberg.newRecord();
    await amoy.initializeStorage('http://two.invalid:5001');
    assert.notEqual(amoy.storage, bloxberg.storage);
    assert.equal(record.storage, bloxberg.storage);
    await record.storage.uploadToIPFS('alpha');
    await amoy.storage.uploadToIPFS('beta');
    assert.deepEqual(posted, ['http://one.invalid:5001/api/v0/add', 'http://two.invalid:5001/api/v0/add']);
    bloxberg.initializePublicIntake();
    assert.equal(record.storage.api.url, 'http://one.invalid:5001/api/v0', 'the record keeps the storage it was made with');
    assert.equal(bloxberg.storage.intake.network, 'bloxberg_testnet');
  } finally {
    globalThis.fetch = networkFetch;
  }
});
