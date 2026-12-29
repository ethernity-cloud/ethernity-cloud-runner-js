// What the package packs: package.json names its files, the modules at its
// root and the contract/ folder, and no .npmignore stands beside it; every
// module the runner loads from its main lies among them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { REPOSITORY } from './helpers/litvmSpec.js';

// The relative modules the module `file` imports, as paths of the
// repository.
const importsOf = (file) => {
  const text = readFileSync(path.join(REPOSITORY, file), 'utf8');
  const named = [...text.matchAll(/(?:from|import)\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);
  return named.map((relative) => path.posix.normalize(path.posix.join(path.posix.dirname(file), relative)));
};

test('package.json names the files it packs, the modules at its root and contract/, and no .npmignore stands: every module its main loads is among them', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPOSITORY, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.files, ['*.js', 'contract/']);
  assert.equal(existsSync(path.join(REPOSITORY, '.npmignore')), false);
  const loaded = new Set();
  const waiting = [pkg.main];
  while (waiting.length) {
    const file = waiting.pop();
    if (loaded.has(file)) continue;
    loaded.add(file);
    waiting.push(...importsOf(file));
  }
  assert.ok(loaded.size > 20, `${loaded.size} modules`);
  for (const file of loaded) {
    assert.ok(/^[^/]+\.js$/.test(file) || file.startsWith('contract/'), file);
    assert.ok(existsSync(path.join(REPOSITORY, file)), file);
  }
});
