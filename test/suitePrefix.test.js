// The suite prefix of a request's strings against pox-smart-contract-litvm
// spec/reserved-prefixes.json suitePrefix: every vector read by the runner's
// rule, and the runner's strings, which name suite 2 in the payload and the
// input string and a session in the input string alone, read as the
// agreements the PoX takes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import { ZERO_CHECKSUM } from '../enums.js';
import { sha256 } from '../crypto.js';
import { RESERVED_PREFIXES, imageString, inputString, payloadString, readSuitePrefix, reservedPrefix } from '../suitePrefix.js';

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

test('each string of reserved-prefixes.json requestStrings is the string the runner writes from its values', (t) => {
  const rp = specOrSkip(t, 'reserved-prefixes.json');
  if (!rp) return;
  const { image, vectors } = rp.requestStrings;
  const [, tree, zone, compose, challenge] = image.vector.split(':');
  assert.equal(imageString(tree, zone, compose, challenge), image.vector);
  assert.equal(image.vector.split(':').length, image.fields.length);
  assert.equal(vectors.length, 4);
  for (const v of vectors) {
    if (v.plaintext !== null) assert.equal(sha256(v.plaintext), v.checksum, v.name);
    else assert.equal(v.checksum, ZERO_CHECKSUM, v.name);
    const written = v.kind === 'payload' ? payloadString(v.cid, v.checksum) : inputString({ cid: v.cid, checksum: v.checksum, session: v.name === 'session' });
    assert.equal(written, v.string, v.name);
  }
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
  assert.deepEqual(readSuitePrefix(inputString({ checksum: ZERO_CHECKSUM })), { suite: 2, session: false });
  assert.deepEqual(readSuitePrefix(inputString({ checksum: ZERO_CHECKSUM, session: true })), { suite: 2, session: true });
  assert.equal(inputString({ checksum: ZERO_CHECKSUM, session: true }), `v4s::${ZERO_CHECKSUM}`);
});
