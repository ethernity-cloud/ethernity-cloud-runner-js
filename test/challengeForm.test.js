// The stored form of a request's client challenge. The bytes the runner
// uploads for a challenge, which the request's image string (metadata1) names
// by their CID in its field 4, are one line: the canonical padded base64 of
// RFC 4648 section 4 of the challenge's envelope ECE2, at most 65,536 bytes
// (pox-smart-contract-litvm spec/challenge-line.json rule). lineRefusal below
// is that rule, written from its text and held to the file's accepted and
// refused lines.
//
// The bytes are made by the runner's own code: createRequest draws the
// challenge (utils.js generateClientChallenge), getV3ImageMetadata seals the
// blob of the challenge and a new result key to the trustedzone's suite-2 key
// (suite2Envelope.js), keeps the result key and the challenge in the key
// store and adds the line to the caller's IPFS API (ipfs.js uploadToIPFS),
// whose add carries them as the one file part of a multipart body. The API is
// a stand-in for fetch (kubo.js): no request leaves the process. The request's
// add is a stand-in that records its strings and ends the attempt. The
// trustedzone's key is key-set.json's trustedzone image's.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { specJson, specOrSkip } from './helpers/litvmSpec.js';
import { labelBytes } from './helpers/labelBytes.js';
import { API, Kubo } from './helpers/kubo.js';
import EthernityCloudRunner from '../runner.js';
import { ECAddress } from '../enums.js';
import * as ipfs from '../ipfs.js';
import { KeyRing, MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import * as S2 from '../suite2Crypto.js';
import { HEADER_BYTES, KIND, sealInfo } from '../suite2Envelope.js';
import { readChallengeText } from './helpers/challengeText.js';
import { readSuitePrefix } from '../suitePrefix.js';

const POX = '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707';
const CHAIN_ID = 31337n;
// Hardhat's account 0.
const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
// The challenges the road is checked over.
const ATTEMPTS = 16;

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

const keys = new MemoryResultKeyStore();

before(() => configureResultKeyStore({ store: keys, seal: 'none' }));
after(() => configureResultKeyStore());

// A runner whose requests are made up to their add: its storage is the API
// at API, its wallet ACCOUNT; each record's chain is CHAIN_ID and its PoX
// POX, its trustedzone's key set key-set.json's; the add records the strings
// of each request in `requests` and ends the attempt.
const requestingRunner = async (trustedzone) => {
  const signer = { getAddress: async () => ACCOUNT };
  const runner = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { signer, provider: { getNetwork: async () => ({ chainId: CHAIN_ID }) } });
  runner.dispatchECEvent = () => {};
  await runner.initializeStorage(API);
  const requests = [];
  runner.addRequest = async (record, metadata) => {
    requests.push(metadata);
    throw new Error('the request is made');
  };
  const recordOf = () => {
    const record = runner.newRecord({ secureLock: 'demo', trustedZone: 'etny-pynithy-testnet-pox20' });
    Object.assign(record.secureLock, { imageHash: 'the-image-cid', compose: 'the-compose-cid' });
    record.trustedZone.keySet = { publicKey: S2.hexToBytes(trustedzone.publicKey), keyVersion: 1 };
    record.poxContract = {
      getContract: () => ({ getAddress: async () => POX }),
      getProvider: () => ({ getNetwork: async () => ({ chainId: CHAIN_ID }) }),
      getSigner: () => signer
    };
    record.terms = { fileMaxBytes: 104857600, settings: { allowLargeFiles: false } };
    return record;
  };
  return { runner, requests, recordOf };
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

// Each request: the bytes the API took for the CID the request's metadata1
// names in field 4 are one line in the stored form; field 5 is empty; the
// line opens under the trustedzone's seed to the blob of the request's
// challenge and of the result key the store keeps under the line's CID; the
// payload and input strings name suite 2.
test('each request stores its challenge as one line in the stored form', { timeout: 120000 }, async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const { maxBytes } = specJson('challenge-line.json').rule;
  const trustedzone = ks.vectors.images.trustedzone;
  const kubo = new Kubo().install(t);
  const { runner, requests, recordOf } = await requestingRunner(trustedzone);
  const challenges = new Set();
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const record = recordOf();
    const first = kubo.added.length;
    await assert.rejects(runner.createRequest(record, 'code'), /the request is made/);
    challenges.add(record.clientChallenge);
    const fields = requests[attempt][0].split(':');
    assert.equal(fields.length, 6, 'metadata1 has six fields');
    assert.equal(fields[5], '', 'field 5 is empty');
    const cid = fields[4];
    assert.equal(cid, record.challenge.cid, 'field 4 of metadata1 names the challenge');
    assert.match(cid, /^bafkrei[a-z2-7]{52}$/);
    const carried = kubo.added.slice(first).filter((bytes) => ipfs.unixfsCid(bytes) === cid);
    assert.equal(carried.length, 1, 'one add carries the bytes the request names');
    const line = carried[0].toString('latin1');
    assert.equal(lineRefusal(line, maxBytes), null, JSON.stringify(line));
    const blob = readChallengeText(await openLine(line, S2.hexToBytes(trustedzone.seed)));
    assert.equal(blob.fields, 2);
    assert.equal(blob.clientChallenge, record.clientChallenge);
    const kept = await new KeyRing({ store: keys, seal: 'none', account: ACCOUNT }).find(cid);
    assert.equal(kept.clientChallenge, record.clientChallenge);
    assert.equal(S2.bytesToHex(S2.xwingKeyPair(kept.seed).publicKey), S2.bytesToHex(blob.resultKey));
    assert.deepEqual(readSuitePrefix(requests[attempt][1]), { suite: 2, session: false });
    assert.deepEqual(readSuitePrefix(requests[attempt][2]), { suite: 2, session: false });
  }
  assert.equal(challenges.size, ATTEMPTS, 'every request draws a challenge of its own');
});
