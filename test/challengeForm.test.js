// The stored form of a task's client challenge. The bytes the runner uploads
// for a challenge, which the request's image metadata (metadata1) names by
// their CID in its field 4, are the stored challenge. A node agent takes a
// stored challenge in one form alone (mvp-pox-node node/utils.py
// order_challenge), the form the validators hold (ethernity-cas
// rust/src/client_challenge.rs, clause 1): at most STORED_MAX_BYTES bytes of
// strict standard base64 (RFC 4648 section 4) and nothing else, that is a
// length that is a multiple of 4, every byte one of the 64 characters of the
// alphabet but for at most two '=' that end the text, and zero bits under the
// padding. formRefusal below is that form, written from its text.
//
// The bytes are made by the runner's own code: processTaskAttempt draws the
// challenge (utils.js generateClientChallenge), getV3ImageMetadata seals it
// for the trustedzone's certificate (_sealArtefact, crypto.js
// encryptWithCertificate) and hands the sealed text to the storage (ipfs.js
// uploadArtefact), and createDORequest delivers what the intake queued
// (ipfs.js flushPending). Both roads of the storage are driven: the intake,
// whose POST carries the bytes as its body, and an IPFS API, whose add
// carries them as the one file part of a multipart body (ipfs-http-client).
//
// fetch is a stand-in that records each request it is given and answers it:
// no request leaves the process. It is installed before the runner's modules
// load, because ipfs-http-client takes the global fetch when it loads. The
// chain is a stand-in on the runner: its protocol contract records each
// request's metadata and names it with the next id, and an attempt ends at
// findOrder. The trustedzone's key and certificate are generated here, and
// the held cache is a directory of this file's own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import nodeCrypto from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import elliptic from 'elliptic';
import jsrsasign from 'jsrsasign';

const INTAKE = 'https://intake.invalid';
const API = 'http://ipfs-api.invalid:5001';
const NETWORK = 'bloxberg_testnet';
// The challenges each road is checked over.
const ATTEMPTS = 64;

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
const { encryptWithCertificate } = await import('../crypto.js');
const { generateClientChallenge } = await import('../utils.js');

// ---- the form ----

// The most bytes of a stored challenge (client_challenge.rs MAX_STORED,
// order_challenge's CHALLENGE_MAX_BYTES).
const STORED_MAX_BYTES = 65536;
// The 64 characters of the standard base64 alphabet (RFC 4648 section 4).
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const PAD = '='.charCodeAt(0);
const sextet = (byte) => ALPHABET.indexOf(String.fromCharCode(byte));

// What puts the bytes `stored` outside the stored form, null when they are
// in it: more than STORED_MAX_BYTES bytes; a length that is not a multiple of
// 4; more than two '=' at the end; before the '=' that end the text, a byte
// that is not one of the 64 characters of ALPHABET (a '=' among them); a bit
// set under the padding, the low 2 bits of the character before one '=' or
// the low 4 bits of the character before two.
const formRefusal = (stored) => {
  if (stored.length > STORED_MAX_BYTES) return `more than ${STORED_MAX_BYTES} bytes`;
  if (stored.length % 4 !== 0) return 'a length that is not a multiple of 4';
  let padding = 0;
  while (padding < stored.length && stored[stored.length - 1 - padding] === PAD) padding += 1;
  if (padding > 2) return 'more than two = at the end';
  const body = stored.subarray(0, stored.length - padding);
  for (let at = 0; at < body.length; at += 1) {
    if (sextet(body[at]) < 0) return `byte ${body[at]} at ${at} is not one of the alphabet`;
  }
  if (padding > 0 && (sextet(body[body.length - 1]) & ((1 << (2 * padding)) - 1)) !== 0) {
    return 'a bit set under the padding';
  }
  return null;
};

// ---- the trustedzone ----

// eslint-disable-next-line new-cap
const curve = new elliptic.ec('p384');
const keyPair = jsrsasign.KEYUTIL.generateKeypair('EC', 'secp384r1');
const SCALAR = curve.keyFromPrivate(keyPair.prvKeyObj.prvKeyHex, 'hex').getPrivate();
const CERTIFICATE = new jsrsasign.KJUR.asn1.x509.Certificate({
  version: 3,
  serial: { int: 1 },
  issuer: { str: '/CN=trustedzone' },
  subject: { str: '/CN=trustedzone' },
  notbefore: '250101000000Z',
  notafter: '350101000000Z',
  sbjpubkey: keyPair.pubKeyObj,
  sigalg: 'SHA256withECDSA',
  cakey: keyPair.prvKeyObj
}).getPEM();

const membersOf = (stored) => JSON.parse(Buffer.from(stored.toString('latin1'), 'base64').toString('utf8'));

// The plaintext of the stored envelope `stored` under the trustedzone's key,
// opened as etny-nodenithy etny_crypto.js decrypt_ecc opens it: the shared
// point the ephemeral point (x, y) times the scalar, the AES-256 key the
// SHA-256 of its decimal x and y, AES-256-GCM with the envelope's nonce and
// tag.
const openEnvelope = (stored) => {
  const { ciphertext, nonce, authTag, x, y } = membersOf(stored);
  const shared = curve.keyFromPublic({ x, y }, 'hex').getPublic().mul(SCALAR);
  const key = nodeCrypto.createHash('sha256').update(shared.getX().toString() + shared.getY().toString()).digest();
  const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'hex'));
  decipher.setAuthTag(Buffer.from(authTag, 'hex'));
  return decipher.update(ciphertext, 'hex', 'utf8') + decipher.final('utf8');
};

// ---- the roads ----

const ROADS = [
  { name: 'intake', set: () => ipfs.initializeIntake(NETWORK, INTAKE) },
  { name: 'api', set: () => ipfs.initialize(API) }
];

let heldDirectory = '';

before(async () => {
  heldDirectory = await mkdtemp(join(tmpdir(), 'etny-held-'));
  configureHeldCache({ directory: heldDirectory });
});

after(async () => {
  globalThis.fetch = networkFetch;
  await rm(heldDirectory, { recursive: true, force: true });
});

// A runner whose attempts run up to their request: its trustedzone's
// certificate is CERTIFICATE and its wallet's encryption key is given; its
// protocol contract records the metadata of each request and names it with
// the next id, from 0; the attempt ends at findOrder. `requests` holds the
// metadata of each request, in order.
const attemptingRunner = () => {
  const runner = new EthernityCloudRunner('LOCAL');
  const requests = [];
  runner.dispatchECEvent = () => {};
  runner.enclavePublicKey = CERTIFICATE;
  runner.publicKey = 'ab'.repeat(32);
  runner.enclaveImageIPFSHash = 'the-image-cid';
  runner.enclaveDockerComposeIPFSHash = 'the-compose-cid';
  runner.protocolContract = {
    getContract: () => ({ _getOrdersCount: async () => 0n }),
    addDORequest: async (...metadata) => {
      requests.push(metadata);
      return { hash: `0x${requests.length.toString(16).padStart(64, '0')}` };
    }
  };
  runner.waitForTransactionToBeProcessed = async () => ({
    result: ['0xF79648481c486406F0872401bDCfdA2d6152a6E1', BigInt(requests.length - 1)]
  });
  runner.findOrder = async () => {
    throw new Error('the request is made');
  };
  return { runner, requests };
};

// ---- the tests ----

// Each attempt of a run, on each road: the bytes the road carries for the
// CID the request's metadata1 names in field 4 are in the stored form, open
// under the trustedzone's key to the attempt's challenge, and are the base64
// of the JSON of the envelope's members alone. The test does not see the
// sealed text inside _sealArtefact, so it does not tell a sealed text from
// another one of the same members; the next test holds that the bytes are
// the sealed text's. It does not drive a run's other roads: the held cache's
// upload (ipfs.js uploadHeld), which takes a blob the intake refused, and a
// session's input lodged under the owner's signature (ipfs.js deliverSigned);
// runSession seals and delivers its challenge through the same
// requestMetadata and createDORequest. It does not see what the intake or
// the IPFS API stores of the bytes it is handed.
test('each attempt of a run stores its challenge in the stored form on each road', { timeout: 120000 }, async () => {
  for (const road of ROADS) {
    road.set();
    uploads.length = 0;
    const { runner, requests } = attemptingRunner();
    const challenges = new Set();
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const first = uploads.length;
      await assert.rejects(runner.processTaskAttempt('code'), /the request is made/);
      challenges.add(runner.challengeHash);
      const cid = requests[attempt][0].split(':')[4];
      assert.equal(cid, runner.challengeIPFSHash, `${road.name}: field 4 of metadata1 names the challenge`);
      const carried = uploads.slice(first).filter((upload) => ipfs.unixfsCid(upload.bytes) === cid);
      assert.equal(carried.length, 1, `${road.name}: one upload carries the bytes the request names`);
      assert.equal(carried[0].road, road.name);
      if (road.name === 'intake') assert.equal(carried[0].url, `${INTAKE}/payload/${NETWORK}/${attempt}/${cid}`);
      const stored = carried[0].bytes;
      assert.equal(formRefusal(stored), null, `${road.name}: ${JSON.stringify(stored.toString('latin1'))}`);
      assert.equal(openEnvelope(stored), runner.challengeHash);
      assert.equal(stored.toString('latin1'), Buffer.from(JSON.stringify(membersOf(stored)), 'utf8').toString('base64'));
    }
    assert.equal(challenges.size, ATTEMPTS, `${road.name}: every attempt draws a challenge of its own`);
  }
});

// The sealing and the storage, function by function: encryptWithCertificate
// seals a challenge of generateClientChallenge, and uploadArtefact hands the
// sealed text to each road (flushPending delivers what the intake queued).
// The bytes each road carries are the sealed text's bytes, nothing added and
// nothing taken away, they are in the stored form, and the CID uploadArtefact
// returns is theirs. The test calls the two functions itself, so it does not
// see a change made between them inside _sealArtefact; the test above holds
// the form of what a run uploads.
test('the sealed text of a challenge is what each road carries, byte for byte, in the stored form', { timeout: 120000 }, async () => {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const sealed = await encryptWithCertificate(generateClientChallenge(), CERTIFICATE);
    const text = Buffer.from(sealed, 'utf8');
    for (const road of ROADS) {
      road.set();
      uploads.length = 0;
      const { cid } = await ipfs.uploadArtefact(sealed, `the key of attempt ${attempt}`, NETWORK);
      await ipfs.flushPending(attempt, [cid]);
      assert.equal(uploads.length, 1, road.name);
      assert.equal(uploads[0].road, road.name);
      assert.deepEqual(uploads[0].bytes, text, `${road.name}: the bytes carried are the sealed text's`);
      assert.equal(cid, ipfs.unixfsCid(text));
      assert.equal(formRefusal(uploads[0].bytes), null, `${road.name}: ${JSON.stringify(sealed)}`);
    }
  }
});

// The check itself: it takes the texts in the stored form (a sealed text,
// texts ending in one, two and no '=', a text holding '+' and '/', the empty
// text, STORED_MAX_BYTES bytes) and refuses each text outside it. The texts
// built to keep a length that is a multiple of 4 are refused by a clause
// other than the length's. The cases are those this file builds; the test
// does not compare the check with client_challenge.rs or order_challenge.
test('the check of the stored form takes the texts in it and refuses the texts outside it', async () => {
  const sealed = await encryptWithCertificate(generateClientChallenge(), CERTIFICATE);
  const json = Buffer.from(sealed, 'base64');
  // The base64 of the longest start of the envelope's JSON whose length is
  // `residue` modulo 3: it ends in two '=' for 1, one for 2, none for 0.
  const endingIn = (residue) => json.subarray(0, json.length - ((((json.length - residue) % 3) + 3) % 3)).toString('base64');
  const onePad = endingIn(2);
  const twoPad = endingIn(1);
  assert.match(onePad, /[^=]=$/);
  assert.match(twoPad, /[^=]==$/);
  // 0xfb 0xff 0xbf are the sextets 62 63 62 63: '+/+/'.
  const plusSlash = Buffer.concat([Buffer.from([0xfb, 0xff, 0xbf]), json]).toString('base64');
  assert.ok(plusSlash.startsWith('+/+/'));
  const swap = (text, at, character) => `${text.slice(0, at)}${character}${text.slice(at + 1)}`;
  // `text` with the character before its '=' given the low bit set.
  const lowBitSet = (text) => {
    const at = text.indexOf('=') - 1;
    return swap(text, at, ALPHABET[ALPHABET.indexOf(text[at]) | 1]);
  };
  const middle = Math.floor(sealed.length / 2);

  const inForm = {
    'a sealed text': sealed,
    'a text ending in one =': onePad,
    'a text ending in two =': twoPad,
    'a text ending in no =': endingIn(0),
    'a text holding + and /': plusSlash,
    'the empty text': '',
    [`${STORED_MAX_BYTES} bytes`]: 'A'.repeat(STORED_MAX_BYTES)
  };
  for (const [name, text] of Object.entries(inForm)) {
    assert.equal(formRefusal(Buffer.from(text, 'latin1')), null, name);
  }

  const outsideAnyLength = {
    'a line feed after the text': `${sealed}\n`,
    'a carriage return and a line feed after the text': `${sealed}\r\n`,
    'a line feed every 76 characters': sealed.match(/.{1,76}/g).join('\n'),
    'one = missing': onePad.slice(0, -1),
    'two = missing': twoPad.slice(0, -2)
  };
  const outsideLengthKept = {
    'a space inside the text': swap(sealed, middle, ' '),
    'a = inside the text': swap(sealed, middle, '='),
    '- and _ in place of + and /': plusSlash.replace(/\+/g, '-').replace(/\//g, '_'),
    'three = at the end': swap(twoPad, twoPad.length - 3, '='),
    'a bit set under one =': lowBitSet(onePad),
    'a bit set under two =': lowBitSet(twoPad),
    [`${STORED_MAX_BYTES + 4} bytes`]: 'A'.repeat(STORED_MAX_BYTES + 4)
  };
  for (const [name, text] of Object.entries({ ...outsideAnyLength, ...outsideLengthKept })) {
    assert.notEqual(formRefusal(Buffer.from(text, 'latin1')), null, name);
  }
  for (const [name, text] of Object.entries(outsideLengthKept)) {
    assert.equal(text.length % 4, 0, name);
    assert.notEqual(formRefusal(Buffer.from(text, 'latin1')), 'a length that is not a multiple of 4', name);
  }
});
