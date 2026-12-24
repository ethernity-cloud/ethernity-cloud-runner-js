// A request of suite 2 on the runner: a CID's pointer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { specOrSkip } from './helpers/litvmSpec.js';
import * as ipfs from '../ipfs.js';

test('a CID\'s pointer: kind 2 and the SHA-256 of a raw block, kind 3 of a UnixFS tree, none for another form', async (t) => {
  const b = specOrSkip(t, 'challenge-binding.json');
  if (!b) return;
  const binds = b.vectors.find((v) => v.name === 'binds');
  const pointer = ipfs.cidPointer(binds.metadata1.split(':')[4]);
  assert.equal(pointer.kind, 2);
  assert.equal(Buffer.from(pointer.digest).toString('hex'), createHash('sha256').update(binds.value, 'utf8').digest('hex'));
  const tree = ipfs.unixfsCid(new Uint8Array(ipfs.BLOCK_SIZE + 1));
  assert.equal(ipfs.cidPointer(tree).kind, 3);
  for (const v of b.vectors.filter((x) => x.refusal === 'cidForm' && x.name !== 'cidv1-dag-pb')) {
    assert.equal(ipfs.cidPointer(v.metadata1.split(':')[4]), null, v.name);
  }
});
