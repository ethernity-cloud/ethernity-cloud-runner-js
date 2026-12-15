// The runner's reading of an image's suite-2 key set against
// pox-smart-contract-litvm spec/key-set.json: every case of vectors.readers
// (K1 to K7) and vectors.unsafe.readers (K1 to K5), every case of
// vectors.runner and vectors.unsafe.runner through the gate's reads of
// stand-in contracts, the key store reached through the PoX's
// approvalsAddress(), and a run refused at the gate before anything is sealed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import { callStandIn } from './helpers/callStandIn.js';
import { bytesToHex, hexToBytes } from '../suite2Crypto.js';
import {
  APPROVALS_REGISTRY_ABI,
  KEY_STORE_ABI,
  KeySetRefusedError,
  POX_APPROVALS_ABI,
  REGISTRY_KEY_SET_ABI,
  VALIDATOR_REGISTRY_KEY_STORE_ABI,
  keySetCheck,
  keySetRecordName,
  readKeySets,
  resolveKeyStore
} from '../keySet.js';
import EthernityCloudRunner from '../runner.js';
import { ECAddress } from '../enums.js';

const SECURELOCK_HASH = 'bafkreisecurelockimage';
const TRUSTEDZONE_HASH = 'bafkreitrustedzoneimage';

const valueOf = (ks, c) => hexToBytes(c.valueIs ? c.valueIs.split('.').reduce((o, k) => o[k], ks.vectors) : c.value);
const recordOf = (r) => ({ version: r.version, key: hexToBytes(r.key) });

test('every case of key-set.json vectors.readers: the first of K1 to K7 that fails', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  assert.equal(ks.vectors.readers.cases.length, 20);
  for (const c of ks.vectors.readers.cases) {
    const value = valueOf(ks, c);
    assert.equal(value.length, c.valueBytes, c.name);
    assert.equal(await keySetCheck({ value, session: c.session, record: recordOf(c.record) }), c.expected, c.name);
  }
});

test('every case of key-set.json vectors.unsafe.readers: the first of K1 to K5 that fails', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  for (const c of ks.vectors.unsafe.readers.cases) {
    assert.equal(await keySetCheck({ value: valueOf(ks, c), session: c.session, record: recordOf(c.record), unsafe: true }), c.expected, c.name);
  }
});

// The registry and the key store of a case: the two values, the two session
// names and the records by name; each read is recorded.
const standIns = (ks, c, reads) => {
  const value = (side) => (side.valueIs === null ? '0x' : `0x${bytesToHex(valueOf(ks, side))}`);
  const registry = {
    imageKeySet: async (hash, suite) => { reads.push(['imageKeySet', hash, Number(suite)]); return value(c.securelock); },
    trustedZoneImageKeySet: async (hash, suite) => { reads.push(['trustedZoneImageKeySet', hash, Number(suite)]); return value(c.trustedzone); },
    getImageSession: async (hash) => { reads.push(['getImageSession', hash]); return c.securelock.session; },
    getTrustedZoneImageSession: async (hash) => { reads.push(['getTrustedZoneImageSession', hash]); return c.trustedzone.session; }
  };
  const records = {};
  if (c.securelock.session) records[keySetRecordName(c.securelock.session)] = c.securelock.record;
  if (c.trustedzone.session) records[keySetRecordName(c.trustedzone.session)] = c.trustedzone.record;
  const keyStore = async () => {
    reads.push(['keyStore']);
    return {
      identityKey: async (name) => {
        reads.push(['identityKey', name]);
        const r = records[name] || { version: 0, key: '0x' };
        return [r.version, r.key, 0];
      }
    };
  };
  return { registry, keyStore };
};

const outcomeOf = async (args) => {
  try {
    const { publicKey, keyVersion } = await readKeySets(args);
    return { suite: 2, key: `0x${bytesToHex(publicKey)}`, keyVersion };
  } catch (e) {
    assert.ok(e instanceof KeySetRefusedError, e.message);
    return { refused: true, securelock: e.securelock, trustedzone: e.trustedzone, message: e.message };
  }
};

test('every case of key-set.json vectors.runner: the key sealed to, or the refusal of the request', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  assert.equal(ks.vectors.images.securelock.recordName, keySetRecordName(ks.vectors.images.securelock.session));
  for (const c of ks.vectors.runner.cases) {
    const reads = [];
    const got = await outcomeOf({ ...standIns(ks, c, reads), securelockHash: SECURELOCK_HASH, trustedzoneHash: TRUSTEDZONE_HASH, unsafe: false });
    const { message, ...outcome } = got;
    assert.deepEqual(outcome, c.expected, c.name);
    assert.deepEqual(reads.filter((r) => r[0].endsWith('KeySet')), [['imageKeySet', SECURELOCK_HASH, 2], ['trustedZoneImageKeySet', TRUSTEDZONE_HASH, 2]], c.name);
    if (got.refused) {
      if (got.securelock) assert.match(message, new RegExp(`securelock image ${SECURELOCK_HASH} .*\\(?${got.securelock === 'K1' ? 'takes no order' : got.securelock}`), c.name);
      if (got.trustedzone) assert.match(message, new RegExp(`trustedzone image ${TRUSTEDZONE_HASH} .*${got.trustedzone === 'K1' ? 'takes no order' : got.trustedzone}`), c.name);
      assert.match(message, /^No request was sent and nothing was sealed/, c.name);
    }
  }
});

test('every case of key-set.json vectors.unsafe.runner: no session name, key store or record is read', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  for (const c of ks.vectors.unsafe.runner.cases) {
    const reads = [];
    const { registry } = standIns(ks, { securelock: { ...c.securelock, session: 'x' }, trustedzone: { ...c.trustedzone, session: 'y' } }, reads);
    const keyStore = async () => { throw new Error('the key store is read on the -unsafe road'); };
    const { message, ...outcome } = await outcomeOf({ registry, keyStore, securelockHash: SECURELOCK_HASH, trustedzoneHash: TRUSTEDZONE_HASH, unsafe: true });
    assert.deepEqual(outcome, c.expected, c.name);
    assert.deepEqual(reads.map((r) => r[0]), ['imageKeySet', 'trustedZoneImageKeySet'], c.name);
  }
});

test('the attested road reads each record at <session>/keyset/2 of one key store, after the value passes K1 to K6', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const c = ks.vectors.runner.cases.find((x) => x.name === 'both');
  const reads = [];
  await outcomeOf({ ...standIns(ks, c, reads), securelockHash: SECURELOCK_HASH, trustedzoneHash: TRUSTEDZONE_HASH, unsafe: false });
  assert.deepEqual(reads, [
    ['imageKeySet', SECURELOCK_HASH, 2],
    ['getImageSession', SECURELOCK_HASH],
    ['keyStore'],
    ['identityKey', `${c.securelock.session}/keyset/2`],
    ['trustedZoneImageKeySet', TRUSTEDZONE_HASH, 2],
    ['getTrustedZoneImageSession', TRUSTEDZONE_HASH],
    ['identityKey', `${c.trustedzone.session}/keyset/2`]
  ]);
  const empty = ks.vectors.runner.cases.find((x) => x.name === 'both-empty');
  const emptyReads = [];
  await outcomeOf({ ...standIns(ks, empty, emptyReads), securelockHash: SECURELOCK_HASH, trustedzoneHash: TRUSTEDZONE_HASH, unsafe: false });
  assert.deepEqual(emptyReads.map((r) => r[0]), ['imageKeySet', 'trustedZoneImageKeySet']);
});

test('the key store is the PoX\'s approvalsAddress(), its registry() and that registry\'s keyStore()', async () => {
  const POX = '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707';
  const APPROVALS = '0x00000000000000000000000000000000000000a1';
  const VALIDATOR_REGISTRY = '0x00000000000000000000000000000000000000b2';
  const KEY_STORE = '0x00000000000000000000000000000000000000c3';
  const provider = callStandIn({
    [POX]: { abi: POX_APPROVALS_ABI, answers: { approvalsAddress: () => APPROVALS } },
    [APPROVALS]: { abi: APPROVALS_REGISTRY_ABI, answers: { registry: () => VALIDATOR_REGISTRY } },
    [VALIDATOR_REGISTRY]: { abi: VALIDATOR_REGISTRY_KEY_STORE_ABI, answers: { keyStore: () => KEY_STORE } },
    [KEY_STORE]: { abi: KEY_STORE_ABI, answers: { identityKey: (name) => [7, `0x${'ab'.repeat(32)}`, 5] } }
  });
  const store = await resolveKeyStore(POX, provider);
  const [version, key] = await store.identityKey('s/keyset/2');
  assert.equal(Number(version), 7);
  assert.equal(key, `0x${'ab'.repeat(32)}`);
  assert.deepEqual(provider.calls.map((c) => [c[0], c[1]]), [[POX, 'approvalsAddress'], [APPROVALS, 'registry'], [VALIDATOR_REGISTRY, 'keyStore'], [KEY_STORE, 'identityKey']]);
});

test('a run whose trustedzone image holds no key set is refused at the gate, its message naming the image', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const REGISTRY = '0x00000000000000000000000000000000000000d4';
  const POX = '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707';
  const secure = ks.vectors.images.securelock;
  const provider = callStandIn({
    [POX]: { abi: POX_APPROVALS_ABI, answers: { approvalsAddress: () => '0x00000000000000000000000000000000000000a1' } },
    '0x00000000000000000000000000000000000000a1': { abi: APPROVALS_REGISTRY_ABI, answers: { registry: () => '0x00000000000000000000000000000000000000b2' } },
    '0x00000000000000000000000000000000000000b2': { abi: VALIDATOR_REGISTRY_KEY_STORE_ABI, answers: { keyStore: () => '0x00000000000000000000000000000000000000c3' } },
    '0x00000000000000000000000000000000000000c3': { abi: KEY_STORE_ABI, answers: { identityKey: () => [secure.record.version, secure.record.key, 0] } },
    [REGISTRY]: {
      abi: REGISTRY_KEY_SET_ABI,
      answers: {
        imageKeySet: () => ks.vectors.images.securelock.value,
        trustedZoneImageKeySet: () => '0x',
        getImageSession: () => ks.vectors.images.securelock.session,
        getTrustedZoneImageSession: () => ks.vectors.images.trustedzone.session
      }
    }
  });
  const runner = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { provider, signer: { getAddress: async () => '0xF79648481c486406F0872401bDCfdA2d6152a6E1', provider } });
  const events = [];
  runner.dispatchECEvent = (message) => events.push(message);
  runner.imageRegistryContract = { getProvider: () => provider, getContract: () => ({ getAddress: async () => REGISTRY }) };
  runner.enclaveImageIPFSHash = SECURELOCK_HASH;
  runner.trustedZoneImageIPFSHash = TRUSTEDZONE_HASH;
  runner.networkConfig = { ...runner.networkConfig, protocolAddress: POX };
  await assert.rejects(runner.readEnclaveKeySet(), (e) => e instanceof KeySetRefusedError && e.securelock === null && e.trustedzone === 'K1' && e.message.includes(TRUSTEDZONE_HASH));
  assert.deepEqual(provider.calls.map((c) => c[1]), ['imageKeySet', 'getImageSession', 'approvalsAddress', 'registry', 'keyStore', 'identityKey', 'trustedZoneImageKeySet']);
  assert.equal(runner.enclaveKeySet, null);
});
