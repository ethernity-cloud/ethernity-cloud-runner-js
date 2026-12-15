// The specification of pox-smart-contract-litvm the tests read: spec/<file>
// at a named commit, read with `git show <commit>:spec/<file>` from a checkout
// of that repository (POX_SMART_CONTRACT_LITVM, else the first
// pox-smart-contract-litvm beside this repository or beside a directory above
// it), never from a checkout's working tree (spec/README.md "Pinning a
// copy"). A file read at a commit is held to its line of spec/MANIFEST.sha256
// at the same commit.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LITVM_ENV = 'POX_SMART_CONTRACT_LITVM';
// The commit of pox-smart-contract-litvm whose spec/ the suite-2 tests read.
export const SPEC_COMMIT = 'c7e8f4a9';
// The commit of pox-smart-contract-litvm whose spec/result-v5.json the result
// tests read.
export const RESULT_V5_COMMIT = '4ec996e6';
export const MANIFEST = 'MANIFEST.sha256';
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

// The entries of spec/MANIFEST.sha256 at `commit` in `checkout`, or null when
// the checkout holds no such object.
export const manifestAt = (checkout, commit) => {
  const bytes = shownAt(checkout, `spec/${MANIFEST}`, commit);
  return bytes === null ? null : manifestEntries(bytes.toString('latin1'));
};

const loaded = new Map();

// The bytes of spec/<name> at `commit`, held to its line of
// spec/MANIFEST.sha256 at that commit; null when no checkout is found or the
// checkout does not hold the commit. A file whose bytes do not hash to its
// line throws.
export const specBytes = (name, commit = SPEC_COMMIT) => {
  const key = `${commit}:${name}`;
  if (loaded.has(key)) return loaded.get(key);
  const checkout = litvmCheckout();
  const bytes = checkout ? shownAt(checkout, `spec/${name}`, commit) : null;
  if (bytes !== null) {
    const entries = manifestAt(checkout, commit);
    if (entries === null || sha256Hex(bytes) !== entries[name]) {
      throw new Error(`spec/${name} at ${commit} does not hash to its line of spec/${MANIFEST} at ${commit}`);
    }
  }
  loaded.set(key, bytes);
  return bytes;
};

// The parsed JSON of spec/<name> at `commit`, or null as specBytes.
export const specJson = (name, commit = SPEC_COMMIT) => {
  const bytes = specBytes(name, commit);
  return bytes === null ? null : JSON.parse(bytes.toString('utf8'));
};

// The parsed JSON of spec/<name> at `commit` for test context `t`, or null
// after t.skip() naming what is missing.
export const specOrSkip = (t, name, commit = SPEC_COMMIT) => {
  const json = specJson(name, commit);
  if (json === null) t.skip(`no pox-smart-contract-litvm checkout holding ${commit} (set ${LITVM_ENV})`);
  return json;
};
