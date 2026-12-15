// The result key store: the name of a request's key, and each store's put,
// get, delete and names (memory; files under a directory, each 0600 where
// the platform keeps modes; IndexedDB through fake-indexeddb), the store
// chosen by environment and the one configured.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { bytesToHex, hexToBytes } from '../suite2Crypto.js';
import {
  FileResultKeyStore,
  IndexedDbResultKeyStore,
  MemoryResultKeyStore,
  ResultKeyStoreError,
  configureResultKeyStore,
  openResultKeyStore,
  resultKeyName
} from '../resultKeyStore.js';

const DIGEST = hexToBytes('f5738b7975e8538fba3f7cd05dab0f4096496d84156e34caac202716566ebbd0');
const NAME = resultKeyName({ chainId: 31337, pox: '0x5FC8d32690cc91D4c39d9d3abcBD16989F875707', challengeDigest: DIGEST });
const SEED = hexToBytes('c301d358512d36c2b77e968d359f6c5639858f324be81c4b054d03026e1dfb39');
const CHALLENGE = 'c2f32ba661f2e628556f528ed4c593f58eaaf65c7dcde6e5abdbcf82798e64ba';
const ENTRY = { seed: SEED, challenge: CHALLENGE };

test('a key is named by the chain id, the PoX in lower case and the challenge digest', () => {
  assert.equal(NAME, '31337-0x5fc8d32690cc91d4c39d9d3abcbd16989f875707-f5738b7975e8538fba3f7cd05dab0f4096496d84156e34caac202716566ebbd0');
});

const exercise = async (store) => {
  assert.equal(await store.get(NAME), null);
  await store.put(NAME, ENTRY);
  const kept = await store.get(NAME);
  assert.equal(bytesToHex(kept.seed), bytesToHex(SEED));
  assert.equal(kept.challenge, CHALLENGE);
  assert.deepEqual(await store.names(), [NAME]);
  await assert.rejects(store.put(NAME, { seed: SEED.subarray(1), challenge: CHALLENGE }), ResultKeyStoreError);
  await assert.rejects(store.put(NAME, { seed: SEED, challenge: CHALLENGE.toUpperCase() }), ResultKeyStoreError);
  await assert.rejects(store.put('another name', ENTRY), ResultKeyStoreError);
  await store.delete(NAME);
  assert.equal(await store.get(NAME), null);
  assert.deepEqual(await store.names(), []);
};

test('the memory store keeps, gives back and deletes a key', async () => {
  await exercise(new MemoryResultKeyStore());
});

test('the file store keeps each key in its own file, the entry\'s JSON in lower-case hex', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'result-keys-'));
  try {
    const store = new FileResultKeyStore(path.join(dir, 'keys'));
    await exercise(store);
    await store.put(NAME, ENTRY);
    const file = path.join(dir, 'keys', `${NAME}.key`);
    assert.equal(readFileSync(file, 'utf8'), JSON.stringify({ seed: bytesToHex(SEED), challenge: CHALLENGE }));
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(bytesToHex((await new FileResultKeyStore(path.join(dir, 'keys')).get(NAME)).seed), bytesToHex(SEED));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the IndexedDB store keeps, gives back and deletes a key', async () => {
  await exercise(new IndexedDbResultKeyStore(new IDBFactory()));
});

test('the store is the configured one, else the file store under Node', () => {
  const store = new MemoryResultKeyStore();
  configureResultKeyStore({ store });
  assert.equal(openResultKeyStore(), store);
  configureResultKeyStore({ directory: path.join(tmpdir(), 'unused-result-keys') });
  assert.ok(openResultKeyStore() instanceof FileResultKeyStore);
  configureResultKeyStore();
});
