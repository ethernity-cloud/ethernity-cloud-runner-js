// The customer's keys of a suite-2 request, and the store that keeps them.
// For every request the runner draws a client challenge and a result key of
// its own (utils.generateClientChallenge, resultSeal.newResultKey): the
// challenge, 32 random bytes as 64 lower-case hex digits, and the result
// key's 32-byte MLKEM768-X25519 seed. Nothing of either is derived from the
// account. The public half of the result key rides in the sealed challenge;
// the trustedzone seals the order's result to it, and the client challenge
// gives the task wallet the result's signer is checked against and the
// order's proof key. Both are named by the request's challenge CID, field 4
// of the request's image string: one request one entry.
//
// A store keeps the entries' texts by name (the challenge CID in its
// canonical raw spelling) and never sees a key: put(name, text), get(name),
// delete(name), names(), location(). Three stores, chosen by
// openResultKeyStore() from the platform unless configureResultKeyStore
// names one:
//   FileResultKeyStore       Node: one file an entry, <challenge CID>.key,
//                            under ~/.ethernity-cloud/keys, the directory
//                            ETHERNITY_CLOUD_KEY_DIR names, or the one
//                            configureResultKeyStore names; written to
//                            <file>.tmp, flushed, renamed and flushed again
//                            before put returns;
//   IndexedDbResultKeyStore  a browser: database ethernity-cloud-runner-keys
//                            of the dApp's origin, a record { name, entry }
//                            written in a transaction of durability strict;
//   MemoryResultKeyStore     anywhere else: the process's memory.
// The seal is the configuration's: 'wallet' (the default), an entry sealed
// under a key from the wallet's signature of a fixed text (entrySeal.js), or
// 'none', an entry not sealed. A KeyRing keeps and finds a wallet's keys in
// the store. An entry that is lost cannot be made again: the results sealed
// to its key do not open for anyone.
import { cidPointer } from './ipfs.js';
import {
  EntryRefused, entryAccount, entrySealed, openEntry, plainEntry, sealText, sealedEntry, signatureSecret
} from './entrySeal.js';
import { equalBytes } from './suite2Crypto.js';

export const SEALS = ['wallet', 'none'];
const ENTRY_SUFFIX = '.key';
const RAW_CID = /^bafkrei[a-z2-7]{51}[aeimquy4]$/;

export const signsDifferently = (account) => `The wallet ${account} signs the text of the result keys differently each time it is asked, so its entries could not be opened again: no request is sent. configureResultKeyStore({ seal: 'none' }) keeps the keys of requests not sealed.`;
export const otherSignature = (count, account, location) => `${count} entries of the wallet ${account} in ${location} do not open with its signature: the wallet signs the text differently than it did when they were written. They are left as they are.`;
// Told before a request where the store can lose its keys.
export const mayLose = (location) => `The keys of this request are kept in ${location}, which can lose them, and a result whose keys are lost opens for no one: exportResultKey(<challenge CID>) gives a copy to keep.`;

// The store could not keep or give back a request's keys.
export class ResultKeyStoreError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ResultKeyStoreError';
  }
}

// `name` where it is a challenge CID in its canonical raw spelling, else an
// Error.
export const challengeCid = (name) => {
  const pointer = RAW_CID.test(String(name)) ? cidPointer(name) : null;
  if (!pointer || pointer.kind !== 2) throw new ResultKeyStoreError(`not a challenge CID: ${JSON.stringify(name)}`);
  return name;
};

// The digest the challenge CID `cid` names.
const digestOf = (cid) => cidPointer(challengeCid(cid)).digest;

export class MemoryResultKeyStore {
  constructor() {
    this.texts = new Map();
  }

  location() { return "the runner's memory"; }

  // The memory ends with the process.
  // eslint-disable-next-line class-methods-use-this
  losesKeys() { return true; }

  async put(name, text) { this.texts.set(challengeCid(name), String(text)); }

  async get(name) { return this.texts.get(challengeCid(name)) ?? null; }

  async delete(name) { this.texts.delete(challengeCid(name)); }

  async names() { return [...this.texts.keys()].sort(); }
}

export class FileResultKeyStore {
  constructor(directory = null) {
    this.directory = directory;
    this.modules = null;
  }

  // The directory: the one given, else ETHERNITY_CLOUD_KEY_DIR, else
  // ~/.ethernity-cloud/keys, its full path once the store is opened.
  location() {
    return this.directory || (typeof process !== 'undefined' && process.env.ETHERNITY_CLOUD_KEY_DIR) || '~/.ethernity-cloud/keys';
  }

  // eslint-disable-next-line class-methods-use-this
  losesKeys() { return false; }

  async open() {
    if (this.modules) return this.modules;
    const fs = await import(/* webpackIgnore: true */ /* @vite-ignore */ 'node:fs/promises');
    const path = await import(/* webpackIgnore: true */ /* @vite-ignore */ 'node:path');
    const os = await import(/* webpackIgnore: true */ /* @vite-ignore */ 'node:os');
    if (!this.directory) this.directory = process.env.ETHERNITY_CLOUD_KEY_DIR || path.join(os.homedir(), '.ethernity-cloud', 'keys');
    try {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    } catch (e) {
      throw new ResultKeyStoreError(`the key directory ${this.directory} cannot be made: ${e.message}`);
    }
    this.modules = { fs, path };
    return this.modules;
  }

  file(name) { return this.modules.path.join(this.directory, `${challengeCid(name)}${ENTRY_SUFFIX}`); }

  // Keeps `text` under `name` on the disk before it returns: written to
  // <file>.tmp (mode 0600), flushed, renamed into place, and then, where the
  // platform lets Node open a directory, the directory flushed; on Windows,
  // which does not, the file opened under its new name for writing (a flush
  // there needs write access) and flushed again.
  async put(name, text) {
    const { fs } = await this.open();
    const file = this.file(name);
    try {
      const handle = await fs.open(`${file}.tmp`, 'w', 0o600);
      try {
        await handle.writeFile(String(text), 'ascii');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(`${file}.tmp`, file);
      const again = process.platform === 'win32' ? await fs.open(file, 'r+') : await fs.open(this.directory, 'r');
      try {
        await again.sync();
      } finally {
        await again.close();
      }
    } catch (e) {
      throw new ResultKeyStoreError(`${this.directory} cannot keep the keys of the request of ${name}: ${e.message}`);
    }
  }

  async get(name) {
    const { fs } = await this.open();
    try {
      return await fs.readFile(this.file(name), 'ascii');
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw new ResultKeyStoreError(`the keys of the request of ${name} cannot be read: ${e.message}`);
    }
  }

  async delete(name) {
    const { fs } = await this.open();
    try {
      await fs.unlink(this.file(name));
    } catch (e) {
      if (e.code !== 'ENOENT') throw new ResultKeyStoreError(`the keys of the request of ${name} could not be removed: ${e.message}`);
    }
  }

  async names() {
    const { fs } = await this.open();
    return (await fs.readdir(this.directory))
      .filter((file) => file.endsWith(ENTRY_SUFFIX) && RAW_CID.test(file.slice(0, -ENTRY_SUFFIX.length)))
      .map((file) => file.slice(0, -ENTRY_SUFFIX.length))
      .filter((cid) => cidPointer(cid) !== null)
      .sort();
  }
}

const DB_NAME = 'ethernity-cloud-runner-keys';
const KEYS = 'resultKeys';

const awaitRequest = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const awaitTransaction = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('the transaction was aborted'));
});

export class IndexedDbResultKeyStore {
  constructor(factory = globalThis.indexedDB, storage = globalThis.navigator && globalThis.navigator.storage) {
    this.factory = factory;
    this.storage = storage;
    this.db = null;
    // Whether the browser keeps the database under storage pressure: null
    // until asked, false where it refused or cannot be asked.
    this.persisted = null;
  }

  location() { return `the browser's IndexedDB (database ${DB_NAME})`; }

  losesKeys() { return this.persisted !== true; }

  async open() {
    if (this.db) return this.db;
    const req = this.factory.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(KEYS)) req.result.createObjectStore(KEYS, { keyPath: 'name' });
    };
    this.db = await awaitRequest(req);
    if (this.persisted === null) {
      try {
        this.persisted = this.storage && this.storage.persist ? Boolean(await this.storage.persist()) : false;
      } catch (e) {
        this.persisted = false;
      }
    }
    return this.db;
  }

  async put(name, text) {
    const db = await this.open();
    const tx = db.transaction(KEYS, 'readwrite', { durability: 'strict' });
    tx.objectStore(KEYS).put({ name: challengeCid(name), entry: String(text) });
    try {
      await awaitTransaction(tx);
    } catch (e) {
      throw new ResultKeyStoreError(`${this.location()} cannot keep the keys of the request of ${name}: ${e && e.message}`);
    }
  }

  async get(name) {
    const db = await this.open();
    const record = await awaitRequest(db.transaction(KEYS, 'readonly').objectStore(KEYS).get(challengeCid(name)));
    return record ? record.entry : null;
  }

  async delete(name) {
    const db = await this.open();
    const tx = db.transaction(KEYS, 'readwrite', { durability: 'strict' });
    tx.objectStore(KEYS).delete(challengeCid(name));
    await awaitTransaction(tx);
  }

  async names() {
    const db = await this.open();
    return (await awaitRequest(db.transaction(KEYS, 'readonly').objectStore(KEYS).getAllKeys())).sort();
  }
}

let configured = null;

// The store openResultKeyStore gives and the seal its entries take:
// `store`, an object of the five functions, else a FileResultKeyStore of
// `directory` where it is given; `seal` 'wallet' (the default) or 'none'.
// Without arguments the store is chosen from the platform again.
export const configureResultKeyStore = ({ directory = null, store = null, seal = 'wallet' } = {}) => {
  if (!SEALS.includes(seal)) throw new TypeError(`seal is one of 'wallet', 'none', not ${JSON.stringify(seal)}`);
  configured = { store: store || (directory ? new FileResultKeyStore(directory) : null), seal };
};

let chosen = null;

// The store of the process: the configured one, else IndexedDB in a
// browser, files in Node, memory elsewhere.
export const openResultKeyStore = () => {
  if (configured && configured.store) return configured.store;
  if (!chosen) {
    if (globalThis.indexedDB && typeof window !== 'undefined') chosen = new IndexedDbResultKeyStore();
    else if (typeof process !== 'undefined' && process.versions && process.versions.node) chosen = new FileResultKeyStore();
    else chosen = new MemoryResultKeyStore();
  }
  return chosen;
};

// The seal the configuration gives the entries: 'wallet' or 'none'.
export const resultKeySeal = () => (configured ? configured.seal : 'wallet');

// The keys of the requests of the wallet `account` in `store`, sealed by
// the wallet's signature of entrySeal.sealText where `seal` is 'wallet'.
// `sign(text)` is the wallet's EIP-191 signature of a text; `holdsKey`
// whether the program holds the wallet's key (a signer with a signingKey).
export class KeyRing {
  constructor({ store, seal, account, sign, holdsKey, told = () => {} }) {
    this.store = store;
    this.seal = seal;
    this.account = String(account).toLowerCase();
    this.sign = sign;
    this.holdsKey = holdsKey;
    this.told = told;
    this.cached = null;
    this.refused = null;
  }

  async signed(text) {
    try {
      return await this.sign(text);
    } catch (error) {
      throw new ResultKeyStoreError(`The wallet ${this.account} did not sign the text of the result keys (${error.message}): no request is sent.`);
    }
  }

  // [sealed entries of the account, those that open with `secret`].
  async counts(secret) {
    let sealed = 0;
    let opened = 0;
    for (const name of await this.store.names()) {
      const text = (await this.store.get(name)) || '';
      if (entryAccount(text) !== this.account || !entrySealed(text)) continue;
      sealed += 1;
      try {
        await openEntry(text, this.account, digestOf(name), secret);
        opened += 1;
      } catch (error) {
        if (!(error instanceof EntryRefused)) throw error;
      }
    }
    return [sealed, opened];
  }

  // The secret of the wallet's entries: r || s of its signature of the fixed
  // text, asked before the first entry is written or read and held in
  // memory. A signer that holds its key is asked twice; another signer is
  // asked twice where no entry of the account opens with its first
  // signature. Two signatures that differ, or a signature of another length,
  // v or account, refuse: that answer is the ring's from then on, and the
  // wallet is not asked again. A wallet that does not sign is asked again
  // the next time. Where entries of the account stand and none opens with
  // the secret, otherSignature is told.
  async secret() {
    if (this.cached) return this.cached;
    if (this.refused) throw new ResultKeyStoreError(this.refused);
    const text = sealText(this.account);
    const first = await this.signed(text);
    let secret;
    try {
      secret = signatureSecret(first, this.account);
    } catch (refused) {
      this.refused = `${refused.message} No request is sent.`;
      throw new ResultKeyStoreError(this.refused);
    }
    const [sealed, opened] = await this.counts(secret);
    if (this.holdsKey || opened === 0) {
      const second = await this.signed(text);
      if (String(second).toLowerCase() !== String(first).toLowerCase()) {
        this.refused = signsDifferently(this.account);
        throw new ResultKeyStoreError(this.refused);
      }
    }
    this.cached = secret;
    if (sealed > 0 && opened === 0) this.told(otherSignature(sealed, this.account, this.store.location()));
    return secret;
  }

  // Keeps `keys` ({ clientChallenge, seed }) under `cid`, sealed where the
  // seal is 'wallet', read back, opened and compared before it returns;
  // ResultKeyStoreError where they do not come back.
  async keep(cid, keys) {
    challengeCid(cid);
    const text = this.seal === 'wallet'
      ? await sealedEntry(this.account, keys.clientChallenge, keys.seed, digestOf(cid), await this.secret())
      : plainEntry(this.account, keys.clientChallenge, keys.seed);
    await this.store.put(cid, text);
    const found = await this.find(cid);
    if (!found || found.clientChallenge !== keys.clientChallenge || !equalBytes(found.seed, keys.seed)) {
      throw new ResultKeyStoreError(`The keys of the request of ${cid} do not come back from ${this.store.location()}: no request is sent.`);
    }
  }

  // The keys kept under `cid` ({ clientChallenge, seed }), or null where
  // none is kept. ResultKeyStoreError for an entry that does not open, with
  // the reason: another account's, or one the wallet's signature does not
  // open.
  async find(cid) {
    const text = await this.store.get(challengeCid(cid));
    if (text === null) return null;
    try {
      const opened = await openEntry(text, this.account, digestOf(cid), entrySealed(text) ? await this.secret() : null);
      return { clientChallenge: opened.clientChallenge, seed: opened.seed };
    } catch (refused) {
      if (refused instanceof EntryRefused) throw new ResultKeyStoreError(refused.message);
      throw refused;
    }
  }

  // The keys kept under `cid` (find); ResultKeyStoreError where none is
  // kept.
  async kept(cid) {
    const keys = await this.find(cid);
    if (!keys) throw new ResultKeyStoreError(`${this.store.location()} holds no keys of the request of ${cid}.`);
    return keys;
  }

  // The not-sealed text of the entry kept under `cid`, for a copy the
  // customer keeps where it chooses; any store of either runner reads it as
  // it reads an entry.
  async export(cid) {
    const keys = await this.kept(cid);
    return plainEntry(this.account, keys.clientChallenge, keys.seed);
  }
}
