// The stored form of a request's client challenge. The bytes the runner
// uploads for a challenge, which the request's image string (metadata1) names
// by their CID in its field 4, are one line: the canonical padded base64 of
// RFC 4648 section 4 of the challenge's envelope ECE2, at most 65,536 bytes
// (pox-smart-contract-litvm spec/challenge-line.json rule). lineRefusal below
// is that rule, written from its text and held to the file's accepted and
// refused lines.
//
// The bytes are made by the runner's own code: processTaskAttempt draws the
// challenge (utils.js generateClientChallenge), getV3ImageMetadata seals the
// blob of the challenge and a new result key to the trustedzone's suite-2 key
// (suite2Envelope.js), keeps the result key and the challenge in the result
// key store and hands the line to the storage (ipfs.js uploadToIPFS), and
// createDORequest delivers what the intake queued (ipfs.js flushPending).
// Both roads of the storage are driven: the intake, whose POST carries the
// bytes as its body, and an IPFS API, whose add carries them as the one file
// part of a multipart body (ipfs-http-client).
//
// fetch is a stand-in that records each request it is given and answers it:
// no request leaves the process. It is installed before the runner's modules
// load, because ipfs-http-client takes the global fetch when it loads. The
// chain is a stand-in on the runner: its protocol contract records each
// request's metadata and names it with the next id, and an attempt ends at
// findOrder. The trustedzone's key is key-set.json's trustedzone image's.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { specJson, specOrSkip } from './helpers/litvmSpec.js';
import { labelBytes } from './helpers/labelBytes.js';

const INTAKE = 'https://intake.invalid';
const API = 'http://ipfs-api.invalid:5001';
const NETWORK = 'bloxberg_testnet';
const POX = '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707';
const CHAIN_ID = 31337n;
const ACCOUNT = '0xF79648481c486406F0872401bDCfdA2d6152a6E1';
// The challenges each road is checked over.
const ATTEMPTS = 16;

// The requests the stand-in for fetch answered, in order: { road, url, bytes },
// `bytes` the content each one carried, an intake POST's body or the file
// part of an add.
const uploads = [];

// The bytes of a request body: a Uint8Array as it is, a stream as its chunks
// one after the other.
const bodyBytes = async (body) => {
  if (body instanceof Uint8Array) return Buffer.from(body);
  const chunks = [];
  for await (const chunk of body) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
  return Buffer.concat(chunks);
};

// The content of the one file part of the multipart body `body` of an add
// (ipfs-core-utils multipart-request.node.js): the bytes between the blank
// line that ends the part's headers and the closing boundary, which ends the
// body.
const filePart = (body, contentType) => {
  const boundary = /boundary=(\S+)$/.exec(contentType)[1];
  const open = Buffer.from(`--${boundary}\r\n`, 'latin1');
  const close = Buffer.from(`\r\n--${boundary}--\r\n`, 'latin1');
  assert.ok(body.subarray(0, open.length).equals(open), 'the body opens with its boundary');
  assert.ok(body.subarray(body.length - close.length).equals(close), 'the body ends with its closing boundary');
  assert.equal(body.indexOf(`--${boundary}`, open.length, 'latin1'), body.length - close.length + 2, 'the body holds one part');
  return body.subarray(body.indexOf('\r\n\r\n', open.length, 'latin1') + 4, body.length - close.length);
};

const networkFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  const bytes = await bodyBytes(init.body);
  if (target.startsWith(`${API}/api/v0/add?`)) {
    const content = filePart(bytes, new Headers(init.headers).get('content-type'));
    uploads.push({ road: 'api', url: target, bytes: content });
    // eslint-disable-next-line no-use-before-define
    const cid = ipfs.unixfsCid(content);
    return new Response(`${JSON.stringify({ Name: cid, Hash: cid, Size: String(content.length) })}\n`, {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  if (target.startsWith(`${INTAKE}/payload/`)) {
    uploads.push({ road: 'intake', url: target, bytes });
    return new Response('{}', { status: 200 });
  }
  throw new Error(`the stand-in for fetch answers no request to ${target}`);
};

const { default: EthernityCloudRunner } = await import('../runner.js');
const ipfs = await import('../ipfs.js');
const { configureHeldCache } = await import('../heldCache.js');
const { MemoryResultKeyStore, configureResultKeyStore, resultKeyName } = await import('../resultKeyStore.js');
const S2 = await import('../suite2Crypto.js');
const { HEADER_BYTES, KIND, sealInfo } = await import('../suite2Envelope.js');
const { readChallengeText } = await import('../challengeBlob.js');
const { readSuitePrefix } = await import('../suitePrefix.js');

// ---- the form ----

// The 64 characters of the standard base64 alphabet (RFC 4648 section 4).
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// The first test of challenge-line.json's reading the text `line` fails, in
// its order, or null: empty, no byte; tooLong, more than maxBytes bytes;
// character, a byte that is neither one of the alphabet's characters nor the
// pad '='; notCanonical, a text whose decoded bytes do not encode to it.
const lineRefusal = (line, maxBytes) => {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length === 0) return 'empty';
  if (bytes.length > maxBytes) return 'tooLong';
  for (const byte of bytes) if (byte !== 0x3d && !ALPHABET.includes(String.fromCharCode(byte))) return 'character';
  if (Buffer.from(line, 'base64').toString('base64') !== line) return 'notCanonical';
  return null;
};

// ---- the trustedzone ----

// The plaintext of the challenge line `line` under the trustedzone's seed,
// for the chain and PoX of the stand-in: the envelope's header, the KEM's
// decapsulation, HPKE's key schedule over the 90-byte info, AES-256-GCM.
const openLine = async (line, seed) => {
  const envelope = Uint8Array.from(Buffer.from(line, 'base64'));
  const header = envelope.subarray(0, HEADER_BYTES);
  assert.equal(header[12], KIND.challenge);
  const enc = envelope.subarray(HEADER_BYTES, HEADER_BYTES + 1665);
  const sharedSecret = S2.decapsulate(S2.KEM_MLKEM1024_P384, enc, seed);
  const { key, baseNonce } = await S2.keySchedule(S2.KEM_MLKEM1024_P384, sharedSecret, sealInfo({ chainId: CHAIN_ID, pox: POX, header }));
  const plaintext = await S2.aesGcmOpen(key, S2.nonceOf(baseNonce, 0), header, envelope.subarray(HEADER_BYTES + 1665));
  assert.ok(plaintext, 'the line opens under the trustedzone\'s seed');
  return new TextDecoder().decode(plaintext);
};

// ---- the roads ----

const ROADS = [
  { name: 'intake', set: () => ipfs.initializeIntake(NETWORK, INTAKE) },
  { name: 'api', set: () => ipfs.initialize(API) }
];

let heldDirectory = '';
const keys = new MemoryResultKeyStore();

before(async () => {
  heldDirectory = await mkdtemp(join(tmpdir(), 'etny-held-'));
  configureHeldCache({ directory: heldDirectory });
  configureResultKeyStore({ store: keys });
});

after(async () => {
  globalThis.fetch = networkFetch;
  configureResultKeyStore();
  await rm(heldDirectory, { recursive: true, force: true });
});

// A runner whose attempts run up to their request: the trustedzone's key set
// is key-set.json's trustedzone image's; its protocol contract on chain
// CHAIN_ID at POX records the metadata of each request and names it with the
// next id, from 0; its wallet is ACCOUNT; the attempt ends at findOrder.
// `requests` holds the metadata of each request, in order.
const attemptingRunner = (trustedzone) => {
  const runner = new EthernityCloudRunner('LOCAL');
  const requests = [];
  runner.dispatchECEvent = () => {};
  runner.enclaveKeySet = { publicKey: S2.hexToBytes(trustedzone.publicKey), keyVersion: 1 };
  runner.enclaveImageIPFSHash = 'the-image-cid';
  runner.enclaveDockerComposeIPFSHash = 'the-compose-cid';
  runner.tokenContract = { getSigner: () => ({ getAddress: async () => ACCOUNT }) };
  runner.protocolContract = {
    getContract: () => ({ _getOrdersCount: async () => 0n, getAddress: async () => POX }),
    getProvider: () => ({ getNetwork: async () => ({ chainId: CHAIN_ID }) }),
    addDORequest: async (...metadata) => {
      requests.push(metadata);
      return { hash: `0x${requests.length.toString(16).padStart(64, '0')}` };
    }
  };
  runner.waitForTransactionToBeProcessed = async () => ({ result: [ACCOUNT, BigInt(requests.length - 1)] });
  runner.findOrder = async () => {
    throw new Error('the request is made');
  };
  return { runner, requests };
};

// ---- the tests ----

test('the form\'s check gives challenge-line.json\'s answer for each of its accepted and refused lines', (t) => {
  const cl = specOrSkip(t, 'challenge-line.json');
  if (!cl) return;
  const lineOf = (v) => (v.line !== undefined ? v.line : Buffer.from(labelBytes('challenge-line', v.label.replace('challenge-line ', ''), v.decodedBytes)).toString('base64'));
  for (const v of [...cl.accepted, ...cl.refused]) {
    assert.equal(lineRefusal(lineOf(v), cl.rule.maxBytes), v.refusal, v.name);
  }
});

// Each attempt of a run, on each road: the bytes the road carries for the
// CID the request's metadata1 names in field 4 are one line in the stored
// form; field 5 is empty; the line opens under the trustedzone's seed to the
// blob of the attempt's challenge and of the result key the store keeps under
// the line's digest; the payload and input strings name suite 2.
test('each attempt of a run stores its challenge as one line in the stored form on each road', { timeout: 120000 }, async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const { maxBytes } = specJson('challenge-line.json').rule;
  const trustedzone = ks.vectors.images.trustedzone;
  for (const road of ROADS) {
    road.set();
    uploads.length = 0;
    const { runner, requests } = attemptingRunner(trustedzone);
    const challenges = new Set();
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const first = uploads.length;
      await assert.rejects(runner.processTaskAttempt('code'), /the request is made/);
      challenges.add(runner.challengeHash);
      const fields = requests[attempt][0].split(':');
      assert.equal(fields.length, 6, `${road.name}: metadata1 has six fields`);
      assert.equal(fields[5], '', `${road.name}: field 5 is empty`);
      const cid = fields[4];
      assert.equal(cid, runner.challengeIPFSHash, `${road.name}: field 4 of metadata1 names the challenge`);
      assert.match(cid, /^bafkrei[a-z2-7]{52}$/);
      const carried = uploads.slice(first).filter((upload) => ipfs.unixfsCid(upload.bytes) === cid);
      assert.equal(carried.length, 1, `${road.name}: one upload carries the bytes the request names`);
      assert.equal(carried[0].road, road.name);
      if (road.name === 'intake') assert.equal(carried[0].url, `${INTAKE}/payload/${NETWORK}/${attempt}/${cid}`);
      const line = carried[0].bytes.toString('latin1');
      assert.equal(lineRefusal(line, maxBytes), null, `${road.name}: ${JSON.stringify(line)}`);
      const blob = readChallengeText(await openLine(line, S2.hexToBytes(trustedzone.seed)));
      assert.equal(blob.fields, 2);
      assert.equal(blob.clientChallenge, runner.challengeHash);
      const kept = await keys.get(resultKeyName({ chainId: CHAIN_ID, pox: POX, challengeDigest: await S2.sha256(carried[0].bytes) }));
      assert.equal(kept.challenge, runner.challengeHash);
      assert.equal(S2.bytesToHex(S2.xwingKeyPair(kept.seed).publicKey), S2.bytesToHex(blob.resultKey));
      assert.deepEqual(readSuitePrefix(requests[attempt][1]), { suite: 2, session: false });
      assert.deepEqual(readSuitePrefix(requests[attempt][2]), { suite: 2, session: false });
    }
    assert.equal(challenges.size, ATTEMPTS, `${road.name}: every attempt draws a challenge of its own`);
  }
});
