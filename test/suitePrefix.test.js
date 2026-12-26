// The suite prefix of a request's strings against pox-smart-contract-litvm
// spec/reserved-prefixes.json suitePrefix: every vector read by the runner's
// rule, and the runner's strings, which name suite 2 in the payload and the
// input string and a session in the input string alone, read as the
// agreements the PoX takes; requestStrings: each vector's string the one the
// runner writes from its plaintext under the vectors' client challenge, and
// the cases of a checksum of another rule refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import EthernityCloudRunner from '../runner.js';
import { sha256 } from '../crypto.js';
import { KIND } from '../suite2Envelope.js';
import { RESERVED_PREFIXES, imageString, inputString, payloadString, readSuitePrefix, reservedPrefix } from '../suitePrefix.js';

// A checksum's place in a string, 64 hex digits, where its value is not read.
const FILLER = 'ab'.repeat(32);

// The string the runner writes of a requestStrings vector `v` (its payload
// string, else its input string) over a record that holds the client
// challenge `challenge`, its sealed file named by the vector's CID:
// [the string, the plaintexts and kinds sealed].
const written = async (v, challenge) => {
  const runner = new EthernityCloudRunner('LOCAL');
  const sealed = [];
  runner.sealRequestFile = async (record, plaintext, kind) => {
    sealed.push([plaintext, kind]);
    return v.cid;
  };
  const record = { ...runner.newRecord({ inputData: v.kind === 'input' ? v.plaintext : null, session: v.name === 'session' }), clientChallenge: challenge };
  const string = v.kind === 'payload' ? await runner.getV3CodeMetadata(record, v.plaintext) : await runner.getV3InputMedata(record);
  return [string, sealed];
};

test('every vector of reserved-prefixes.json suitePrefix.vectors reads to its suite and session', (t) => {
  const rp = specOrSkip(t, 'reserved-prefixes.json');
  if (!rp) return;
  assert.equal(rp.suitePrefix.vectors.length, 20);
  for (const v of rp.suitePrefix.vectors) {
    assert.deepEqual(readSuitePrefix(v.text), { suite: v.suite, session: v.session }, v.name);
  }
});

test('the runner\'s strings are the pairs of suite 2 the PoX takes: plain-suite-2 and session-suite-2 of suitePrefix.agreements', (t) => {
  const rp = specOrSkip(t, 'reserved-prefixes.json');
  if (!rp) return;
  const byName = Object.fromEntries(rp.suitePrefix.agreements.map((a) => [a.name, a]));
  const pairs = {
    'plain-suite-2': [payloadString('bafkreicode', '00'), inputString({ cid: 'bafkreiinput', checksum: '00' })],
    'session-suite-2': [payloadString('bafkreicode', '00'), inputString({ checksum: '00', session: true })]
  };
  for (const [name, [payload, input]] of Object.entries(pairs)) {
    const a = byName[name];
    assert.equal(payload, a.payload, name);
    assert.equal(input, a.input, name);
    assert.equal(readSuitePrefix(payload).suite, a.payloadSuite, name);
    assert.equal(readSuitePrefix(input).suite, a.inputSuite, name);
    assert.equal(a.pox, 'taken', name);
    assert.equal(a.trustedzone, null, name);
  }
});

test('each string of reserved-prefixes.json requestStrings is the string the runner writes from its plaintext under the vectors\' challenge', async (t) => {
  const rp = specOrSkip(t, 'reserved-prefixes.json');
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!rp || !pt) return;
  const { image, vectors } = rp.requestStrings;
  const [, tree, zone, compose, challenge] = image.vector.split(':');
  assert.equal(imageString(tree, zone, compose, challenge), image.vector);
  assert.equal(image.vector.split(':').length, image.fields.length);
  assert.deepEqual(vectors.map((v) => v.name), ['payload', 'input', 'no-input', 'session']);
  for (const v of vectors) {
    const [string, sealed] = await written(v, pt.vectors.proofKey.challenge);
    assert.equal(string, v.string, v.name);
    assert.equal(string.split(':')[2], v.checksum, v.name);
    assert.deepEqual(sealed, v.plaintext === null ? [] : [[v.plaintext, v.kind === 'payload' ? KIND.payload : KIND.input]], v.name);
  }
  const byName = Object.fromEntries(vectors.map((v) => [v.name, v]));
  assert.equal(byName['no-input'].string, `v4::${byName['no-input'].checksum}`);
  assert.equal(byName.session.string, `v4s::${byName['no-input'].checksum}`);
});

test('the cases of a checksum of another rule end the order: a payload string over the SHA-256 of its plaintext under 6, an input string over the SHA-256 of the empty string under 7', async (t) => {
  const rp = specOrSkip(t, 'reserved-prefixes.json');
  const pt = specOrSkip(t, 'proof-tags.json');
  if (!rp || !pt) return;
  const { cases, vectors } = rp.requestStrings;
  assert.equal(cases.cases.length, 14);
  const byName = Object.fromEntries(cases.cases.map((c) => [c.name, c]));
  const challenge = pt.vectors.proofKey.challenge;
  const payload = byName['payload-sha256-of-its-plaintext'];
  const [payloadWritten] = await written(vectors[0], challenge);
  assert.notEqual(payload.payload, payloadWritten);
  assert.equal(payload.payload, payloadString(vectors[0].cid, sha256(vectors[0].plaintext, true)));
  assert.deepEqual(payload.ends, { code: 6, text: 'PAYLOAD CHECKSUM DOESN\'T MATCH' });
  const input = byName['input-sha256-of-the-empty-string'];
  const [inputWritten] = await written(vectors.find((v) => v.name === 'no-input'), challenge);
  assert.notEqual(input.input, inputWritten);
  assert.equal(input.input, inputString({ checksum: sha256('', true) }));
  assert.deepEqual(input.ends, { code: 7, text: 'INPUT CHECKSUM DOESN\'T MATCH' });
});

test('the reserved prefixes are the file\'s, and data is refused where its first bytes are one of them', (t) => {
  const rp = specOrSkip(t, 'reserved-prefixes.json');
  if (!rp) return;
  assert.deepEqual(RESERVED_PREFIXES, rp.prefixes.map((p) => p.prefix));
  // Each byte as one character: the prefixes are ASCII, so a prefix of the
  // text is a prefix of the bytes.
  for (const v of rp.vectors) assert.equal(reservedPrefix(Buffer.from(v.dataHex, 'hex').toString('latin1')), v.reserved, v.name);
});

test('a request without an input dataset names suite 2 and no session; a session request names both', () => {
  assert.deepEqual(readSuitePrefix(inputString({ checksum: FILLER })), { suite: 2, session: false });
  assert.deepEqual(readSuitePrefix(inputString({ checksum: FILLER, session: true })), { suite: 2, session: true });
  assert.equal(inputString({ checksum: FILLER, session: true }), `v4s::${FILLER}`);
});
