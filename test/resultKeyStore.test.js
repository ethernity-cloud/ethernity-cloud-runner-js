// The key store: a request's keys are drawn fresh and nothing of them comes
// from an account; an entry is sealed under a key made from the wallet's
// signature of a fixed text, or not sealed where the seal is 'none'. The
// vectors of test/vectors/result-key-file.json, the Python runner's file as
// it stands: the text, r and s of both wallets, the entry's key, the sealed
// entry and the not-sealed one. Then each byte of the entry changed, another
// name, another wallet, signers that sign differently, refuse or give
// another length or account, a signer that holds no key asked once or
// twice, entries exchanged, a wallet that signs differently than its entries
// were written with, the entry the Python runner writes and an exported one,
// the file's flush, rename and second flush, the IndexedDB store's record
// and durability, and the line told where the store can lose the keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { ethers } from 'ethers';
import EthernityCloudRunner from '../runner.js';
import { ECAddress, ECLog } from '../enums.js';
import {
  NOT_OPENED, entryKey, entrySealed, openEntry, otherAccount, plainEntry, sealText, sealedEntry, signatureSecret
} from '../entrySeal.js';
import { cidPointer, pointerCid } from '../ipfs.js';
import {
  FileResultKeyStore, IndexedDbResultKeyStore, KeyRing, MemoryResultKeyStore, ResultKeyStoreError,
  configureResultKeyStore, mayLose, openResultKeyStore, otherSignature, resultKeySeal, signsDifferently
} from '../resultKeyStore.js';
import { newResultKey } from '../resultSeal.js';
import { bytesToHex, hexToBytes } from '../suite2Crypto.js';
import { generateClientChallenge } from '../utils.js';
import { specOrSkip } from './helpers/litvmSpec.js';
import { counting, repeating, signWithNonce } from './helpers/nonceSigner.js';

const VECTORS = JSON.parse(await readFile(new URL('./vectors/result-key-file.json', import.meta.url), 'utf8'));
const rawCid = (text) => pointerCid(2, createHash('sha256').update(text).digest());
const CID = rawCid('a stored challenge line');
const OTHER = rawCid('another stored challenge line');
const keccakText = (text) => ethers.getBytes(ethers.keccak256(ethers.toUtf8Bytes(text)));

const walletOf = (index) => {
  const wallet = VECTORS.wallets[index];
  return { account: new ethers.Wallet(ethers.hexlify(keccakText(wallet.keyLabel))), wallet };
};

const signOf = (account) => (text) => account.signMessage(text);

const entryOf = () => {
  const e = VECTORS.entry;
  return {
    e,
    salt: keccakText(e.saltLabel),
    nonce: keccakText(e.nonceLabel).subarray(0, 12),
    digest: Uint8Array.from(createHash('sha256').update(e.digestLabel, 'utf8').digest())
  };
};

const secretOf = (wallet) => hexToBytes(wallet.r + wallet.s);

const newKeys = () => ({ clientChallenge: generateClientChallenge(), seed: newResultKey().seed });

const sameKeys = (found, keys) => {
  assert.ok(found, 'the keys are found');
  assert.equal(found.clientChallenge, keys.clientChallenge);
  assert.equal(bytesToHex(found.seed), bytesToHex(keys.seed));
};

const tempDir = async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'result-keys-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

// A ring over a file store in `dir` of the wallet `index` of the vectors.
const ringOf = (dir, { index = 0, seal = 'wallet', sign = null, holdsKey = true, told = () => {} } = {}) => {
  const { account } = walletOf(index);
  return new KeyRing({ store: new FileResultKeyStore(dir), seal, account: account.address, sign: sign || signOf(account), holdsKey, told });
};

// ---- the vectors ----

test("each wallet's text, r and s are the file's", async () => {
  assert.equal(VECTORS.textForm.replace('<the account, 0x and 40 lower-case hex digits>', `0x${'ab'.repeat(20)}`), sealText(`0x${'AB'.repeat(20)}`));
  for (const index of [0, 1]) {
    const { account, wallet } = walletOf(index);
    assert.equal(account.address.toLowerCase(), wallet.account);
    const text = sealText(account.address);
    assert.equal(Buffer.byteLength(text, 'utf8'), wallet.textBytes);
    assert.equal(createHash('sha256').update(text, 'utf8').digest('hex'), wallet.textSha256);
    assert.equal(bytesToHex(signatureSecret(await signOf(account)(text), account.address)), wallet.r + wallet.s);
  }
});

test("the entry's key and the sealed and the not-sealed entry are the file's", async () => {
  const { account, wallet } = walletOf(0);
  const { e, salt, nonce, digest } = entryOf();
  assert.equal(bytesToHex(keccakText(e.challengeLabel)), e.challenge);
  assert.equal(bytesToHex(keccakText(e.seedLabel)), e.seed);
  assert.equal(bytesToHex(cidPointer(e.cid).digest), bytesToHex(digest));
  const secret = secretOf(wallet);
  assert.equal(bytesToHex(await entryKey(secret, salt, account.address)), e.entryKey);
  const sealed = await sealedEntry(account.address, e.challenge, hexToBytes(e.seed), digest, secret, salt, nonce);
  assert.equal(sealed, e.sealed);
  assert.equal(hexToBytes(sealed).length, e.sealedBytes);
  const plain = plainEntry(account.address, e.challenge, hexToBytes(e.seed));
  assert.equal(hexToBytes(plain).length, e.notSealedBytes);
  assert.equal(createHash('sha256').update(plain, 'utf8').digest('hex'), e.notSealedTextSha256);
  const opened = await openEntry(e.sealed, account.address, digest, secret);
  assert.deepEqual([opened.clientChallenge, bytesToHex(opened.seed), opened.sealed], [e.challenge, e.seed, true]);
});

test('a signature of the high s, n - s with the other v, gives the secret of its low form', async () => {
  const { account, wallet } = walletOf(0);
  const text = sealText(account.address);
  const signature = ethers.Signature.from(await signOf(account)(text));
  const n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
  const high = ethers.concat([signature.r, ethers.toBeHex(n - BigInt(signature.s), 32), Uint8Array.of(signature.v === 27 ? 28 : 27)]);
  assert.equal(bytesToHex(signatureSecret(high, account.address)), wallet.r + wallet.s);
});

test('a reader takes one line end behind the hex and nothing else', async () => {
  const { account, wallet } = walletOf(0);
  const { e, digest } = entryOf();
  const secret = secretOf(wallet);
  for (const text of [`${e.sealed}\n`, `${e.sealed}\r\n`]) {
    assert.equal((await openEntry(text, account.address, digest, secret)).clientChallenge, e.challenge);
  }
  for (const text of [`${e.sealed}\n\n`, ` ${e.sealed}`, e.sealed.toUpperCase(), `${e.sealed}0`]) {
    await assert.rejects(openEntry(text, account.address, digest, secret), { name: 'EntryRefused' });
  }
});

test('each byte of the entry changed in turn does not open', async () => {
  const { account, wallet } = walletOf(0);
  const { e, digest } = entryOf();
  const secret = secretOf(wallet);
  const data = hexToBytes(e.sealed);
  for (let index = 0; index < data.length; index += 1) {
    const changed = Uint8Array.from(data);
    changed[index] ^= 0x01;
    await assert.rejects(openEntry(bytesToHex(changed), account.address, digest, secret), { name: 'EntryRefused' }, `byte ${index}`);
  }
});

test('another name and another wallet do not open the entry', async () => {
  const { account, wallet } = walletOf(0);
  const { account: other, wallet: otherWallet } = walletOf(1);
  const { e, digest } = entryOf();
  await assert.rejects(openEntry(e.sealed, account.address, cidPointer(OTHER).digest, secretOf(wallet)), { name: 'EntryRefused', message: NOT_OPENED });
  await assert.rejects(openEntry(e.sealed, other.address, digest, secretOf(otherWallet)), { name: 'EntryRefused', message: otherAccount(wallet.account, otherWallet.account) });
});

// ---- the key ring ----

test('a signer that signs differently, refuses, or gives another form keeps no entry', async (t) => {
  const { account } = walletOf(0);
  const { account: other } = walletOf(1);
  const cases = [
    ['differently', signWithNonce(account, counting(2n ** 200n)), 'signs the text of the result keys differently'],
    ['refuses', async () => { throw new Error('the wallet refused'); }, 'did not sign the text of the result keys'],
    ['66 bytes', async (text) => `${await account.signMessage(text)}00`, 'not 65 bytes'],
    ['another account', signOf(other), 'is of the account']
  ];
  for (const [signer, sign, why] of cases) {
    const dir = await tempDir(t);
    const ring = ringOf(dir, { sign });
    const refused = await ring.keep(CID, newKeys()).then(() => null, (error) => error);
    assert.ok(refused instanceof ResultKeyStoreError, signer);
    assert.ok(refused.message.includes(why), `${signer}: ${refused.message}`);
    assert.deepEqual(await readdir(dir), [], signer);
    if (signer === 'differently') {
      assert.equal(refused.message, signsDifferently(account.address.toLowerCase()));
      assert.ok(refused.message.includes("configureResultKeyStore({ seal: 'none' })"));
    }
  }
});

test('a wallet that signs differently is asked twice once, and one that does not sign each time', async (t) => {
  const { account } = walletOf(0);
  const dir = await tempDir(t);
  const asked = [];
  const differently = signWithNonce(account, counting(2n ** 200n));
  const ring = ringOf(dir, { sign: (text) => { asked.push(text); return differently(text); } });
  for (const step of [() => ring.keep(CID, newKeys()), () => ring.secret(), () => ring.keep(OTHER, newKeys())]) {
    await assert.rejects(step(), { name: 'ResultKeyStoreError', message: signsDifferently(account.address.toLowerCase()) });
  }
  assert.equal(asked.length, 2);
  assert.deepEqual(await readdir(dir), []);
  const refusals = [];
  const refusing = ringOf(dir, { sign: async (text) => { refusals.push(text); throw new Error('the wallet refused'); } });
  for (let i = 0; i < 2; i += 1) await assert.rejects(refusing.secret(), { name: 'ResultKeyStoreError' });
  assert.equal(refusals.length, 2);
});

test('the signature is asked twice once and held in memory', async (t) => {
  const { account } = walletOf(0);
  const asked = [];
  const ring = ringOf(await tempDir(t), { sign: (text) => { asked.push(text); return account.signMessage(text); } });
  const keys = newKeys();
  await ring.keep(CID, keys);
  await ring.keep(OTHER, newKeys());
  sameKeys(await ring.find(CID), keys);
  assert.deepEqual(asked, [sealText(account.address), sealText(account.address)]);
});

test('a signer that holds no key is asked once where an entry opens with its signature, and twice where none does', async (t) => {
  const { account } = walletOf(0);
  const dir = await tempDir(t);
  const asked = [];
  const sign = (text) => { asked.push(text); return account.signMessage(text); };
  const keys = newKeys();
  await ringOf(dir, { sign, holdsKey: false }).keep(CID, keys);
  assert.equal(asked.length, 2, 'no entry stands: asked twice');
  asked.length = 0;
  sameKeys(await ringOf(dir, { sign, holdsKey: false }).find(CID), keys);
  assert.equal(asked.length, 1, 'an entry opens with the first signature: asked once');
  asked.length = 0;
  await ringOf(dir, { sign, holdsKey: true }).secret();
  assert.equal(asked.length, 2, 'a signer that holds its key: asked twice');
});

test('a sealed entry is kept as its text under its CID and found again by a new ring', async (t) => {
  const dir = await tempDir(t);
  const keys = newKeys();
  await ringOf(dir).keep(CID, keys);
  assert.deepEqual(await readdir(dir), [`${CID}.key`]);
  const text = await readFile(path.join(dir, `${CID}.key`), 'ascii');
  assert.equal(text.length, 300);
  assert.equal(entrySealed(text), true);
  assert.equal(text.includes(keys.clientChallenge), false);
  assert.equal(text.includes(bytesToHex(keys.seed)), false);
  sameKeys(await ringOf(dir).find(CID), keys);
  assert.equal(await ringOf(dir).find(OTHER), null);
});

test("with the seal 'none' entries are kept not sealed and no signature is asked", async (t) => {
  const dir = await tempDir(t);
  const keys = newKeys();
  const ring = ringOf(dir, { seal: 'none', sign: async () => { throw new Error('a signature was asked'); } });
  await ring.keep(CID, keys);
  const text = await readFile(path.join(dir, `${CID}.key`), 'ascii');
  assert.equal(text.length, 180);
  assert.equal(entrySealed(text), false);
  sameKeys(await ring.find(CID), keys);
  assert.throws(() => configureResultKeyStore({ seal: 'plain' }), TypeError);
});

test("two entries of one wallet exchanged, and another wallet's entry under its name, do not open", async (t) => {
  const dir = await tempDir(t);
  const ring = ringOf(dir);
  await ring.keep(CID, newKeys());
  await ring.keep(OTHER, newKeys());
  const first = await readFile(path.join(dir, `${CID}.key`), 'ascii');
  const second = await readFile(path.join(dir, `${OTHER}.key`), 'ascii');
  await writeFile(path.join(dir, `${CID}.key`), second);
  await writeFile(path.join(dir, `${OTHER}.key`), first);
  for (const name of [CID, OTHER]) await assert.rejects(ring.find(name), { name: 'ResultKeyStoreError', message: NOT_OPENED });
  const otherStore = path.join(dir, 'wallet 2');
  await ringOf(otherStore, { index: 1 }).keep(CID, newKeys());
  await writeFile(path.join(dir, `${CID}.key`), await readFile(path.join(otherStore, `${CID}.key`), 'ascii'));
  await assert.rejects(ring.find(CID), (error) => error instanceof ResultKeyStoreError && error.message.includes('This entry is sealed for the wallet'));
});

test('a wallet that signs differently than its entries were written with is told, and they stay', async (t) => {
  const { account } = walletOf(0);
  const dir = await tempDir(t);
  await ringOf(dir).keep(CID, newKeys());
  await ringOf(dir).keep(OTHER, newKeys());
  const contents = async () => Object.fromEntries(await Promise.all((await readdir(dir)).map(async (name) => [name, (await readFile(path.join(dir, name))).toString('hex')])));
  const before = await contents();
  const told = [];
  const changed = signWithNonce(account, repeating(2n ** 200n + 1n));
  const text = sealText(account.address);
  assert.notEqual(await changed(text), await account.signMessage(text));
  const ring = new KeyRing({ store: new FileResultKeyStore(dir), seal: 'wallet', account: account.address, sign: changed, holdsKey: true, told: (line) => told.push(line) });
  await assert.rejects(ring.find(CID), { name: 'ResultKeyStoreError', message: NOT_OPENED });
  assert.deepEqual(told, [otherSignature(2, account.address.toLowerCase(), dir)]);
  assert.deepEqual(await contents(), before);
});

test('the entry the Python runner writes and an exported one are read', async (t) => {
  const dir = await tempDir(t);
  const { e } = entryOf();
  await new FileResultKeyStore(dir).put(e.cid, e.sealed);
  const ring = ringOf(dir);
  const keys = { clientChallenge: e.challenge, seed: hexToBytes(e.seed) };
  sameKeys(await ring.find(e.cid), keys);
  const exported = await ring.export(e.cid);
  assert.equal(createHash('sha256').update(exported, 'utf8').digest('hex'), e.notSealedTextSha256);
  const elsewhere = path.join(dir, 'elsewhere');
  await new FileResultKeyStore(elsewhere).put(e.cid, `${exported}\n`);
  sameKeys(await ringOf(elsewhere).find(e.cid), keys);
  await assert.rejects(ring.export(CID), { name: 'ResultKeyStoreError' });
});

test('a kept entry that does not come back is refused', async (t) => {
  const ring = ringOf(await tempDir(t));
  ring.store.get = async () => null;
  await assert.rejects(ring.keep(CID, newKeys()), (error) => error instanceof ResultKeyStoreError && error.message.includes('do not come back'));
});

// ---- the file store ----

// The opens, syncs and renames of the file store's put, in order, each with
// the path it names (fs.promises' open and rename wrapped, and the sync of
// the handles they open).
const recordingFs = (t) => {
  const calls = [];
  const { open, rename } = fsp;
  const paths = new WeakMap();
  fsp.open = async (file, ...rest) => {
    const handle = await open(file, ...rest);
    calls.push(['open', String(file)]);
    paths.set(handle, String(file));
    const { sync } = handle;
    handle.sync = async () => {
      calls.push(['sync', paths.get(handle)]);
      return sync.call(handle);
    };
    return handle;
  };
  fsp.rename = async (from, to) => {
    calls.push(['rename', String(from), String(to)]);
    return rename(from, to);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fsp.open = open;
    fsp.rename = rename;
    syncBuiltinESMExports();
  });
  return calls;
};

test('the file is flushed, renamed and flushed again before put returns', async (t) => {
  const dir = await tempDir(t);
  const store = new FileResultKeyStore(dir);
  await store.names();
  const calls = recordingFs(t);
  await store.put(CID, 'ab');
  await store.put(CID, 'cd');
  const file = path.join(dir, `${CID}.key`);
  const again = process.platform === 'win32' ? file : dir;
  const one = [['open', `${file}.tmp`], ['sync', `${file}.tmp`], ['rename', `${file}.tmp`, file], ['open', again], ['sync', again]];
  assert.deepEqual(calls, [...one, ...one]);
  assert.deepEqual(await readdir(dir), [`${CID}.key`]);
  assert.equal(await store.get(CID), 'cd');
});

test('an entry is readable and writable by its owner alone', { skip: process.platform === 'win32' && 'POSIX file modes' }, async (t) => {
  const dir = await tempDir(t);
  await ringOf(dir).keep(CID, newKeys());
  assert.equal((await stat(path.join(dir, `${CID}.key`))).mode & 0o777, 0o600);
});

test('a name that is no challenge CID is refused', async (t) => {
  const ring = ringOf(await tempDir(t));
  for (const name of [`../${CID}`, CID.toUpperCase(), `Qm${CID.slice(2)}`, '', `${CID}/x`, `${CID.slice(0, -1)}b`]) {
    await assert.rejects(ring.keep(name, newKeys()), { name: 'ResultKeyStoreError' }, name);
    await assert.rejects(ring.find(name), { name: 'ResultKeyStoreError' }, name);
  }
});

test('a directory that cannot be made raises', async (t) => {
  const blocked = path.join(await tempDir(t), 'file-not-dir');
  await writeFile(blocked, 'x');
  await assert.rejects(new FileResultKeyStore(blocked).put(CID, 'ab'), { name: 'ResultKeyStoreError' });
});

test('the store lists, deletes and names its place', async (t) => {
  const dir = await tempDir(t);
  const store = new FileResultKeyStore(dir);
  await store.put(CID, 'ab');
  await store.put(OTHER, 'cd');
  await writeFile(path.join(dir, 'notes.txt'), 'x');
  assert.deepEqual(await store.names(), [CID, OTHER].sort());
  assert.equal(await store.get(CID), 'ab');
  await store.delete(CID);
  assert.deepEqual(await store.names(), [OTHER]);
  assert.equal(await store.get(CID), null);
  const set = process.env.ETHERNITY_CLOUD_KEY_DIR;
  t.after(() => {
    if (set === undefined) delete process.env.ETHERNITY_CLOUD_KEY_DIR;
    else process.env.ETHERNITY_CLOUD_KEY_DIR = set;
  });
  delete process.env.ETHERNITY_CLOUD_KEY_DIR;
  assert.equal(new FileResultKeyStore().location(), '~/.ethernity-cloud/keys');
  process.env.ETHERNITY_CLOUD_KEY_DIR = path.join(dir, 'keys');
  const named = new FileResultKeyStore();
  assert.equal(named.location(), path.join(dir, 'keys'));
  await named.put(CID, 'ef');
  assert.deepEqual(await readdir(path.join(dir, 'keys')), [`${CID}.key`]);
});

test('the store is the configured one, else the file store under Node, and the seal the wallet unless configured', (t) => {
  t.after(() => configureResultKeyStore());
  const store = new MemoryResultKeyStore();
  configureResultKeyStore({ store });
  assert.equal(openResultKeyStore(), store);
  assert.equal(resultKeySeal(), 'wallet');
  configureResultKeyStore({ directory: path.join(tmpdir(), 'unused-result-keys'), seal: 'none' });
  assert.ok(openResultKeyStore() instanceof FileResultKeyStore);
  assert.equal(openResultKeyStore().location(), path.join(tmpdir(), 'unused-result-keys'));
  assert.equal(resultKeySeal(), 'none');
  configureResultKeyStore();
  assert.ok(openResultKeyStore() instanceof FileResultKeyStore);
  assert.equal(resultKeySeal(), 'wallet');
});

// ---- IndexedDB ----

test('the IndexedDB store keeps the record { name, entry } in a transaction of durability strict', async () => {
  const factory = new IDBFactory();
  const store = new IndexedDbResultKeyStore(factory, { persist: async () => true });
  const durabilities = [];
  const db = await store.open();
  const { transaction } = db;
  db.transaction = (...args) => {
    const tx = transaction.apply(db, args);
    if (args[1] === 'readwrite') durabilities.push(tx.durability);
    return tx;
  };
  assert.equal(store.losesKeys(), false);
  await store.put(CID, 'ab');
  await store.put(OTHER, 'cd');
  await store.delete(OTHER);
  assert.deepEqual(durabilities, ['strict', 'strict', 'strict']);
  const raw = await new Promise((resolve, reject) => {
    const req = db.transaction('resultKeys', 'readonly').objectStore('resultKeys').get(CID);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.deepEqual(raw, { name: CID, entry: 'ab' });
  assert.equal(await store.get(CID), 'ab');
  assert.deepEqual(await store.names(), [CID]);
  for (const storage of [{ persist: async () => false }, { persist: async () => { throw new Error('not allowed'); } }, undefined]) {
    const other = new IndexedDbResultKeyStore(new IDBFactory(), storage);
    await other.open();
    assert.equal(other.losesKeys(), true);
  }
});

// ---- the runner ----

// A runner whose wallet is the vectors' first and whose request's record
// reads its PoX and chain at once; the trustedzone's key is key-set.json's.
const sealingRunner = (ks) => {
  const { account } = walletOf(0);
  const runner = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { signer: account, provider: { getNetwork: async () => ({ chainId: 8995n }) } });
  runner.events = [];
  runner.dispatchECEvent = (message, level) => runner.events.push([message, level]);
  runner.pox.getSigner = () => account;
  const trustedzone = ks.vectors.images.trustedzone;
  const record = {
    poxContract: {
      getContract: () => ({ getAddress: async () => '0x692De5b4AB4f782a97CCBf795903824710D4DB71' }),
      getProvider: () => ({ getNetwork: async () => ({ chainId: 8995n }) }),
      getSigner: () => account
    },
    clientChallenge: generateClientChallenge(),
    secureLock: { imageHash: 'the-image-cid', compose: 'the-compose-cid' },
    trustedZone: { name: 'etny-nodenithy-testnet-pox20', keySet: { publicKey: hexToBytes(trustedzone.publicKey), keyVersion: 1 } },
    storage: { uploadToIPFS: async () => record.challenge.cid }
  };
  return { runner, record };
};

test('a request whose store can lose its keys is told so before its keys are kept, and one whose store keeps them is not', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  t.after(() => configureResultKeyStore());
  const memory = new MemoryResultKeyStore();
  configureResultKeyStore({ store: memory });
  const { runner, record } = sealingRunner(ks);
  const kept = memory.put.bind(memory);
  memory.put = async (name, text) => {
    runner.events.push(['kept', name]);
    return kept(name, text);
  };
  await runner.getV3ImageMetadata(record);
  assert.deepEqual(runner.events.slice(0, 2), [[mayLose("the runner's memory"), ECLog.WARNING], ['kept', record.challenge.cid]]);
  assert.equal(entrySealed(await memory.get(record.challenge.cid)), true);
  const dir = await tempDir(t);
  configureResultKeyStore({ directory: dir });
  const onDisk = sealingRunner(ks);
  await onDisk.runner.getV3ImageMetadata(onDisk.record);
  assert.equal(onDisk.runner.events.some(([, level]) => level === ECLog.WARNING), false);
  assert.deepEqual(await readdir(dir), [`${onDisk.record.challenge.cid}.key`]);
  sameKeys(await onDisk.runner.keysOf({ challenge: onDisk.record.challenge }), { clientChallenge: onDisk.record.clientChallenge, seed: onDisk.record.seed });
  const exported = await onDisk.runner.exportResultKey(onDisk.record.challenge.cid);
  assert.equal(entrySealed(exported), false);
});
