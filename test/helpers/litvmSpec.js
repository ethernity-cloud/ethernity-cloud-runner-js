// The specification of pox-smart-contract-litvm the tests read: spec/<file>
// at a named commit, read with `git show <commit>:spec/<file>` from a checkout
// of that repository (POX_SMART_CONTRACT_LITVM, else the first
// pox-smart-contract-litvm beside this repository or beside a directory above
// it), never from a checkout's working tree (spec/README.md "Pinning a
// copy"). A file read at SPEC_COMMIT is held to its line of
// test/spec/MANIFEST.sha256, the manifest of that commit.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LITVM_ENV = 'POX_SMART_CONTRACT_LITVM';
// The commit of pox-smart-contract-litvm whose spec/ the suite-2 tests read.
export const SPEC_COMMIT = 'c7e8f4a9';
export const SPEC_MANIFEST = fileURLToPath(new URL('../spec/MANIFEST.sha256', import.meta.url));
const REPOSITORY = fileURLToPath(new URL('../..', import.meta.url));

export const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

// The checkout named by POX_SMART_CONTRACT_LITVM, else the first
// pox-smart-contract-litvm beside this repository or beside a directory
// above it; null when none holds a .git.
export const litvmCheckout = () => {
  const candidates = [];
  if (process.env[LITVM_ENV]) candidates.push(path.resolve(process.env[LITVM_ENV]));
  for (let dir = path.resolve(REPOSITORY); ; dir = path.dirname(dir)) {
    candidates.push(path.join(path.dirname(dir), 'pox-smart-contract-litvm'));
    if (path.dirname(dir) === dir) break;
  }
  return candidates.find((c) => existsSync(path.join(c, '.git'))) || null;
};

// The bytes of `git show <commit>:<file>` in `checkout`, or null when the
// checkout holds no such object.
export const shownAt = (checkout, file, commit) => {
  try {
    return execFileSync('git', ['-C', checkout, 'show', `${commit}:${file}`], { maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    return null;
  }
};

// The entries of a manifest in the sha256sum text format, { name: sha256 },
// with the checks of its form: LF lines, the last one ended, each line
// "<sha256>  <name>".
export const manifestEntries = (text) => {
  if (text.includes('\r')) throw new Error('the manifest holds a CR');
  if (!text.endsWith('\n')) throw new Error('the manifest does not end with LF');
  const entries = {};
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
    if (!m) throw new Error(`a manifest line is not "<sha256>  <name>": ${JSON.stringify(line)}`);
    entries[m[2]] = m[1];
  }
  return entries;
};

const loaded = new Map();

// The bytes of spec/<name> at SPEC_COMMIT, held to the manifest's line; null
// when no checkout is found or the checkout does not hold the commit. A file
// whose bytes do not hash to its line throws.
export const specBytes = (name) => {
  if (loaded.has(name)) return loaded.get(name);
  const checkout = litvmCheckout();
  const bytes = checkout ? shownAt(checkout, `spec/${name}`, SPEC_COMMIT) : null;
  if (bytes !== null) {
    const expected = manifestEntries(readFileSync(SPEC_MANIFEST, 'latin1'))[name];
    if (sha256Hex(bytes) !== expected) throw new Error(`spec/${name} at ${SPEC_COMMIT} does not hash to its line of test/spec/MANIFEST.sha256`);
  }
  loaded.set(name, bytes);
  return bytes;
};

// The parsed JSON of spec/<name> at SPEC_COMMIT, or null as specBytes.
export const specJson = (name) => {
  const bytes = specBytes(name);
  return bytes === null ? null : JSON.parse(bytes.toString('utf8'));
};

// The parsed JSON of spec/<name> at SPEC_COMMIT for test context `t`, or null
// after t.skip() naming what is missing.
export const specOrSkip = (t, name) => {
  const json = specJson(name);
  if (json === null) t.skip(`no pox-smart-contract-litvm checkout holding ${SPEC_COMMIT} (set ${LITVM_ENV})`);
  return json;
};
