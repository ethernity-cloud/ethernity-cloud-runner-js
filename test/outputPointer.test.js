// The pointer rule of an output row's stored object against
// pox-smart-contract-litvm spec/output-seal.json vectors.pointers: the CID
// the runner computes for an object's bytes (ipfs.unixfsCid: one raw block up
// to 262,144 bytes, else the balanced UnixFS tree of 174 links a node) and
// the pointer it reads from that CID (ipfs.cidPointer), for objects of
// 262,144, 262,145 and 45,613,057 bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { specOrSkip } from './helpers/litvmSpec.js';
import { labelBytes } from './helpers/labelBytes.js';
import { cidPointer, unixfsCid } from '../ipfs.js';
import { bytesToHex } from '../suite2Crypto.js';

test('every pointer of output-seal.json vectors.pointers', { timeout: 300000 }, (t) => {
  const os = specOrSkip(t, 'output-seal.json');
  if (!os) return;
  assert.deepEqual(os.vectors.pointers.map((p) => p.name), ['one-block', 'two-leaves', 'two-levels']);
  for (const p of os.vectors.pointers) {
    const bytes = labelBytes('output-seal', p.label.replace('output-seal ', ''), p.bytes);
    assert.equal(`0x${createHash('sha256').update(bytes).digest('hex')}`, p.sha256, p.name);
    const cid = unixfsCid(bytes);
    assert.equal(cid, p.pointer.cid, p.name);
    const pointer = cidPointer(cid);
    assert.equal(pointer.kind, p.pointer.kind, p.name);
    assert.equal(`0x${bytesToHex(pointer.digest)}`, p.pointer.digest, p.name);
  }
});
