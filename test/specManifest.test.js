// The specification files of pox-smart-contract-litvm the tests read, at
// SPEC_COMMIT (test/helpers/litvmSpec.js): spec/MANIFEST.sha256 there is
// LF-terminated sha256sum text naming each of them, and each file hashes to
// its line there; where neither a local copy nor a checkout holds the commit
// those tests skip. A local copy of another SHA-256 throws. The local copies
// are ignored by git and none is tracked; the tests that ask git skip in a
// tree that is no git checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  COPY_ROOT, MANIFEST, REPOSITORY, SPEC_COMMIT, abiBytes, abiCopyPath, copyDir, copyPath, litvmCheckout, notHeld,
  sha256Hex, shownAt, specBytes, specManifest
} from './helpers/litvmSpec.js';

// The files the specification's README at SPEC_COMMIT gives the runners in
// its table of what each consumer copies, in the table's order.
const RUNNER_FILES = [
  'matching.md', 'matching-rank.json', 'ranking.json', 'claim-stands.json', 'result-fields.json', 'abi-selectors.json',
  'reserved-prefixes.json', 'session-rows.json', 'runner-terms.json', 'ledger.json', 'output-seal.json',
  'agent-objects.json', 'contract-blocks.json', 'challenge-line.json', 'challenge-binding.json', 'challenge-blob.json',
  'key-set.json', 'suite2-envelope.json', 'proof-tags.json', 'result-seal.json', 'execution-spec.json',
  'verdict-word.json', 'gas-table.json', 'handover.json', 'capability-record.json', 'result-v5.json', 'session-commits.json'
];
// The consumer's cell of the README's table that names the runners.
const RUNNERS_ROW = '| ethernity-cloud-runner-py, ethernity-cloud-runner-js |';

const fromRoot = (file) => path.relative(REPOSITORY, file).split(path.sep).join('/');
const git = (...args) => execFileSync('git', ['-C', REPOSITORY, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

// Skips `t` where the tree is not the top of a git checkout, or no git runs:
// what git ignores and tracks is a checkout's. True where it skipped.
const skipOffCheckout = (t) => {
  let top;
  try {
    top = git('rev-parse', '--show-toplevel').trim();
  } catch (e) {
    t.skip(e.code === 'ENOENT' ? 'no git program runs here' : `${REPOSITORY} is not the top of a git checkout`);
    return true;
  }
  if (path.resolve(top) !== path.resolve(REPOSITORY)) {
    t.skip(`${REPOSITORY} is not the top of a git checkout`);
    return true;
  }
  return false;
};

test('the runners\' files are the files the README at the commit names in the runners\' row, in its order', (t) => {
  const checkout = litvmCheckout();
  const readme = checkout ? shownAt(checkout, 'spec/README.md', SPEC_COMMIT) : null;
  if (readme === null) {
    t.skip(notHeld(SPEC_COMMIT));
    return;
  }
  const row = readme.toString('utf8').split('\n').find((line) => line.startsWith(RUNNERS_ROW));
  assert.ok(row, 'the README names no row of the runners');
  const named = [...row.slice(RUNNERS_ROW.length).matchAll(/`([a-z0-9-]+\.(?:json|md))`/g)].map((m) => m[1]);
  assert.deepEqual(RUNNER_FILES, named);
});

test(`spec/${MANIFEST} at the commit is LF-terminated sha256sum text naming every file read there`, (t) => {
  const entries = specManifest(SPEC_COMMIT);
  if (entries === null) {
    t.skip(notHeld(SPEC_COMMIT));
    return;
  }
  const names = Object.keys(entries);
  assert.deepEqual(names, [...names].sort(), 'manifest names are not in bytewise order');
  for (const name of RUNNER_FILES) {
    assert.ok(entries[name], `${name} is not in spec/${MANIFEST} at ${SPEC_COMMIT}`);
  }
});

test(`every file read at the commit hashes to its line of spec/${MANIFEST} there`, (t) => {
  if (specBytes(RUNNER_FILES[0]) === null) {
    t.skip(notHeld(SPEC_COMMIT));
    return;
  }
  for (const name of RUNNER_FILES) {
    assert.ok(specBytes(name), `spec/${name} is not readable at ${SPEC_COMMIT}`);
  }
});

test('a local copy that does not hash to its line of the manifest throws, and so does an ABI copy of another SHA-256', () => {
  const commit = `copy-check-${process.pid}`;
  const dir = copyDir(commit);
  try {
    mkdirSync(path.join(dir, 'abi'), { recursive: true });
    writeFileSync(copyPath(MANIFEST, commit), `${sha256Hex(Buffer.from('{}'))}  held.json\n`);
    writeFileSync(copyPath('held.json', commit), '{"other":1}');
    assert.throws(() => specBytes('held.json', commit), /held\.json does not hash to its line of spec\/MANIFEST\.sha256/);
    writeFileSync(abiCopyPath('Held.json', commit), '[]');
    assert.throws(() => abiBytes('Held.json', sha256Hex(Buffer.from('[1]')), commit), /Held\.json at copy-check-\d+ does not hash to/);
    assert.ok(abiBytes('Held.json', sha256Hex(Buffer.from('[]')), commit).equals(Buffer.from('[]')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('git ignores the local copy of every file read at the commit, of its manifest and of an ABI file', (t) => {
  if (skipOffCheckout(t)) return;
  for (const file of [...[MANIFEST, ...RUNNER_FILES].map((name) => copyPath(name, SPEC_COMMIT)), abiCopyPath('IPoxReader.json', SPEC_COMMIT)]) {
    assert.doesNotThrow(() => git('check-ignore', '-q', '--no-index', fromRoot(file)), `${fromRoot(file)} is not ignored`);
  }
});

test('git tracks no file in the directory of the local copies', (t) => {
  if (skipOffCheckout(t)) return;
  assert.equal(git('ls-files', '--', fromRoot(COPY_ROOT)), '');
});
