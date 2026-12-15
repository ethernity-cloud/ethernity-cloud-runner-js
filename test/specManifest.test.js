// The specification files of pox-smart-contract-litvm the tests read, each at
// its commit (test/helpers/litvmSpec.js): spec/MANIFEST.sha256 at that commit
// is LF-terminated sha256sum text naming each of them, and each file hashes to
// its line there. Without a checkout holding the commit the tests skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LITVM_ENV, MANIFEST, RESULT_V5_COMMIT, SPEC_COMMIT, litvmCheckout, manifestAt, specBytes } from './helpers/litvmSpec.js';

// The files of the specification the runner reads: the runners' row of
// spec/README.md's table of consumers, and the files of the suite-2 forms
// whose vectors name the runner.
const RUNNER_FILES = [
  'matching.md', 'matching-rank.json', 'ranking.json', 'claim-stands.json', 'result-fields.json', 'abi-selectors.json',
  'reserved-prefixes.json', 'session-rows.json', 'runner-terms.json', 'ledger.json', 'output-seal.json',
  'proof-tags.json', 'challenge-blob.json', 'challenge-line.json', 'challenge-binding.json', 'key-set.json',
  'suite2-envelope.json', 'result-seal.json', 'capability-record.json'
];
// Each commit the tests read and the files read at it.
const PINNED = [[SPEC_COMMIT, RUNNER_FILES], [RESULT_V5_COMMIT, ['result-v5.json']]];

for (const [commit, files] of PINNED) {
  test(`spec/${MANIFEST} at ${commit} is LF-terminated sha256sum text naming every file read there`, (t) => {
    const checkout = litvmCheckout();
    const entries = checkout ? manifestAt(checkout, commit) : null;
    if (entries === null) {
      t.skip(`no pox-smart-contract-litvm checkout holding ${commit} (set ${LITVM_ENV})`);
      return;
    }
    const names = Object.keys(entries);
    assert.deepEqual(names, [...names].sort(), 'manifest names are not in bytewise order');
    for (const name of files) {
      assert.ok(entries[name], `${name} is not in spec/${MANIFEST} at ${commit}`);
    }
  });

  test(`every file read at ${commit} hashes to its line of spec/${MANIFEST} there`, (t) => {
    if (specBytes(files[0], commit) === null) {
      t.skip(`no pox-smart-contract-litvm checkout holding ${commit} (set ${LITVM_ENV})`);
      return;
    }
    for (const name of files) {
      assert.ok(specBytes(name, commit), `spec/${name} is not readable at ${commit}`);
    }
  });
}
