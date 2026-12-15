// The customer's result keys (PQC-MIGRATION-PLAN.md FQ5; pox-smart-contract-
// litvm spec/challenge-blob.json, spec/result-seal.json). Each request's
// challenge blob names one MLKEM768-X25519 result key, which the runner makes
// from 32 random bytes, nothing of it from the account; the trustedzone seals
// the order's result to it, and only its holder opens the result. A key is
// kept under its name, the chain id, the PoX and the SHA-256 of the request's
// challenge line (resultKeyName), which an order leads back to through field
// 4 of its image string; a reservation's template names one challenge, so
// one key serves every order placed from the template versions that carry it.
//
// An entry holds what reading the request's result takes: the result key's
// 32-byte seed, which opens result.txt, and the request's challenge (the
// challenge field of its blob, 64 lower-case hex digits), from which the task
// wallet and the proof key of the order's tags are derived.
//
// The store is one interface, { location(), put(name, entry), get(name),
// delete(name), names() }, an entry { seed, challenge }. Three stores, chosen
// by openResultKeyStore() from the environment unless configureResultKeyStore
// names one:
//   IndexedDbResultKeyStore  a browser: database ethernity-cloud-runner-keys
//                            of the dApp's origin, persistence asked of the
//                            browser once;
//   FileResultKeyStore       Node: one file a key, <name>.key holding the
//                            entry's JSON with both in lower-case hex, under
//                            ~/.ethernity-cloud/keys (the directory 0700,
//                            each file 0600);
//   MemoryResultKeyStore     anywhere else: the process's memory.
// A store that cannot keep a key throws ResultKeyStoreError before the key is
// used in a request.
import { bytesToHex, hexToBytes } from './suite2Crypto.js';

export class ResultKeyStoreError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ResultKeyStoreError';
  }
}

const SEED_BYTES = 32;

// The name of the result key of a request: chain id, PoX (lower case) and
// the challenge line's SHA-256 (lower-case hex), joined by '-'.
export const resultKeyName = ({ chainId, pox, challengeDigest }) =>
  `${BigInt(chainId)}-${pox.toLowerCase()}-${bytesToHex(challengeDigest)}`;

const NAME = /^[0-9]+-0x[0-9a-f]{40}-[0-9a-f]{64}$/;
const CHALLENGE = /^[0-9a-f]{64}$/;

const checkName = (name) => {
  if (!NAME.test(name)) throw new ResultKeyStoreError(`${name} is not the name of a result key`);
};

const checkEntry = (name, entry) => {
  checkName(name);
  const { seed, challenge } = entry || {};
  if (!(seed instanceof Uint8Array) || seed.length !== SEED_BYTES) throw new ResultKeyStoreError(`the result key ${name} is not ${SEED_BYTES} bytes`);
  if (!CHALLENGE.test(String(challenge))) throw new ResultKeyStoreError(`the challenge of ${name} is not 64 lower-case hex digits`);
};

// An entry as text, { seed, challenge } in lower-case hex, and back.
const entryText = ({ seed, challenge }) => JSON.stringify({ seed: bytesToHex(seed), challenge });
const entryOf = (name, text) => {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    parsed = null;
  }
  if (!parsed || !/^[0-9a-f]{64}$/.test(parsed.seed) || !CHALLENGE.test(parsed.challenge)) {
    throw new ResultKeyStoreError(`the entry of the result key ${name} is not a seed and a challenge of 32 bytes each in lower-case hex`);
  }
  return { seed: hexToBytes(parsed.seed), challenge: parsed.challenge };
};

// ------------------------------------------------------------------ memory
export class MemoryResultKeyStore {
  constructor() {
    this.keys = new Map();
  }

  location() { return "the runner's memory"; }

  async put(name, entry) {
    checkEntry(name, entry);
    this.keys.set(name, entryText(entry));
  }

  async get(name) {
    checkName(name);
    const text = this.keys.get(name);
    return text ? entryOf(name, text) : null;
  }

  async delete(name) {
    checkName(name);
    this.keys.delete(name);
  }

  async names() { return Array.from(this.keys.keys()).sort(); }
}

// -------------------------------------------------------------------- node
export class FileResultKeyStore {
  constructor(directory = null) {
    this.directory = directory;
    this.modules = null;
  }

  location() { return this.directory || '~/.ethernity-cloud/keys'; }

  async _open() {
    if (this.modules) return this.modules;
    // Loaded here, not at the module's top: the runner is bundled for
    // browsers too, where these modules do not exist and this store is never
    // chosen; the comments keep bundlers from resolving the names.
    const fs = await import(/* webpackIgnore: true */ /* @vite-ignore */ 'node:fs/promises');
    const path = await import(/* webpackIgnore: true */ /* @vite-ignore */ 'node:path');
    const os = await import(/* webpackIgnore: true */ /* @vite-ignore */ 'node:os');
    if (!this.directory) this.directory = path.join(os.homedir(), '.ethernity-cloud', 'keys');
    try {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    } catch (e) {
      throw new ResultKeyStoreError(`the result key directory ${this.directory} cannot be made: ${e.message}`);
    }
    this.modules = { fs, path };
    return this.modules;
  }

  _file(name) { return this.modules.path.join(this.directory, `${name}.key`); }

  async put(name, entry) {
    checkEntry(name, entry);
    const { fs } = await this._open();
    const file = this._file(name);
    try {
      await fs.writeFile(`${file}.tmp`, entryText(entry), { mode: 0o600 });
      await fs.rename(`${file}.tmp`, file);
    } catch (e) {
      throw new ResultKeyStoreError(`${this.directory} cannot keep the result key ${name}: ${e.message}`);
    }
  }

  async get(name) {
    checkName(name);
    const { fs } = await this._open();
    let text;
    try {
      text = await fs.readFile(this._file(name), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw new ResultKeyStoreError(`the result key ${name} cannot be read: ${e.message}`);
    }
    return entryOf(name, text);
  }

  async delete(name) {
    checkName(name);
    const { fs } = await this._open();
    try {
      await fs.unlink(this._file(name));
    } catch (e) {
      if (e.code !== 'ENOENT') throw new ResultKeyStoreError(`the result key ${name} could not be removed: ${e.message}`);
    }
  }

  async names() {
    const { fs } = await this._open();
    return (await fs.readdir(this.directory))
      .filter((file) => file.endsWith('.key') && NAME.test(file.slice(0, -4)))
      .map((file) => file.slice(0, -4))
      .sort();
  }
}

// ----------------------------------------------------------------- browser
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
  constructor(factory = globalThis.indexedDB) {
    this.factory = factory;
    this.db = null;
    this.persistenceAsked = false;
  }

  location() { return `the browser's IndexedDB (database ${DB_NAME})`; }

  async _open() {
    if (this.db) return this.db;
    const req = this.factory.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(KEYS)) req.result.createObjectStore(KEYS, { keyPath: 'name' });
    };
    this.db = await awaitRequest(req);
    if (!this.persistenceAsked && globalThis.navigator && globalThis.navigator.storage && globalThis.navigator.storage.persist) {
      this.persistenceAsked = true;
      globalThis.navigator.storage.persist().catch(() => {});
    }
    return this.db;
  }

  async put(name, entry) {
    checkEntry(name, entry);
    const db = await this._open();
    const tx = db.transaction(KEYS, 'readwrite');
    tx.objectStore(KEYS).put({ name, entry: entryText(entry) });
    try {
      await awaitTransaction(tx);
    } catch (e) {
      throw new ResultKeyStoreError(`IndexedDB could not keep the result key ${name}: ${e && e.message ? e.message : e}`);
    }
  }

  async get(name) {
    checkName(name);
    const db = await this._open();
    const record = await awaitRequest(db.transaction(KEYS).objectStore(KEYS).get(name));
    return record ? entryOf(name, record.entry) : null;
  }

  async delete(name) {
    checkName(name);
    const db = await this._open();
    const tx = db.transaction(KEYS, 'readwrite');
    tx.objectStore(KEYS).delete(name);
    await awaitTransaction(tx);
  }

  async names() {
    const db = await this._open();
    return (await awaitRequest(db.transaction(KEYS).objectStore(KEYS).getAllKeys())).map(String).sort();
  }
}

// --------------------------------------------------------------- selection
let configured = { directory: null, store: null };
let instance = null;

/** The store the runner keeps result keys in: the one configureResultKeyStore
    named, else by environment (see the module comment); the same instance for
    the process. */
export const openResultKeyStore = () => {
  if (instance) return instance;
  if (configured.store) {
    instance = configured.store;
  } else if (typeof globalThis.indexedDB !== 'undefined') {
    instance = new IndexedDbResultKeyStore();
  } else if (globalThis.process && globalThis.process.versions && globalThis.process.versions.node) {
    instance = new FileResultKeyStore(configured.directory);
  } else {
    instance = new MemoryResultKeyStore();
  }
  return instance;
};

/** The store of result keys: `store`, any object of the interface, or in
    Node the directory of the file store (default ~/.ethernity-cloud/keys).
    Takes effect for the stores opened after it. */
export const configureResultKeyStore = ({ directory = null, store = null } = {}) => {
  configured = { directory, store };
  instance = null;
};
