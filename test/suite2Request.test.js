// A request of suite 2 on the runner: the held cache's key of a sealed
// session input (spec/suite2-envelope.json binding.heldCache), and a CID's
// pointer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { specOrSkip } from './helpers/litvmSpec.js';
import EthernityCloudRunner from '../runner.js';
import * as ipfs from '../ipfs.js';
import { configureHeldCache } from '../heldCache.js';
import { hexToBytes } from '../suite2Crypto.js';
import { KIND } from '../suite2Envelope.js';

const POX = '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707';
const ACCOUNT = '0xF79648481c486406F0872401bDCfdA2d6152a6E1';
const DIGEST = new Uint8Array(32).fill(0x11);

let directory = '';

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'etny-held-'));
  configureHeldCache({ directory });
});

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

// The record of a session's request through `storage`: ACCOUNT on chain
// 31337 at POX, its challenge DIGEST's, its trustedzone's key key-set.json's;
// `binding` replaces any of them.
const sessionRecord = (ks, storage, binding = {}) => ({
  storage,
  account: ACCOUNT,
  chainId: 31337n,
  pox: POX,
  challenge: { digest: DIGEST },
  trustedZone: { keySet: { publicKey: hexToBytes(ks.vectors.images.trustedzone.publicKey), keyVersion: 1 } },
  ...binding
});

test('a held session input is kept under the account, the chain, the PoX, the challenge and the order of its request', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const storage = new ipfs.Storage();
  storage.initializeIntake('bloxberg_testnet', 'https://intake.invalid', 64);
  const runner = new EthernityCloudRunner('LOCAL');
  runner.dispatchECEvent = () => {};
  const record = sessionRecord(ks, storage);
  const input = 'x'.repeat(100);
  const first = await runner._sealArtefact(record, input, KIND.sessionInput, 7).catch((e) => e);
  assert.ok(first instanceof ipfs.StorageLimitError);
  const key = runner.heldKey(record, input, KIND.sessionInput, 7);
  assert.equal((await storage.heldEntry(key)).cid, first.cid);
  const again = await runner._sealArtefact(record, input, KIND.sessionInput, 7).catch((e) => e);
  assert.equal(again.cid, first.cid, 'the same request finds the held envelope');

  for (const binding of [{ account: `0x${'51'.repeat(20)}` }, { chainId: 31338n }, { pox: '0x0000000000000000000000000000000000000001' }]) {
    const other = sessionRecord(ks, storage, binding);
    assert.notEqual(runner.heldKey(other, input, KIND.sessionInput, 7), key);
    assert.equal(await storage.heldEntry(runner.heldKey(other, input, KIND.sessionInput, 7)), null);
  }
  assert.notEqual(runner.heldKey(record, input, KIND.sessionInput, 8), key);

  const another = sessionRecord(ks, storage, { challenge: { digest: new Uint8Array(32).fill(0x22) } });
  assert.equal(await storage.heldEntry(runner.heldKey(another, input, KIND.sessionInput, 7)), null);
  const sealedAgain = await runner._sealArtefact(another, input, KIND.sessionInput, 7).catch((e) => e);
  assert.ok(sealedAgain instanceof ipfs.StorageLimitError);
  assert.notEqual(sealedAgain.cid, first.cid, 'a request with another challenge seals the input again');
});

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
