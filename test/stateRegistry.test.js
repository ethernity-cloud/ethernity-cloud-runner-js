// The state registry of the runner's PoX against pox-smart-contract-litvm
// spec/ at SPEC_COMMIT (session-rows.json pointerKinds, session-commits.json
// objects.cid and idempotency, challenge-binding.json rule.cidForm): a state
// pointer's CID both ways over the three kinds, a text of another spelling
// refused; then, over the stand-in chain with the release's contracts
// (runnerWorld.js), the registry the PoX names read on the runner's provider
// at one block, the head read first: a state as its version, CID and block, a
// key never committed, the next idempotency number, a block a replica does
// not hold asked again, the commits of a key read back block by block, the
// wait for a version on the runner's clock, a PoX that names no registry, a
// caller's registry address, LOCAL mode and a key that is no string.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { NAMED, POX, runnerWorld } from './helpers/runnerWorld.js';
import { stateCommit, stateRegistryModel } from './helpers/poxModels.js';
import { Revert } from './helpers/chainStandIn.js';
import { at } from './helpers/orderWorld.js';
import { cidPointer, cidv1Raw, stateCid, statePointer } from '../ipfs.js';
import { NO_STATE_REGISTRY, NoStateRegistry, StateRegistry, keyHash } from '../stateRegistry.js';
import { AT_BLOCK_RETRY_SECONDS, NotHeld, challengeOf } from '../chainReads.js';
import { ECError, ECLog } from '../enums.js';
import { utf8Bytes } from '../suite2Crypto.js';
import EthernityCloudRunner from '../runner.js';

// The ESR wallet of the states of these tests.
const ESR = ethers.getAddress(`0x${'5e'.repeat(20)}`);
const cidOf = (text) => cidv1Raw(utf8Bytes(text));

// The registry's commits of `cids` under `key` of ESR in the registry
// `registry` (the world's where none is given), a block each.
const commit = (w, key, cids, registry = w.stateRegistry) => {
  for (const cid of cids) {
    w.chain.actions.push((ctx) => stateCommit(registry, ESR, key, cid, ctx));
    w.chain.mine();
  }
};

// The calls of `view` of `model` the chain answers, counted in `counts[view]`.
const counted = (model, view, counts) => {
  const read = model.views[view];
  counts[view] = 0;
  model.views[view] = (...args) => {
    counts[view] += 1;
    return read(...args);
  };
};

// ---- the pointer of a state ----

test('each record\'s cid and each case\'s pointer of objects.cid are read both ways over the three kinds', (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  const sc = specOrSkip(t, 'session-commits.json');
  if (!sr || !sc) return;
  assert.deepEqual(sr.pointerKinds.table, { cidv0: 1, cidv1Raw: 2, cidv1DagPb: 3 });
  const kinds = new Set();
  const { cases } = sc.objects.cid;
  assert.equal(cases.length, 4);
  for (const c of cases) {
    for (const cid of [c.record.cid, c.pointer]) {
      const { kind, digest } = statePointer(cid);
      assert.equal(digest.length, 32, c.name);
      assert.equal(stateCid(kind, digest), cid, c.name);
      kinds.add(kind);
    }
    assert.equal(statePointer(c.pointer).kind, c.pointerKind, c.name);
  }
  assert.deepEqual([...kinds].sort(), [1, 2, 3]);
  const underKind1 = cases.find((c) => c.name === 'the-right-bytes-under-kind-1');
  assert.equal(statePointer(underKind1.record.cid).kind, 1);
  assert.equal(cidPointer(underKind1.record.cid), null);
  const { digest } = statePointer(cidOf('balance-v8'));
  assert.deepEqual(statePointer(stateCid(1, digest)), { kind: 1, digest });
  assert.ok(stateCid(3, digest).startsWith('bafybei'));
  for (const [kind, bytes] of [[0, digest], [4, digest], [2, digest.slice(1)]]) assert.equal(stateCid(kind, bytes), null, String(kind));
});

test('a text of another spelling, in upper case or with padding names no pointer', (t) => {
  const cb = specOrSkip(t, 'challenge-binding.json');
  if (!cb) return;
  const named = (name) => challengeOf(cb.vectors.find((v) => v.name === name).metadata1);
  const [upper, another] = [named('upper-case'), named('another-spelling')];
  const canonical = upper.toLowerCase();
  assert.equal(statePointer(canonical).kind, 2);
  assert.equal(new RegExp(cb.rule.cidForm).test(canonical), true);
  const v0 = stateCid(1, statePointer(canonical).digest);
  for (const text of [upper, another, `${canonical}======`, canonical.slice(0, -1), `B${canonical.slice(1)}`, `${v0.slice(0, -1)}0`, v0.slice(0, -1),
    `z${v0}`, `b${'a'.repeat(58)}`, null, 7, [canonical]]) {
    assert.equal(statePointer(text), null, String(text));
  }
});

// ---- the registry of the PoX ----

test('the registry is the PoX\'s, and a state is read at the head as its pointer', async () => {
  const w = runnerWorld();
  const first = cidOf('counter 1');
  commit(w, 'counter', [first]);
  const committed = w.chain.head;
  w.chain.mine(2);
  assert.deepEqual(await w.runner.esrVersion({ key: 'counter', enclaveWallet: ESR }), { wallet: ESR, version: 1, cid: first, committedBlock: committed });
  assert.deepEqual(w.stateRegistry.state.entries[`${ESR.toLowerCase()}|${keyHash('counter')}`].slice(2), [1, committed]);
  assert.equal(keyHash('counter'), ethers.keccak256(utf8Bytes('counter')));
  // The PoX links another registry: the states are read there.
  const linked = ethers.getAddress(`0x${'5a'.repeat(20)}`);
  const other = w.chain.deploy(linked, stateRegistryModel(linked));
  const v0 = stateCid(1, statePointer(cidOf('a state of the other registry')).digest);
  commit(w, 'counter', [cidOf('x'), v0], other);
  w.pox.state.named.stateRegistry = linked;
  w.chain.mine();
  const answer = await w.runner.esrVersion({ key: 'counter', enclaveAddress: ESR });
  assert.deepEqual([answer.version, answer.cid], [2, v0]);
});

test('a key never committed answers version 0, no CID and block 0', async () => {
  const w = runnerWorld();
  assert.deepEqual(await w.runner.esrVersion({ key: 'never', enclaveWallet: ESR }), { wallet: ESR, version: 0, cid: null, committedBlock: 0 });
  const registry = new StateRegistry(w.runner.chainReads(), NAMED.stateRegistry);
  assert.deepEqual(await registry.state(w.chain.head, ESR, 'never'), { kind: 0, digest: ethers.ZeroHash, version: 0n, committedBlock: 0n, cid: null });
});

test('the nonce is the version getState gives, and the number of the next save one more', async (t) => {
  const sc = specOrSkip(t, 'session-commits.json');
  if (!sc) return;
  const { idempotency } = sc;
  assert.ok(idempotency.rule.includes("the runners' esrNonce, outside a run, the version getState gives"));
  const w = runnerWorld();
  commit(w, 'counter', Array.from({ length: idempotency.version }, (_, i) => cidOf(`save ${i}`)));
  const answer = await w.runner.esrNonce({ key: 'counter', enclaveWallet: ESR });
  assert.deepEqual(answer, { wallet: ESR, nonce: 5 });
  assert.deepEqual(idempotency.cases.filter((c) => c.answer === 'signed').map((c) => c.number), [answer.nonce + 1]);
  for (const c of idempotency.cases) {
    assert.equal(c.expectedVersion, c.number - 1);
    if (c.answer === 36) assert.equal(c.text, idempotency.text.replace('<n>', String(c.number)).replace('<next>', String(answer.nonce + 1)));
  }
});

test('a read at a block the answering replica does not hold is asked again', async () => {
  const w = runnerWorld();
  commit(w, 'counter', [cidOf('held')]);
  w.chain.replicas[1].lag = 3;
  let calls = 0;
  // The second eth_call, the state's, goes to the replica behind.
  w.chain.route = (method) => (method === 'eth_call' && (calls += 1) === 2 ? 1 : 0);
  w.chain.served.length = 0;
  assert.equal((await w.runner.esrVersion({ key: 'counter', enclaveWallet: ESR })).version, 1);
  assert.deepEqual(w.chain.served.filter(([method]) => method === 'eth_call').map(([, replica]) => replica), [0, 1, 0]);
  assert.equal(w.clock.slept.at(-1), AT_BLOCK_RETRY_SECONDS);
});

test('the commits of a key are read back block by block, two commits of one block among them', async () => {
  const w = runnerWorld();
  const cids = [cidOf('v1'), cidOf('v2'), cidOf('v3')];
  commit(w, 'counter', [cids[0]]);
  const first = w.chain.head;
  w.chain.mine(2);
  for (const cid of cids.slice(1)) w.chain.actions.push((ctx) => stateCommit(w.stateRegistry, ESR, 'counter', cid, ctx));
  w.chain.actions.push((ctx) => stateCommit(w.stateRegistry, ESR, 'other', cids[0], ctx));
  w.chain.mine();
  const last = w.chain.head;
  const registry = new StateRegistry(w.runner.chainReads(), NAMED.stateRegistry);
  const state = await registry.state(last, ESR, 'counter');
  assert.deepEqual([state.version, state.committedBlock, state.cid], [3n, BigInt(last), cids[2]]);
  const read = async (block) => (await registry.commits(block, ESR, 'counter')).map((c) => [c.version, c.previousKeyBlock, c.cid, c.block]);
  assert.deepEqual(await read(last), [[3n, BigInt(last), cids[2], last], [2n, BigInt(first), cids[1], last]]);
  assert.deepEqual(await read(first), [[1n, 0n, cids[0], first]]);
  await assert.rejects(registry.commits(first + 1, ESR, 'counter'), (error) => error instanceof NotHeld && error.message.includes(`no StateCommitted log of the key in block ${first + 1}`));
  // A replica that answers the query empty once: the read is made again at
  // the block.
  let empty = 1;
  w.chain.replicas[0].logsOf = (logs) => (empty-- > 0 ? [] : logs);
  assert.deepEqual(await read(first), [[1n, 0n, cids[0], first]]);
});

test('the wait for a version reads at each interval on the runner\'s clock and ends at close()', async () => {
  const w = runnerWorld();
  commit(w, 'counter', [cidOf('v1')]);
  const later = cidOf('v2');
  at(w, 7, () => w.chain.actions.push((ctx) => stateCommit(w.stateRegistry, ESR, 'counter', later, ctx)));
  // The PoX's registry read fails once: told, and read again.
  const view = w.pox.views.stateRegistryAddress;
  let fails = 1;
  w.pox.views.stateRegistryAddress = (...args) => {
    if (fails-- > 0) throw new Revert('busy');
    return view(...args);
  };
  w.clock.slept.length = 0;
  const answer = await w.runner.esrWaitForVersion({ key: 'counter', sinceVersion: 1, enclaveWallet: ESR, pollMs: 3000 });
  assert.deepEqual([answer.wallet, answer.version, answer.cid], [ESR, 2, later]);
  assert.ok(w.clock.slept.filter((s) => s === 3).length >= 3);
  assert.ok(w.events.some(([message, level]) => message.startsWith('The state of "counter" was not read (') && level === ECLog.DEBUG));
  await assert.rejects(w.runner.esrWaitForVersion({ key: 'counter', sinceVersion: 2, enclaveWallet: ESR, timeoutMs: 9000 }),
    { message: 'The state of "counter" did not pass version 2 within 9000 ms' });
  at(w, 10, () => w.runner.close());
  await assert.rejects(w.runner.esrWaitForVersion({ key: 'counter', sinceVersion: 2, enclaveWallet: ESR }), (error) => error.code === ECError.CLOSED);
});

test('a PoX that names no state registry ends each call, and is not asked again', async () => {
  const w = runnerWorld();
  w.pox.state.named.stateRegistry = ethers.ZeroAddress;
  w.chain.mine();
  const counts = {};
  counted(w.pox, 'stateRegistryAddress', counts);
  const refusal = NO_STATE_REGISTRY(ethers.getAddress(POX));
  assert.equal(refusal, `The PoX ${ethers.getAddress(POX)} names no state registry: its stateRegistryAddress() is the zero address until setStateRegistry links one. No state is read.`);
  const calls = [
    () => w.runner.esrVersion({ key: 'counter', enclaveWallet: ESR }),
    () => w.runner.esrNonce({ key: 'counter', enclaveWallet: ESR }),
    () => w.runner.esrWaitForVersion({ key: 'counter', sinceVersion: 0, enclaveWallet: ESR }),
    () => w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: 'demo' })
  ];
  for (const [i, call] of calls.entries()) {
    await assert.rejects(call(), (error) => error instanceof NoStateRegistry && error.message === refusal);
    assert.equal(counts.stateRegistryAddress, i + 1);
  }
  assert.equal(w.pox.state.requests.length, 0);
});

test('a caller\'s registry address is held to the PoX\'s: the PoX\'s in another case goes on, another ends the call with no state read', async () => {
  const w = runnerWorld();
  commit(w, 'counter', [cidOf('v1')]);
  const counts = {};
  counted(w.stateRegistry, 'getState', counts);
  assert.equal((await w.runner.esrVersion({ key: 'counter', enclaveWallet: ESR, registryAddress: NAMED.stateRegistry.toLowerCase() })).version, 1);
  assert.equal(counts.getState, 1);
  const given = `0x${'c0'.repeat(20)}`;
  for (const call of ['esrVersion', 'esrNonce', 'esrRead']) {
    await assert.rejects(w.runner[call]({ key: 'counter', enclaveWallet: ESR, registryAddress: given, secureLockEnclave: 'demo' }), {
      message: `${call} was given the state registry ${given}, not ${NAMED.stateRegistry}, the one the PoX names: no state is read, and nothing is sent.`
    });
  }
  await assert.rejects(w.runner.esrWaitForVersion({ key: 'counter', sinceVersion: 0, enclaveWallet: ESR, registryAddress: given }), /esrWaitForVersion was given the state registry/);
  assert.equal(counts.getState, 1);
  assert.equal(w.pox.state.requests.length, 0);
});

test('in LOCAL mode the three state calls read no chain, and a key that is no string is refused before anything is read', async () => {
  const local = new EthernityCloudRunner('LOCAL');
  for (const call of ['esrVersion', 'esrNonce', 'esrWaitForVersion']) {
    await assert.rejects(local[call]({ key: 'counter', enclaveWallet: ESR, sinceVersion: 0 }), { message: `${call} is not available in LOCAL mode` });
  }
  const w = runnerWorld();
  const served = w.chain.served.length;
  for (const call of ['esrVersion', 'esrNonce', 'esrWaitForVersion', 'esrRead']) {
    for (const key of [undefined, 7, '', { key: 'counter' }]) {
      await assert.rejects(w.runner[call]({ key, enclaveWallet: ESR, sinceVersion: 0 }), TypeError, `${call} ${String(key)}`);
    }
  }
  await assert.rejects(w.runner.esrVersion({ key: 7 }), { message: 'esrVersion takes a key, a string of one character or more, not number' });
  await assert.rejects(w.runner.esrVersion({ key: '' }), { message: 'esrVersion takes a key, a string of one character or more, not the empty string' });
  assert.equal(w.chain.served.length, served);
});
