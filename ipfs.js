import { ethers } from 'ethers';
import { delay } from './utils.js';
import { openHeldCache } from './heldCache.js';
import { Clock } from './chainReads.js';

export const PUBLIC_INTAKE = 'https://ipfs.ethernity.cloud';

// What the public intake takes per blob (mvp-pox-node ipfs_intake.py,
// max_bytes); the limit of an intake of the application's own is given to
// initializeIntake. A blob above it is not sent to the intake: it is held in
// the runner's held cache (heldCache.js: IndexedDB in a browser, files under
// ~/.ethernity-cloud/held in Node), uploadToIPFS and uploadArtefact throw
// StorageLimitError before any transaction names it, uploadHeld() uploads the
// held blobs once an IPFS endpoint of the application's own is set
// (runner.initializeStorage calls it), and releaseHeld() forgets a blob once a
// transaction on chain names it.
export const INTAKE_MAX_BYTES = 100 * 1024 * 1024;

export class StorageLimitError extends Error {
  constructor(cid, size, limit, location) {
    super(
      `the intake takes a blob of up to ${limit} bytes and this one is ${size} bytes; it is held in ${location} ` +
        `as ${cid} and is uploaded when an IPFS endpoint of the application's own is set (initializeStorage(url, token)); ` +
        'then run or send again'
    );
    this.name = 'StorageLimitError';
    this.cid = cid;
    this.size = size;
    this.limit = limit;
  }
}

// Every blob the runner adds (challenge, code, input, session rows) is stored
// as Kubo's `add --cid-version=1 --raw-leaves` stores it with its default
// chunker: in raw sha256 blocks of BLOCK_SIZE bytes (the last one shorter), a
// single block as it is, several under a balanced UnixFS tree of at most
// LINKS_PER_NODE blocks per node. unixfsCid() computes the resulting CID from
// the bytes alone, without an IPFS node, and an IPFS node adding the same
// bytes with its default settings names them the same; the chunker is passed
// all the same, for a node whose default was changed. The node adds with the
// same parameters (mvp-pox-node utils.py add_bytes_raw).
export const BLOCK_SIZE = 262144;
const LINKS_PER_NODE = 174;
const RAW_BLOCK_PARAMS = `cid-version=1&raw-leaves=true&chunker=size-${BLOCK_SIZE}`;

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

const base32Lower = (bytes) => {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
};

const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const varint = (n) => {
  const out = [];
  for (;;) {
    const byte = n % 128;
    n = Math.floor(n / 128);
    if (n === 0) {
      out.push(byte);
      return Uint8Array.from(out);
    }
    out.push(byte | 0x80);
  }
};

// A protobuf field: varint (wire 0) or length-delimited (wire 2).
const field = (number, wire, payload) => {
  const tag = varint(number * 8 + wire);
  return wire === 2 ? concat([tag, varint(payload.length), payload]) : concat([tag, payload]);
};

// CIDv1, codec raw (0x55), sha2-256 (0x12, 32 bytes).
const rawCidBytes = (bytes) => concat([Uint8Array.from([0x01, 0x55, 0x12, 0x20]), ethers.getBytes(ethers.sha256(bytes))]);

// A dag-pb UnixFS File node over `children`, each [cid, tsize, filesize];
// returns [cid, tsize, filesize]. Links come before Data in dag-pb; a link
// carries the child's CID, an empty Name and its Tsize, the size of the
// child's subtree; Data is UnixFS Type=File(2), filesize, blocksizes.
const fileNode = (children) => {
  const links = concat(children.map(([cid, tsize]) =>
    field(2, 2, concat([field(1, 2, cid), field(2, 2, new Uint8Array(0)), field(3, 0, varint(tsize))]))));
  const filesize = children.reduce((n, [, , size]) => n + size, 0);
  const data = concat([field(1, 0, varint(2)), field(3, 0, varint(filesize)),
    ...children.map(([, , size]) => field(4, 0, varint(size)))]);
  const block = concat([links, field(1, 2, data)]);
  const cid = concat([Uint8Array.from([0x01, 0x70, 0x12, 0x20]), ethers.getBytes(ethers.sha256(block))]);
  return [cid, block.length + children.reduce((n, [, tsize]) => n + tsize, 0), filesize];
};

// The CID Kubo gives `bytes` for `add` with RAW_BLOCK_PARAMS: the raw block's
// CID up to one block, else the root of the balanced UnixFS tree over the
// blocks, LINKS_PER_NODE to a node, every node full but the last.
export const unixfsCid = (bytes, blockSize = BLOCK_SIZE) => {
  if (bytes.length <= blockSize) return `b${base32Lower(rawCidBytes(bytes))}`;
  let nodes = [];
  for (let i = 0; i < bytes.length; i += blockSize) {
    const chunk = bytes.subarray(i, i + blockSize);
    nodes.push([rawCidBytes(chunk), chunk.length, chunk.length]);
  }
  while (nodes.length > 1) {
    const next = [];
    for (let i = 0; i < nodes.length; i += LINKS_PER_NODE) next.push(fileNode(nodes.slice(i, i + LINKS_PER_NODE)));
    nodes = next;
  }
  return `b${base32Lower(nodes[0][0])}`;
};

// The CID of `bytes` as one raw block: its CID through RAW_BLOCK_PARAMS up to
// BLOCK_SIZE bytes.
export const cidv1Raw = (bytes) => `b${base32Lower(rawCidBytes(bytes))}`;

// The pointer of a CIDv1 in lower-case base32 whose multihash is sha2-256
// (spec/session-rows.json pointerKinds): { kind, digest }, kind 2 for codec
// raw (0x55) and 3 for codec dag-pb (0x70), digest the multihash's 32 bytes;
// null for any other text.
export const cidPointer = (cid) => {
  const m = /^b([a-z2-7]{58})$/.exec(String(cid));
  if (!m) return null;
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const c of m[1]) {
    value = (value << 5) | BASE32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bytes.length !== 36 || bytes[0] !== 0x01 || bytes[2] !== 0x12 || bytes[3] !== 0x20) return null;
  if (`b${base32Lower(bytes)}` !== cid) return null;
  const kind = { 0x55: 2, 0x70: 3 }[bytes[1]];
  return kind ? { kind, digest: Uint8Array.from(bytes.slice(4)) } : null;
};

// The CIDv1 of a pointer of kind 2 (codec raw) or 3 (codec dag-pb) and its
// 32-byte sha2-256 digest, in lower-case base32; null for another kind.
export const pointerCid = (kind, digest) => {
  const codec = { 2: 0x55, 3: 0x70 }[kind];
  return codec ? `b${base32Lower(concat([Uint8Array.of(0x01, codec, 0x12, 0x20), digest]))}` : null;
};

const toBytes = (data) => (data instanceof Uint8Array ? data : ethers.toUtf8Bytes(String(data)));

export const sha256Hex = (bytes) => ethers.sha256(bytes).slice(2);

// The intake answers 403 with this text while its own RPC replica has not yet
// seen the row that names the cid; the row is on chain (its receipt came
// back before the delivery), so the answer changes within seconds.
export const INTAKE_NOT_NAMED = 'does not name this cid';
export const INTAKE_NOT_NAMED_ATTEMPTS = 12;

// A blob the DO request does not name yet is lodged with the intake under the
// request owner's EIP-191 signature of ownerSignatureMessage(network, doRequest)
// (header OWNER_SIGNATURE_HEADER; one signature serves every blob of the
// request), so the bytes are at the bootnode before the row that names them is
// committed: a runner that stops between the two leaves no row without bytes,
// and the node reads the bytes the moment it reads the row (mvp-pox-node
// ipfs_intake.py).
export const OWNER_SIGNATURE_HEADER = 'X-Etny-Owner-Signature';
export const ownerSignatureMessage = (network, doRequest) => `etny-intake|${network}|${doRequest}`;
// The text of the 403 an intake without the signed path answers a lodged blob
// with: its row path still delivers the blob, after the row.
export const INTAKE_UNSIGNED_PATH = INTAKE_NOT_NAMED;

// A read request is abandoned, and the next endpoint asked, once this long
// passes without an answer or without a chunk of its body.
export const READ_TIMEOUT_MS = 60000;
// The gateways an object is read from after an API of the caller's own: the
// network's, ETHERNITY_GATEWAY where its entry names none, then
// PUBLIC_GATEWAY; each is reached without credentials.
export const ETHERNITY_GATEWAY = 'https://ipfs.ethernity.cloud/ipfs';
export const PUBLIC_GATEWAY = 'https://ipfs.io/ipfs';

// The bytes `fetch(url, init)` answers with 200: all of them, or, with
// `first`, its first chunk that holds a byte; null for an answer of another
// status, a body longer than `maxBytes` where that is given, no byte with
// `first`, and a request that fails or that READ_TIMEOUT_MS passes in
// without an answer or a chunk of its body.
const readBytes = async (url, init, maxBytes = null, first = false) => {
  const controller = new AbortController();
  let timer = null;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  };
  touch();
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (response.status !== 200 || !response.body) {
      if (response.body) await response.body.cancel();
      return response.status === 200 && !first ? new Uint8Array(0) : null;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      touch();
      // eslint-disable-next-line no-await-in-loop
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (first && value.length > 0) {
        await reader.cancel();
        return value;
      }
      if (maxBytes !== null && total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return first ? null : concat(chunks);
  } catch (error) {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

// How long an add to an IPFS API goes on while the storage takes no byte of
// it: the connection, each chunk of the body and the answer are bounded by
// it, and the tries again of an answer of RETRIED_STATUSES or of 5xx end
// once the waits between them reach it.
export const NO_PROGRESS_SECONDS = 600;
export const RETRIED_STATUSES = [408, 409, 429];
export const UPLOAD_RETRY_SECONDS = 5;

// An IPFS API that refused an add, took no byte of it for
// NO_PROGRESS_SECONDS, or named its bytes otherwise than the pointer rule
// does: nothing names the file, and nothing of the request was sent.
export class StorageRefused extends Error {
  constructor(reason) {
    super(`The storage did not take a file: ${reason}. Nothing was sent.`);
    this.name = 'StorageRefused';
    this.reason = reason;
  }
}

// The end of a try in which the storage took no byte for NO_PROGRESS_SECONDS.
class NoProgress extends Error {}

// The chunks of an add's content, of BLOCK_SIZE bytes at most: `source` a
// Uint8Array, or a function that gives an async iterable of its chunks.
async function* contentChunks(source) {
  const pieces = source instanceof Uint8Array ? [source] : source();
  for await (const piece of pieces) {
    for (let i = 0; i < piece.length; i += BLOCK_SIZE) yield piece.subarray(i, i + BLOCK_SIZE);
  }
}

// The multipart/form-data body of an add of `source`, as chunks.
async function* multipart(source, boundary) {
  yield ethers.toUtf8Bytes(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="file"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  yield* contentChunks(source);
  yield ethers.toUtf8Bytes(`\r\n--${boundary}--\r\n`);
}

// A timer that `fail()` runs once NO_PROGRESS_SECONDS pass without a
// `touch()`; `stop()` ends it.
const progressWatch = (fail) => {
  let timer = null;
  const watch = {
    silent: false,
    touch() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        watch.silent = true;
        fail();
      }, NO_PROGRESS_SECONDS * 1000);
    },
    stop() {
      clearTimeout(timer);
    }
  };
  watch.touch();
  return watch;
};

// One POST of an add through fetch: { status, text } of the answer. The body
// is a stream the request takes chunk by chunk; each chunk it takes, and the
// answer's arrival, restart the bound. NoProgress where the bound ran out.
const postByFetch = async (url, headers, source, boundary) => {
  const controller = new AbortController();
  const watch = progressWatch(() => controller.abort());
  const parts = multipart(source, boundary);
  const body = new ReadableStream({
    async pull(stream) {
      watch.touch();
      const { value, done } = await parts.next();
      if (done) stream.close();
      else stream.enqueue(value);
    }
  });
  try {
    const response = await fetch(url, { method: 'POST', headers, body, duplex: 'half', signal: controller.signal });
    watch.touch();
    return { status: response.status, text: await response.text() };
  } catch (error) {
    if (watch.silent) throw new NoProgress(error.message);
    throw error;
  } finally {
    watch.stop();
  }
};

// One POST of an add through XMLHttpRequest, where the platform has it (a
// browser, whose fetch streams no body over HTTP/1.1): each progress event of
// the upload and of the answer restarts the bound.
const postByXhr = async (url, headers, source, boundary) => {
  const chunks = [];
  for await (const chunk of multipart(source, boundary)) chunks.push(chunk);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const watch = progressWatch(() => {
      xhr.abort();
      reject(new NoProgress('no progress event'));
    });
    xhr.open('POST', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = () => watch.touch();
    xhr.onprogress = () => watch.touch();
    xhr.onload = () => {
      watch.stop();
      resolve({ status: xhr.status, text: xhr.responseText });
    };
    xhr.onerror = () => {
      watch.stop();
      reject(new Error(`the request to ${url} failed`));
    };
    xhr.send(new Blob(chunks));
  });
};

const randomHex = (bytes) => ethers.hexlify(ethers.randomBytes(bytes)).slice(2);

// The storage of a runner: the Kubo RPC API of the application's own
// (initialize), or the bootnode's payload intake (initializeIntake), with
// the intake's queue of blobs awaiting their delivery. Each runner holds its
// own (runner.initializeStorage, runner.initializePublicIntake), and each
// request names the storage it was made with.
export class Storage {
  // `clock` gives the waits between the tries of an add.
  constructor(clock = new Clock()) {
    this.clock = clock;
    // The API of the application's own: { url, headers }, its add and its
    // cat at url.
    this.api = null;
    // The bootnode's payload intake, when the application configured no IPFS
    // API of its own: artefact CIDs are computed here and the bytes are
    // delivered to POST {intake}/payload/<network>/<doRequestId>/<cid> once
    // the DO request is on chain (mvp-pox-node ipfs_intake.py). An object is
    // read through the gateways then (getFileContent).
    this.intake = null;
    // cid -> Uint8Array awaiting delivery to the intake; flushPending
    // delivers only the CIDs its caller names, so one request's blobs never
    // go out under another's id.
    this.pending = new Map();
  }

  // The limit of the configured intake, INTAKE_MAX_BYTES without one.
  intakeLimit() {
    return this.intake ? this.intake.maxBytes : INTAKE_MAX_BYTES;
  }

  // Where the held cache keeps its blobs, for messages.
  // eslint-disable-next-line class-methods-use-this
  heldLocation() {
    return openHeldCache().location();
  }

  // The held cache's entry under the artefact `key` (runner._sealArtefact):
  // { cid, size, digest, uploaded } or null.
  // eslint-disable-next-line class-methods-use-this
  heldEntry(key) {
    return openHeldCache().get(key);
  }

  // The blobs held, as [{ cid, size, uploaded }].
  // eslint-disable-next-line class-methods-use-this
  async heldBlobs() {
    return (await openHeldCache().entries()).map(({ cid, size, uploaded }) => ({ cid, size, uploaded }));
  }

  // The held bytes of `cid`, as a Blob where the platform has one (a browser)
  // and a Uint8Array otherwise, for an application that offers to save them.
  // eslint-disable-next-line class-methods-use-this
  async heldBlob(cid) {
    const chunks = [];
    for await (const chunk of openHeldCache().read(cid)) chunks.push(chunk);
    if (typeof Blob !== 'undefined') return new Blob(chunks);
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  // Hold `bytes` under `key` (the artefact key, or the CID itself) and throw
  // the StorageLimitError that names them.
  async holdAndRefuse(key, cid, bytes) {
    await openHeldCache().put(key, cid, bytes, sha256Hex(bytes));
    throw new StorageLimitError(cid, bytes.length, this.intake.maxBytes, openHeldCache().location());
  }

  // Upload the held blobs through the IPFS API configured by initialize(),
  // streamed in their chunks; each one the API takes is marked uploaded and
  // stays held until releaseHeld, so the run that references it finds it.
  // Returns { uploaded: [cid], failed: { cid: reason } }; nothing is uploaded
  // while the storage is the intake, which does not take them.
  async uploadHeld() {
    const uploaded = [];
    const failed = {};
    if (!this.api) return { uploaded, failed };
    for (const entry of await openHeldCache().entries()) {
      if (entry.uploaded) continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        const added = await this.add(() => openHeldCache().read(entry.cid));
        if (added !== entry.cid) {
          failed[entry.cid] = `the API named the bytes ${added}`;
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        await openHeldCache().markUploaded(entry.cid);
        uploaded.push(entry.cid);
      } catch (e) {
        failed[entry.cid] = e.message;
      }
    }
    return { uploaded, failed };
  }

  // Forget the held blobs among `cids`: a transaction on chain names them now.
  // eslint-disable-next-line class-methods-use-this
  async releaseHeld(cids) {
    for (const cid of cids) {
      // eslint-disable-next-line no-await-in-loop
      if (await openHeldCache().byCid(cid)) await openHeldCache().release(cid);
    }
  }

  // The CID and the digest (sha256, hex) of the artefact `content` through the
  // storage, held under the artefact `key` with StorageLimitError when the
  // intake does not take it (runner._sealArtefact finds it there).
  async uploadArtefact(content, key) {
    const bytes = toBytes(content);
    const digest = sha256Hex(bytes);
    if (this.intake && bytes.length > this.intake.maxBytes) await this.holdAndRefuse(key, unixfsCid(bytes), bytes);
    return { cid: await this.uploadToIPFS(bytes), digest };
  }

  // Whether an endpoint is configured (initialize or initializeIntake).
  isInitialized() {
    return this.api !== null || this.intake !== null;
  }

  // The application's own Kubo RPC API, as a URL (`http://127.0.0.1:5001`,
  // its path /api/v0 where it names none) or as host, protocol and port. A
  // non-empty `token` is sent as given in the Authorization header of every
  // request, so a "Bearer " prefix is the caller's choice; the public API's
  // add and pin answer 403 without a writer token.
  initialize(host, protocol, port, token) {
    this.intake = null;
    const headers = token ? { authorization: token } : undefined;
    const url = host.search('http') !== -1 ? new URL(host) : new URL(`${protocol || 'http'}://${host || 'localhost'}:${port || 5001}`);
    const path = url.pathname.replace(/\/+$/, '');
    this.api = { url: `${url.origin}${path === '' ? '/api/v0' : path}`, headers: headers || {} };
  }

  // The CID the API answers for its add of `source` (a Uint8Array, or a
  // function that gives an async iterable of the content's chunks), with
  // RAW_BLOCK_PARAMS. The body goes out in chunks of BLOCK_SIZE, and a try
  // ends once NO_PROGRESS_SECONDS pass in which the storage takes no chunk
  // and gives no byte of its answer: an upload whose bytes run is not ended.
  // A try that ends without an answer and the answers of RETRIED_STATUSES
  // and of 5xx are tried again, UPLOAD_RETRY_SECONDS apart, until the waits
  // between the tries and the tries without an answer add up to
  // NO_PROGRESS_SECONDS; 401 and 403 are the refusal that names the writer
  // token; every other answer but 200, and a 200 that names no CID, is the
  // refusal. StorageRefused for each end.
  async add(source) {
    const addUrl = `${this.api.url}/add`;
    const post = typeof XMLHttpRequest !== 'undefined' ? postByXhr : postByFetch;
    let quiet = 0;
    let last = 'no answer';
    for (;;) {
      const boundary = randomHex(16);
      const started = this.clock.now();
      let answer = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        answer = await post(`${addUrl}?${RAW_BLOCK_PARAMS}`, { ...this.api.headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` }, source, boundary);
      } catch (error) {
        if (error instanceof NoProgress) throw new StorageRefused(`${addUrl} took no byte of the add for ${NO_PROGRESS_SECONDS} s (${error.message})`);
        last = error.message;
        quiet += this.clock.now() - started;
      }
      if (answer !== null) {
        const { status, text } = answer;
        if (status === 200) {
          let cid = null;
          try {
            cid = JSON.parse(text).Hash;
          } catch (error) {
            cid = null;
          }
          if (typeof cid !== 'string' || cid === '') throw new StorageRefused(`${addUrl} answered the add with no CID (${text.slice(0, 200)})`);
          return cid;
        }
        if (status === 401 || status === 403) {
          throw new StorageRefused(`${addUrl} refused the add (${status}): this API's add takes a writer token, passed as the fourth argument of initializeStorage(url, undefined, undefined, token) and sent as the Authorization header`);
        }
        if (!RETRIED_STATUSES.includes(status) && status < 500) throw new StorageRefused(`${addUrl} refused the add (${status} ${text.slice(0, 200)})`);
        last = `${status} ${text.slice(0, 200)}`;
      }
      if (quiet >= NO_PROGRESS_SECONDS) throw new StorageRefused(`${addUrl} took no add for ${NO_PROGRESS_SECONDS} s (the last answer: ${last})`);
      // eslint-disable-next-line no-await-in-loop
      await this.clock.sleep(UPLOAD_RETRY_SECONDS);
      quiet += UPLOAD_RETRY_SECONDS;
    }
  }

  // `network` is the name the node agent uses (`bloxberg_testnet`, ...);
  // `maxBytes` is what this intake takes per blob (INTAKE_MAX_BYTES for the
  // public one).
  initializeIntake(network, baseUrl = PUBLIC_INTAKE, maxBytes = INTAKE_MAX_BYTES) {
    this.api = null;
    this.intake = { baseUrl: baseUrl.replace(/\/+$/, ''), network, maxBytes };
    this.pending.clear();
  }

  // The network the intake is configured for, null without an intake.
  intakeNetwork() {
    return this.intake ? this.intake.network : null;
  }

  // The CID of `code` through the storage. Through the API (add) the CID the
  // API answers is held to unixfsCid of the bytes before anything names it:
  // another CID is StorageRefused, since no bytes give a node that CID by
  // the pointer rule. Through the intake the CID is computed here and the
  // bytes are queued, for flushPending or deliverSigned to deliver once the
  // request names the CID; a blob above the intake's bound is held in the
  // held cache and thrown as StorageLimitError.
  async uploadToIPFS(code) {
    const bytes = toBytes(code);
    const own = unixfsCid(bytes);
    if (this.intake) {
      if (bytes.length > this.intake.maxBytes) await this.holdAndRefuse(own, own, bytes);
      this.pending.set(own, bytes);
      return own;
    }
    const answered = await this.add(bytes);
    if (answered !== own) throw new StorageRefused(`the API named the bytes ${answered}, and the pointer rule gives them ${own}`);
    return own;
  }

  // Deliver the queued blobs `cids` names to the intake for `doRequest` under
  // the owner's `signature`, before the request names them, each tried
  // `attempts` times `delayMs` apart through connection failures and 5xx.
  // Returns the CIDs the intake took (`delivered`), which leave the queue, and
  // the answer for each it did not take (`refused`, cid -> text), which stays
  // queued for flushPending after the row. Never throws for an intake answer.
  // Nothing without an intake.
  async deliverSigned(doRequest, cids, signature, attempts = 3, delayMs = 5000) {
    const delivered = [];
    const refused = {};
    if (!this.intake) return { delivered, refused };
    for (const cid of cids) {
      const bytes = this.pending.get(cid);
      if (!bytes) continue;
      const url = `${this.intake.baseUrl}/payload/${this.intake.network}/${doRequest}/${cid}`;
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream', [OWNER_SIGNATURE_HEADER]: signature },
            body: bytes
          });
          if (response.status === 200) {
            this.pending.delete(cid);
            delivered.push(cid);
            delete refused[cid];
            break;
          }
          // eslint-disable-next-line no-await-in-loop
          refused[cid] = `${response.status} ${(await response.text()).slice(0, 200)}`;
          if (response.status < 500) break;
        } catch (e) {
          refused[cid] = e.message;
        }
        // eslint-disable-next-line no-await-in-loop
        if (attempt < attempts) await delay(delayMs);
      }
    }
    return { delivered, refused };
  }

  // Deliver the queued blobs `cids` names to the intake for `doRequest`: the
  // artefacts that request carries, which its caller uploaded. A blob the
  // intake confirms (200) leaves the queue; one it refuses (4xx other than
  // 409) throws at once, since retrying the same bytes cannot change the
  // answer, but for the 403 INTAKE_NOT_NAMED, tried up to
  // INTAKE_NOT_NAMED_ATTEMPTS times; a network failure or 5xx is retried. A
  // CID with no queued blob throws: nothing was uploaded through the intake
  // under it. Nothing without an intake.
  async flushPending(doRequest, cids, attempts = 3, delayMs = 5000) {
    if (!this.intake) return;
    for (const cid of cids) {
      const bytes = this.pending.get(cid);
      if (!bytes) {
        throw new Error(`flushPending: ${cid} was not uploaded through the intake`);
      }
      const url = `${this.intake.baseUrl}/payload/${this.intake.network}/${doRequest}/${cid}`;
      let last = '';
      let delivered = false;
      let allowed = attempts;
      for (let attempt = 0; attempt < allowed && !delivered; attempt += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: bytes
          });
          if (response.status === 200) {
            this.pending.delete(cid);
            delivered = true;
            break;
          }
          // eslint-disable-next-line no-await-in-loop
          const text = (await response.text()).slice(0, 200);
          const notNamedYet = response.status === 403 && text.includes(INTAKE_NOT_NAMED);
          if (notNamedYet) allowed = Math.max(allowed, INTAKE_NOT_NAMED_ATTEMPTS);
          if (response.status >= 400 && response.status < 500 && response.status !== 409 && !notNamedYet) {
            throw new Error(`intake refused ${cid} for request ${doRequest}: ${response.status} ${text}`);
          }
          last = `${response.status} ${text}`;
        } catch (e) {
          if (String(e.message).startsWith('intake refused')) throw e;
          last = e.message;
        }
        // eslint-disable-next-line no-await-in-loop
        if (attempt + 1 < allowed) await delay(delayMs);
      }
      if (!delivered) {
        throw new Error(`intake did not accept ${cid} for request ${doRequest} after ${allowed} attempts: ${last}`);
      }
    }
  }

  // The requests of the object `cid`, in getFileContent's order: the API of
  // the application's own, POST <api>/cat?arg=<cid> with its headers, where
  // the storage is one (not the intake); then `gateway` and PUBLIC_GATEWAY,
  // GET <gateway>/<cid>.
  reads(cid, gateway) {
    const reads = [];
    if (this.api) reads.push((maxBytes, first) => readBytes(`${this.api.url}/cat?arg=${cid}`, { method: 'POST', headers: this.api.headers }, maxBytes, first));
    for (const base of [gateway, PUBLIC_GATEWAY]) reads.push((maxBytes, first) => readBytes(`${base.replace(/\/+$/, '')}/${cid}`, { method: 'GET' }, maxBytes, first));
    return reads;
  }

  // One round of reads of the object `cid`, each endpoint of reads' order
  // asked once: the first answer of 200 whose bytes, of at most `maxBytes`
  // where that is given, give `cid` by the pointer rule (unixfsCid) is the
  // object's bytes; an answer of another status, other bytes, a longer body
  // and a request that fails are the endpoint's not serving the object yet,
  // and the next one is asked. Null where none served it in the round: the
  // caller decides whether to ask again.
  async getFileContent(cid, gateway = ETHERNITY_GATEWAY, maxBytes = null) {
    for (const read of this.reads(cid, gateway)) {
      // eslint-disable-next-line no-await-in-loop
      const body = await read(maxBytes, false);
      if (body !== null && unixfsCid(body) === cid) return body;
    }
    return null;
  }

  // Whether an endpoint of reads' order serves the object `cid`: an answer
  // of 200 whose first bytes come within READ_TIMEOUT_MS; nothing more of it
  // is read.
  async serves(cid, gateway = ETHERNITY_GATEWAY) {
    for (const read of this.reads(cid, gateway)) {
      // eslint-disable-next-line no-await-in-loop
      if ((await read(null, true)) !== null) return true;
    }
    return false;
  }
}
