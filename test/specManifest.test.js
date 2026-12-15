// The specification files of pox-smart-contract-litvm the tests read, each at
// its commit (testing/litvmSpec.js): spec/MANIFEST.sha256 at that commit
// is LF-terminated sha256sum text naming each of them, and each file hashes to
// its line there. Without a checkout holding the commit the tests skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LITVM_ENV, MANIFEST, RESULT_V5_COMMIT, litvmCheckout, manifestAt, specBytes } from '../testing/litvmSpec.js';

// Each commit the tests read and the files read at it.
const PINNED = [[RESULT_V5_COMMIT, ['result-v5.json']]];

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
