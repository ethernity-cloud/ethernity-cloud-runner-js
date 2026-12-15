// The specification files of pox-smart-contract-litvm the tests read, each at
// its commit (test/helpers/litvmSpec.js): spec/MANIFEST.sha256 at that commit
// is LF-terminated sha256sum text naming each of them, and each file hashes to
// its line there; where neither a local copy nor a checkout holds the commit
// those tests skip. The local copies are ignored by git and none is tracked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { COPY_DIRS, MANIFEST, REPOSITORY, RESULT_V5_COMMIT, SPEC_COMMIT, copyPath, notHeld, specBytes, specManifest } from './helpers/litvmSpec.js';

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
// The repository's own file in a directory of local copies.
const OWN_FILES = ['test/fixtures/standInChain.js'];

const fromRoot = (file) => path.relative(REPOSITORY, file).split(path.sep).join('/');
const git = (...args) => execFileSync('git', ['-C', REPOSITORY, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

for (const [commit, files] of PINNED) {
  test(`spec/${MANIFEST} at ${commit} is LF-terminated sha256sum text naming every file read there`, (t) => {
    const entries = specManifest(commit);
    if (entries === null) {
      t.skip(notHeld(commit));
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
      t.skip(notHeld(commit));
      return;
    }
    for (const name of files) {
      assert.ok(specBytes(name, commit), `spec/${name} is not readable at ${commit}`);
    }
  });

  test(`git ignores the local copy of every file read at ${commit} and of its manifest`, () => {
    for (const name of [MANIFEST, ...files]) {
      const file = fromRoot(copyPath(name, commit));
      assert.doesNotThrow(() => git('check-ignore', '-q', '--no-index', file), `${file} is not ignored`);
    }
  });
}

test('git tracks no file in the directories of the local copies but the repository\'s own', () => {
  const tracked = git('ls-files', '--', ...Object.values(COPY_DIRS).map(fromRoot)).split('\n').filter(Boolean);
  assert.deepEqual(tracked.filter((file) => !OWN_FILES.includes(file)), []);
});
