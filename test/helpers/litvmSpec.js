// The specification of pox-smart-contract-litvm the tests read: spec/<file>
// at a named commit. A file is read from its local copy in the directory of
// its commit (copyDir), else with `git show <commit>:spec/<file>` from a
// checkout of that repository (POX_SMART_CONTRACT_LITVM, else the first
// pox-smart-contract-litvm beside this repository or beside a directory above
// it), never from a checkout's working tree (spec/README.md "Pinning a
// copy"), and then written to its local copy. A file is held to its line of
// spec/MANIFEST.sha256 at the same commit, read the same way; a file that
// does not hash to its line throws. An ABI file of the same commit,
// abi/<file>, is read the same way from the abi/ folder of the commit's
// directory and held to the SHA-256 its test names (abiOrSkip). The local
// copies are ignored by git (.gitignore) and never committed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LITVM_ENV = 'POX_SMART_CONTRACT_LITVM';
// The commit of pox-smart-contract-litvm whose spec/ and abi/ the tests read:
// the specification of the PoX 2.0 release.
export const SPEC_COMMIT = '8c985f84';
export const MANIFEST = 'MANIFEST.sha256';
export const REPOSITORY = fileURLToPath(new URL('../..', import.meta.url));
// The directory under which each commit's local copies stand, one folder a
// commit.
export const COPY_ROOT = fileURLToPath(new URL('../spec/', import.meta.url));

export const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

// The directory of the local copies of `commit`'s spec/ files; its abi/
// folder holds the copies of the commit's ABI files.
export const copyDir = (commit) => path.join(COPY_ROOT, commit);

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

// The path of the local copy of spec/<name> at `commit`.
export const copyPath = (name, commit) => path.join(copyDir(commit), name);

// The path of the local copy of abi/<name> at `commit`.
export const abiCopyPath = (name, commit) => path.join(copyDir(commit), 'abi', name);

// `<folder>/<name>` at `commit` as { bytes, file, local }: its local copy at
// `file`, else the checkout's; null where neither holds it.
const found = (folder, name, commit, file) => {
  if (existsSync(file)) return { bytes: readFileSync(file), file, local: true };
  const checkout = litvmCheckout();
  const bytes = checkout ? shownAt(checkout, `${folder}/${name}`, commit) : null;
  return bytes === null ? null : { bytes, file, local: false };
};

// Writes the bytes the checkout answered to their local copy, through a file
// of this process renamed into place, so that a test process running beside
// this one reads either no copy or the whole of it.
const keep = ({ bytes, file, local }) => {
  if (local) return;
  mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  writeFileSync(part, bytes);
  try {
    renameSync(part, file);
  } catch (e) {
    rmSync(part, { force: true });
    if (!existsSync(file)) throw e;
  }
};

const manifests = new Map();

// The entries of spec/MANIFEST.sha256 at `commit`, its local copy else the
// checkout's (then written to the local copy); null where neither holds it.
export const specManifest = (commit) => {
  if (manifests.has(commit)) return manifests.get(commit);
  const manifest = found('spec', MANIFEST, commit, copyPath(MANIFEST, commit));
  const entries = manifest === null ? null : manifestEntries(manifest.bytes.toString('latin1'));
  if (manifest !== null) keep(manifest);
  manifests.set(commit, entries);
  return entries;
};

const loaded = new Map();

// The bytes of spec/<name> at `commit`, its local copy else the checkout's
// (then written to the local copy), held to its line of spec/MANIFEST.sha256
// at that commit; null where neither holds it. Bytes that do not hash to
// their line throw.
export const specBytes = (name, commit = SPEC_COMMIT) => {
  const key = `${commit}:${name}`;
  if (loaded.has(key)) return loaded.get(key);
  const file = found('spec', name, commit, copyPath(name, commit));
  if (file !== null) {
    const entries = specManifest(commit);
    if (entries === null || sha256Hex(file.bytes) !== entries[name]) {
      throw new Error(`${file.local ? file.file : `spec/${name}`} does not hash to its line of spec/${MANIFEST} at ${commit}`);
    }
    keep(file);
  }
  const bytes = file === null ? null : file.bytes;
  loaded.set(key, bytes);
  return bytes;
};

// The parsed JSON of spec/<name> at `commit`, or null as specBytes.
export const specJson = (name, commit = SPEC_COMMIT) => {
  const bytes = specBytes(name, commit);
  return bytes === null ? null : JSON.parse(bytes.toString('utf8'));
};

// The skip reason of a test that reads spec/ at `commit` where neither a
// local copy nor a checkout holds it.
export const notHeld = (commit) => `no local copy and no pox-smart-contract-litvm checkout holding ${commit} (set ${LITVM_ENV})`;

// The parsed JSON of spec/<name> at `commit` for test context `t`, or null
// after t.skip() naming what is missing.
export const specOrSkip = (t, name, commit = SPEC_COMMIT) => {
  const json = specJson(name, commit);
  if (json === null) t.skip(notHeld(commit));
  return json;
};

// The bytes of abi/<name> at `commit`, its local copy else the checkout's
// (then written to the local copy), held to `sha256`; null where neither
// holds it. Bytes of another SHA-256 throw.
export const abiBytes = (name, sha256, commit = SPEC_COMMIT) => {
  const file = found('abi', name, commit, abiCopyPath(name, commit));
  if (file === null) return null;
  if (sha256Hex(file.bytes) !== sha256) {
    throw new Error(`${file.local ? file.file : `abi/${name}`} at ${commit} does not hash to ${sha256}`);
  }
  keep(file);
  return file.bytes;
};

// The parsed JSON of abi/<name> at `commit` for test context `t`, held to
// `sha256`, or null after t.skip() naming what is missing.
export const abiOrSkip = (t, name, sha256, commit = SPEC_COMMIT) => {
  const bytes = abiBytes(name, sha256, commit);
  if (bytes === null) {
    t.skip(notHeld(commit));
    return null;
  }
  return JSON.parse(bytes.toString('utf8'));
};
