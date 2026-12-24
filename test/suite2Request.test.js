// A request of suite 2 on the runner: the held cache's key of a sealed
// session input (spec/suite2-envelope.json binding.heldCache), and the reading of
// an order's result: the signer derived from the challenge the result key
// store keeps, result.txt opened with the request's result key
// (spec/result-seal.json), a result that does not open, an order under code
// 32, and a request whose key is not in the store.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import EthernityCloudRunner from '../runner.js';
import { OLDER_CALLS_ABI } from '../contract/abi/olderCallsAbi.js';
import * as ipfs from '../ipfs.js';
import { configureHeldCache } from '../heldCache.js';
import { KeyRing, MemoryResultKeyStore } from '../resultKeyStore.js';
import { bytesToHex, hexToBytes, utf8Bytes } from '../suite2Crypto.js';
import { KIND } from '../suite2Envelope.js';
import { NO_POINTER, proofKey, resultTagMessage, tag } from '../proofTags.js';

const POX = '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707';
const ACCOUNT = '0xF79648481c486406F0872401bDCfdA2d6152a6E1';
const DIGEST = new Uint8Array(32).fill(0x11);
// The challenge CID whose digest is DIGEST.
const CID = ipfs.pointerCid(2, DIGEST);

let directory = '';
// The key ring the results are opened with: the keys of ACCOUNT, not sealed.
const store = new MemoryResultKeyStore();
const ring = new KeyRing({ store, seal: 'none', account: ACCOUNT, holdsKey: true, sign: async () => { throw new Error('no signature is asked'); } });
const keep = (seed, clientChallenge) => ring.keep(CID, { seed, clientChallenge });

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

// The stored result of order 7 whose signer is the task wallet of `challenge`
// and `enclaveChallenge`, its result string of task code `code` with field 2
// `field2`, field 0 `version` and the tag under the challenge's proof key
// over no pointer, the rest after its transaction being no CID (`tagOf`
// replaces the tag).
const storedResult = async ({ challenge, enclaveChallenge, code, field2, version = 'v6t', tagOf = (tagHex) => tagHex }) => {
  const key = createHash('sha256').update(createHash('sha256').update(challenge + enclaveChallenge).digest('hex')).digest('hex');
  const wallet = new ethers.Wallet(`0x${key}`);
  const body = [version, String(code), field2, enclaveChallenge, ...Array(16).fill('0')].join(':');
  const order = { chainId: 31337n, pox: POX, orderId: 7, taskWallet: wallet.address };
  const tagHex = bytesToHex(await tag(await proofKey(challenge), await resultTagMessage(order, utf8Bytes(body), NO_POINTER)));
  const result = `${body}:${tagOf(tagHex)}`;
  const iface = new ethers.Interface(OLDER_CALLS_ABI);
  const tx = await wallet.signTransaction({
    to: POX, chainId: 31337, nonce: 0, gasLimit: 1000000, gasPrice: 1000000, data: iface.encodeFunctionData('_addResultToOrder', [7, result])
  });
  return `v3:${tx}:bafkreiresultfile`;
};

// A runner reading the result of order 7 on chain 31337 at POX, the result
// file `resultTxt`; `reads` records the files read.
const resultRunner = (stored, resultTxt, reads) => {
  const runner = new EthernityCloudRunner('LOCAL');
  runner.dispatchECEvent = () => {};
  const record = {
    ...runner.newRecord(),
    orderId: 7,
    chainId: 31337n,
    pox: POX,
    account: ACCOUNT,
    challenge: { line: null, cid: CID, digest: DIGEST },
    resultDeadline: Date.now() - 1,
    poxContract: {
      deployment: { pox: POX, token: '0x0000000000000000000000000000000000000002' },
      getContract: () => ({ _getResultFromOrder: async () => stored })
    }
  };
  runner.readResultFile = async (r, cid) => {
    reads.push(cid);
    return resultTxt;
  };
  runner.keyRing = async () => ring;
  return { getResultFromOrder: () => runner.getResultFromOrder(record) };
};

test('the result of a suite-2 order opens with the result key of its request: result-seal.json hello', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const cb = specOrSkip(t, 'challenge-blob.json');
  await keep(hexToBytes(cb.vectors.resultKey.seed), cb.vectors.challenge);
  const stored = await storedResult({ challenge: cb.vectors.challenge, enclaveChallenge: cb.vectors.enclaveChallenge, code: 0, field2: rs.vectors.hello.field2 });

  const reads = [];
  const got = await resultRunner(stored, rs.vectors.hello.resultTxt, reads).getResultFromOrder();
  assert.equal(got.success, true, got.message);
  assert.equal(got.result, rs.vectors.hello.result);
  assert.deepEqual(reads, ['bafkreiresultfile']);

  const other = await resultRunner(stored, rs.vectors.empty.resultTxt, []).getResultFromOrder();
  assert.deepEqual(other, { success: false, message: 'The result does not open (checksum).' });

  const flipped = `${rs.vectors.hello.resultTxt.slice(0, -2)}${rs.vectors.hello.resultTxt.endsWith('00') ? '01' : '00'}`;
  const tampered = await resultRunner(stored, flipped, []).getResultFromOrder();
  assert.equal(tampered.success, false);
  assert.equal(tampered.operatorFault, undefined);
  assert.match(tampered.message, /does not open \(aead\)/);
  await store.delete(CID);
});

test('a result whose tag or form fails is refused as a failed signer check is, and its file is not read', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const cb = specOrSkip(t, 'challenge-blob.json');
  await keep(hexToBytes(cb.vectors.resultKey.seed), cb.vectors.challenge);
  const base = { challenge: cb.vectors.challenge, enclaveChallenge: cb.vectors.enclaveChallenge, code: 0, field2: rs.vectors.hello.field2 };
  const cases = [
    [await storedResult({ ...base, tagOf: (h) => `${h.slice(0, -1)}${h.endsWith('0') ? '1' : '0'}` }), /tag does not verify/],
    [await storedResult({ ...base, tagOf: (h) => h.toUpperCase() }), /form is not that of suite 2/],
    [await storedResult({ ...base, version: 'v6' }), /form is not that of suite 2/]
  ];
  for (const [stored, message] of cases) {
    const reads = [];
    const got = await resultRunner(stored, rs.vectors.hello.resultTxt, reads).getResultFromOrder();
    assert.equal(got.success, false);
    assert.equal(got.operatorFault, true);
    assert.match(got.message, message);
    assert.deepEqual(reads, []);
  }
  await store.delete(CID);
});

test('an order under code 32 is the request\'s defect: no result file is read and nothing is resubmitted', async (t) => {
  const cb = specOrSkip(t, 'challenge-blob.json');
  if (!cb) return;
  await keep(hexToBytes(cb.vectors.resultKey.seed), cb.vectors.challenge);
  const stored = await storedResult({ challenge: cb.vectors.challenge, enclaveChallenge: cb.vectors.enclaveChallenge, code: 32, field2: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' });
  const reads = [];
  const got = await resultRunner(stored, '', reads).getResultFromOrder();
  assert.equal(got.success, false);
  assert.equal(got.operatorFault, undefined);
  assert.match(got.message, /CONFIG_ERROR \(32\)/);
  assert.deepEqual(reads, []);
  await store.delete(CID);
});

test('a request whose result key is not in the store reads no result', async (t) => {
  const cb = specOrSkip(t, 'challenge-blob.json');
  if (!cb) return;
  const stored = await storedResult({ challenge: cb.vectors.challenge, enclaveChallenge: cb.vectors.enclaveChallenge, code: 0, field2: '00' });
  const reads = [];
  const got = await resultRunner(stored, '', reads).getResultFromOrder();
  assert.equal(got.success, false);
  assert.match(got.message, /result key of this request is not in the result key store/);
  assert.deepEqual(reads, []);
});
