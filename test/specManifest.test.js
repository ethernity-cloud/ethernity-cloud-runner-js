// The specification of pox-smart-contract-litvm this repository holds.
// test/fixtures holds byte-identical copies of spec/result-v5.json and
// spec/MANIFEST.sha256 at FIXTURES_COMMIT; test/spec holds spec/MANIFEST.sha256
// at SPEC_COMMIT, the commit whose files the suite-2 tests read
// (test/helpers/litvmSpec.js). Each manifest is LF-terminated sha256sum text;
// each copy hashes to its line; each held file equals `git show
// <commit>:spec/<file>` of a reachable checkout (spec/README.md "Pinning a
// copy").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LITVM_ENV, SPEC_COMMIT, SPEC_MANIFEST, litvmCheckout, manifestEntries, sha256Hex, shownAt, specBytes } from './helpers/litvmSpec.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const MANIFEST = 'MANIFEST.sha256';
const COPIES = ['result-v5.json'];
// The commit of pox-smart-contract-litvm the copies in test/fixtures are taken from.
const FIXTURES_COMMIT = '4ec996e';
// The files of the specification the runner reads: the runners' row of
// spec/README.md's table of consumers, and the files of the suite-2 forms
// whose vectors name the runner.
const RUNNER_FILES = [
  'matching.md', 'matching-rank.json', 'ranking.json', 'claim-stands.json', 'result-fields.json', 'abi-selectors.json',
  'reserved-prefixes.json', 'session-rows.json', 'runner-terms.json', 'ledger.json', 'output-seal.json',
  'proof-tags.json', 'challenge-blob.json', 'challenge-line.json', 'challenge-binding.json', 'key-set.json',
  'suite2-envelope.json', 'result-seal.json', 'capability-record.json'
];

const fixturesManifest = () => manifestEntries(readFileSync(path.join(FIXTURES, MANIFEST), 'latin1'));
const specManifest = () => manifestEntries(readFileSync(SPEC_MANIFEST, 'latin1'));

test('the manifest is LF-terminated sha256sum text naming every copy', () => {
  const entries = fixturesManifest();
  const names = Object.keys(entries);
  assert.deepEqual(names, [...names].sort(), 'manifest names are not in bytewise order');
  for (const name of COPIES) {
    assert.ok(entries[name], `${name} is not in the manifest`);
  }
});

test('every fixture copy hashes to its manifest line', () => {
  const entries = fixturesManifest();
  for (const name of COPIES) {
    assert.equal(sha256Hex(readFileSync(path.join(FIXTURES, name))), entries[name], `${name} does not hash to the manifest`);
  }
});

test('the copies equal the litvm spec bytes at their commit when a checkout is reachable', (t) => {
  const checkout = litvmCheckout();
  if (!checkout) {
    t.skip(`no pox-smart-contract-litvm checkout (set ${LITVM_ENV})`);
    return;
  }
  for (const name of [MANIFEST, ...COPIES]) {
    const theirs = shownAt(checkout, `spec/${name}`, FIXTURES_COMMIT);
    assert.ok(theirs, `${checkout} holds no spec/${name} at ${FIXTURES_COMMIT}`);
    assert.ok(readFileSync(path.join(FIXTURES, name)).equals(theirs), `test/fixtures/${name} differs from spec/${name} at ${FIXTURES_COMMIT}`);
  }
});

test('the pinned manifest is LF-terminated sha256sum text naming every file the runner reads', () => {
  const entries = specManifest();
  const names = Object.keys(entries);
  assert.deepEqual(names, [...names].sort(), 'manifest names are not in bytewise order');
  for (const name of [...RUNNER_FILES, ...COPIES]) {
    assert.ok(entries[name], `${name} is not in test/spec/MANIFEST.sha256`);
  }
});

test('the pinned manifest and every file the runner reads equal the litvm spec at the pinned commit', (t) => {
  const checkout = litvmCheckout();
  const theirs = checkout ? shownAt(checkout, `spec/${MANIFEST}`, SPEC_COMMIT) : null;
  if (!theirs) {
    t.skip(`no pox-smart-contract-litvm checkout holding ${SPEC_COMMIT} (set ${LITVM_ENV})`);
    return;
  }
  assert.ok(readFileSync(SPEC_MANIFEST).equals(theirs), `test/spec/${MANIFEST} differs from spec/${MANIFEST} at ${SPEC_COMMIT}`);
  for (const name of RUNNER_FILES) {
    assert.ok(specBytes(name), `spec/${name} is not readable at ${SPEC_COMMIT}`);
  }
});
