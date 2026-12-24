// The runner's client challenge of suite 2 against pox-smart-contract-litvm
// spec/challenge-blob.json (the result key of a seed, the blob, the readings
// with their wallets, the blob sealed), spec/challenge-line.json (the line a
// runner writes) and spec/challenge-binding.json (the CID of a line, field 4
// of the image string).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { specOrSkip } from './helpers/litvmSpec.js';
import { labelBytes } from './helpers/labelBytes.js';
import { generateWallet } from '../utils.js';
import { bytesToHex, hexToBytes, readBe, utf8Bytes, xwingKeyPair } from '../suite2Crypto.js';
import { KIND, challengeLine, challengeLineRefs, sealEnvelope } from '../suite2Envelope.js';
import { challengeBlob } from '../challengeBlob.js';
import { readChallengeText } from './helpers/challengeText.js';

const hex = (bytes) => `0x${bytesToHex(bytes)}`;

test('the result key of a seed and the blob of vectors.resultKey and vectors.blob', (t) => {
  const cb = specOrSkip(t, 'challenge-blob.json');
  if (!cb) return;
  const { publicKey } = xwingKeyPair(hexToBytes(cb.vectors.resultKey.seed));
  assert.equal(hex(publicKey), cb.vectors.resultKey.publicKey);
  assert.equal(publicKey.length, cb.vectors.resultKey.publicKeyBytes);
  const blob = challengeBlob(cb.vectors.challenge, publicKey);
  assert.equal(blob, cb.vectors.blob);
  assert.equal(utf8Bytes(blob).length, cb.grammar.bytes);
});

test('the readings of vectors.readings: fields, the client challenge bytes and the wallet', (t) => {
  const cb = specOrSkip(t, 'challenge-blob.json');
  if (!cb) return;
  for (const r of cb.vectors.readings) {
    const reading = readChallengeText(r.text);
    assert.equal(reading.fields, r.expected.fields, r.name);
    assert.equal(utf8Bytes(reading.clientChallenge).length, r.expected.clientChallengeBytes, r.name);
    assert.equal(generateWallet(reading.clientChallenge, cb.vectors.enclaveChallenge).toLowerCase(), r.expected.wallet, r.name);
    if (reading.fields === 2) assert.equal(hex(reading.resultKey), cb.vectors.resultKey.publicKey, r.name);
  }
});

test('the blob sealed as kind 0x01: vectors.sealed envelope and line', async (t) => {
  const cb = specOrSkip(t, 'challenge-blob.json');
  if (!cb) return;
  const tz = specOrSkip(t, 'key-set.json').vectors.images.trustedzone;
  const envelope = await sealEnvelope({
    kind: KIND.challenge,
    publicKey: hexToBytes(tz.publicKey),
    keyVersion: Number(readBe(hexToBytes(tz.value), 6, 4)),
    chainId: 31337,
    pox: '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707',
    plaintext: utf8Bytes(cb.vectors.blob),
    randomness: hexToBytes(cb.vectors.sealed.randomness)
  });
  assert.equal(hex(envelope), cb.vectors.sealed.envelope);
  assert.equal(challengeLine(envelope), cb.vectors.sealed.line);
  assert.equal(cb.vectors.sealed.line.length, cb.vectors.sealed.lineChars);
});

test('a blob is made of 64 lower-case hex digits and a key of 1,216 bytes alone', (t) => {
  const cb = specOrSkip(t, 'challenge-blob.json');
  if (!cb) return;
  const key = hexToBytes(cb.vectors.resultKey.publicKey);
  assert.throws(() => challengeBlob(cb.vectors.challenge.toUpperCase(), key));
  assert.throws(() => challengeBlob(cb.vectors.challenge.slice(1), key));
  assert.throws(() => challengeBlob(cb.vectors.challenge, key.subarray(1)));
});

test('the lines a runner writes are the accepted lines of challenge-line.json', async (t) => {
  const cl = specOrSkip(t, 'challenge-line.json');
  if (!cl) return;
  for (const v of cl.accepted) {
    if (v.line) {
      assert.equal(challengeLine(hexToBytes(v.decodedHex)), v.line, v.name);
      continue;
    }
    const line = challengeLine(labelBytes('challenge-line', v.label.replace('challenge-line ', ''), v.decodedBytes));
    assert.equal(utf8Bytes(line).length, v.lineBytes, v.name);
    assert.equal(createHash('sha256').update(line, 'utf8').digest('hex'), v.lineSha256, v.name);
    await challengeLineRefs(line);
  }
  await assert.rejects(challengeLineRefs(`${'A'.repeat(cl.rule.maxBytes)}AAAA`), RangeError);
});

test('field 4 of the image string is the CID of the line: the binding vectors of challenge-binding.json', async (t) => {
  const b = specOrSkip(t, 'challenge-binding.json');
  if (!b) return;
  for (const v of b.vectors.filter((x) => x.refusal === null && x.name.startsWith('binds'))) {
    const value = v.value !== undefined ? v.value : challengeLine(labelBytes('challenge-binding', v.label.replace('challenge-binding ', ''), v.decodedBytes));
    if (v.valueSha256) assert.equal(createHash('sha256').update(value, 'utf8').digest('hex'), v.valueSha256, v.name);
    const { cid, digest } = await challengeLineRefs(value);
    assert.equal(cid, v.metadata1.split(':')[4], v.name);
    assert.match(cid, new RegExp(b.rule.cidForm), v.name);
    assert.equal(digest.length, 32, v.name);
  }
});
