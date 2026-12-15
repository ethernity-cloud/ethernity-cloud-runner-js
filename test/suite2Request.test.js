// A request of suite 2 on the runner: the held cache's key of a sealed
// artefact (spec/suite2-envelope.json binding.heldCache), and the reading of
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
import contractBloxberg from '../contract/abi/etnyAbi.js';
import * as ipfs from '../ipfs.js';
import { configureHeldCache } from '../heldCache.js';
import { MemoryResultKeyStore, configureResultKeyStore, resultKeyName } from '../resultKeyStore.js';
import { bytesToHex, hexToBytes } from '../suite2Crypto.js';
import { KIND } from '../suite2Envelope.js';
import { proofKey, resultTagMessage, tag } from '../proofTags.js';

const POX = '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707';
const ACCOUNT = '0xF79648481c486406F0872401bDCfdA2d6152a6E1';
const DIGEST = new Uint8Array(32).fill(0x11);

let directory = '';
const keys = new MemoryResultKeyStore();

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'etny-held-'));
  configureHeldCache({ directory });
  configureResultKeyStore({ store: keys });
});

after(async () => {
  configureResultKeyStore();
  await rm(directory, { recursive: true, force: true });
});

const requestRunner = (ks) => {
  const runner = new EthernityCloudRunner('LOCAL');
  runner.dispatchECEvent = () => {};
  runner.enclaveKeySet = { publicKey: hexToBytes(ks.vectors.images.trustedzone.publicKey), keyVersion: 1 };
  runner.binding = { chainId: 31337n, pox: POX, account: ACCOUNT };
  runner.challengeDigest = DIGEST;
  return runner;
};

test('a held artefact is kept under the account, the chain, the PoX, the challenge and the kind of its request', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  ipfs.initializeIntake('bloxberg_testnet', 'https://intake.invalid', 64);
  const runner = requestRunner(ks);
  const code = 'x'.repeat(100);
  const first = await runner._sealArtefact(code, KIND.payload).catch((e) => e);
  assert.ok(first instanceof ipfs.StorageLimitError);
  const key = runner.heldKey(code, KIND.payload, 0);
  assert.equal((await ipfs.heldEntry(key)).cid, first.cid);
  const again = await runner._sealArtefact(code, KIND.payload).catch((e) => e);
  assert.equal(again.cid, first.cid, 'the same request finds the held envelope');

  const variants = [
    { ...runner.binding, account: '0x510f017dc2cb2a0897dd59440db768dcae37c0c1' },
    { ...runner.binding, chainId: 31338n },
    { ...runner.binding, pox: '0x0000000000000000000000000000000000000001' }
  ];
  for (const binding of variants) {
    const other = requestRunner(ks);
    other.binding = binding;
    assert.notEqual(other.heldKey(code, KIND.payload, 0), key);
    assert.equal(await ipfs.heldEntry(other.heldKey(code, KIND.payload, 0)), null);
  }
  assert.notEqual(runner.heldKey(code, KIND.input, 0), key);
  assert.notEqual(runner.heldKey(code, KIND.sessionInput, 7), runner.heldKey(code, KIND.sessionInput, 8));

  const another = requestRunner(ks);
  another.challengeDigest = new Uint8Array(32).fill(0x22);
  assert.equal(await ipfs.heldEntry(another.heldKey(code, KIND.payload, 0)), null);
  const sealedAgain = await another._sealArtefact(code, KIND.payload).catch((e) => e);
  assert.ok(sealedAgain instanceof ipfs.StorageLimitError);
  assert.notEqual(sealedAgain.cid, first.cid, 'a request with another challenge seals the plaintext again');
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
// (`tagOf` replaces it).
const storedResult = async ({ challenge, enclaveChallenge, code, field2, version = 'v6t', tagOf = (tagHex) => tagHex }) => {
  const key = createHash('sha256').update(createHash('sha256').update(challenge + enclaveChallenge).digest('hex')).digest('hex');
  const wallet = new ethers.Wallet(`0x${key}`);
  const body = [version, String(code), field2, enclaveChallenge, ...Array(16).fill('0')].join(':');
  const order = { chainId: 31337n, pox: POX, orderId: 7, taskWallet: wallet.address };
  const tagHex = bytesToHex(await tag(await proofKey(challenge), await resultTagMessage(order, body)));
  const result = `${body}:${tagOf(tagHex)}`;
  const iface = new ethers.Interface(contractBloxberg.abi);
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
  runner.orderId = 7;
  runner.protocolAbi = contractBloxberg.abi;
  runner.binding = { chainId: 31337n, pox: POX, account: ACCOUNT };
  runner.challengeDigest = DIGEST;
  runner.resultDeadline = Date.now() - 1;
  runner.tokenContract = { contractAddress: () => '0x0000000000000000000000000000000000000002' };
  runner.protocolContract = {
    getResultFromOrder: async () => stored,
    getContract: () => ({ target: POX }),
    getProvider: () => ({ getNetwork: async () => ({ chainId: 31337n }) })
  };
  runner.readResultFile = async (cid) => {
    reads.push(cid);
    return resultTxt;
  };
  return runner;
};

test('the result of a suite-2 order opens with the result key of its request: result-seal.json hello', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const cb = specOrSkip(t, 'challenge-blob.json');
  const entry = { seed: hexToBytes(cb.vectors.resultKey.seed), challenge: cb.vectors.challenge };
  await keys.put(resultKeyName({ chainId: 31337n, pox: POX, challengeDigest: DIGEST }), entry);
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
  await keys.delete(resultKeyName({ chainId: 31337n, pox: POX, challengeDigest: DIGEST }));
});

test('a result whose tag or form fails is refused as a failed signer check is, and its file is not read', async (t) => {
  const rs = specOrSkip(t, 'result-seal.json');
  if (!rs) return;
  const cb = specOrSkip(t, 'challenge-blob.json');
  await keys.put(resultKeyName({ chainId: 31337n, pox: POX, challengeDigest: DIGEST }), { seed: hexToBytes(cb.vectors.resultKey.seed), challenge: cb.vectors.challenge });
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
  await keys.delete(resultKeyName({ chainId: 31337n, pox: POX, challengeDigest: DIGEST }));
});

test('an order under code 32 is the request\'s defect: no result file is read and nothing is resubmitted', async (t) => {
  const cb = specOrSkip(t, 'challenge-blob.json');
  if (!cb) return;
  await keys.put(resultKeyName({ chainId: 31337n, pox: POX, challengeDigest: DIGEST }), { seed: hexToBytes(cb.vectors.resultKey.seed), challenge: cb.vectors.challenge });
  const stored = await storedResult({ challenge: cb.vectors.challenge, enclaveChallenge: cb.vectors.enclaveChallenge, code: 32, field2: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' });
  const reads = [];
  const got = await resultRunner(stored, '', reads).getResultFromOrder();
  assert.equal(got.success, false);
  assert.equal(got.operatorFault, undefined);
  assert.match(got.message, /CONFIG_ERROR \(32\)/);
  assert.deepEqual(reads, []);
  await keys.delete(resultKeyName({ chainId: 31337n, pox: POX, challengeDigest: DIGEST }));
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
