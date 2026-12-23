// The client challenge of a task and the randomness of suite 2's seals. The
// challenge is CLIENT_CHALLENGE_BYTES bytes of crypto.getRandomValues written
// as lowercase hex (each request's own: requestFlow.test.js). An envelope's
// encapsulation randomness is the 80 bytes crypto.getRandomValues gives
// first, and a result key the 32 bytes it gives first: a stand-in for
// crypto.getRandomValues that serves a known byte stream gives the envelope
// sealed with those bytes and the key pair of that seed (the library's
// further draws change neither).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_CHALLENGE_BYTES, generateClientChallenge } from '../utils.js';
import { bytesToHex, hexToBytes, utf8Bytes, xwingKeyPair } from '../suite2Crypto.js';
import { KIND, sealEnvelope } from '../suite2Envelope.js';
import { newResultKey } from '../resultSeal.js';
import { specOrSkip } from './helpers/litvmSpec.js';

const CHALLENGE = /^[0-9a-f]{64}$/;
const hexOf = (bytes) => Buffer.from(bytes).toString('hex');

// A stand-in for crypto.getRandomValues that fills each array it is given
// with the next bytes of `stream`; returns the byte length of each call.
const serve = (t, stream) => {
  const calls = [];
  let at = 0;
  t.mock.method(globalThis.crypto, 'getRandomValues', (array) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    bytes.set(stream.subarray(at, at + bytes.length));
    at += bytes.length;
    calls.push(bytes.length);
    return array;
  });
  return calls;
};

// ---- the challenge ----

test('the challenge is 32 bytes written as 64 lowercase hex characters, and two differ', () => {
  assert.equal(CLIENT_CHALLENGE_BYTES, 32);
  const first = generateClientChallenge();
  const second = generateClientChallenge();
  assert.match(first, CHALLENGE);
  assert.match(second, CHALLENGE);
  assert.notEqual(first, second);
});

test('the challenge is the 32 bytes crypto.getRandomValues gives, two hex digits a byte', (t) => {
  const stream = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 5) % 256);
  const calls = serve(t, stream);
  assert.equal(generateClientChallenge(), hexOf(stream));
  assert.deepEqual(calls, [32]);
});

// ---- the randomness of the seals ----

test('an envelope\'s encapsulation randomness is the 80 bytes crypto.getRandomValues gives', async (t) => {
  const tz = specOrSkip(t, 'key-set.json');
  if (!tz) return;
  const publicKey = hexToBytes(tz.vectors.images.trustedzone.publicKey);
  const stream = Uint8Array.from({ length: 80 }, (_, i) => (i * 29 + 3) % 256);
  const seal = { kind: KIND.challenge, publicKey, keyVersion: 1, chainId: 31337, pox: '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707', plaintext: utf8Bytes('a'.repeat(64)) };
  const given = await sealEnvelope({ ...seal, randomness: stream });
  const calls = serve(t, Uint8Array.from([...stream, ...new Uint8Array(4096)]));
  const drawn = await sealEnvelope(seal);
  assert.equal(calls[0], 80, 'the first draw is the encapsulation randomness');
  assert.equal(bytesToHex(drawn), bytesToHex(given));
});

test('a result key is the key pair of the 32 bytes crypto.getRandomValues gives', (t) => {
  const stream = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 7) % 256);
  const calls = serve(t, Uint8Array.from([...stream, ...new Uint8Array(4096)]));
  const key = newResultKey();
  assert.equal(calls[0], 32, 'the first draw is the seed');
  assert.equal(bytesToHex(key.seed), hexOf(stream));
  assert.equal(bytesToHex(key.publicKey), bytesToHex(xwingKeyPair(stream).publicKey));
});
