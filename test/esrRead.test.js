// esrRead and the state cache over the stand-in chain with the release's
// contracts (runnerWorld.js; flowWorld.js where a task runs, its node posting
// each order's result, an envelope whose esr names the states): a cached
// entry served by a free check of the state registry the PoX names, its CID
// deciding where both are known and its version where one is missing; an
// entry of another chain, registry or securelock not read, and a saved state
// cached under the securelock whose result carried it; the task run where nothing is
// served, its payload, its errors and its answer's standing; LOCAL mode, which
// reads no chain.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { NAMED, SECURELOCK, runnerWorld } from './helpers/runnerWorld.js';
import { stateCommit } from './helpers/poxModels.js';
import { Revert } from './helpers/chainStandIn.js';
import { ENCLAVE_CHALLENGE } from './helpers/resultStandIn.js';
import { at, orderOf, posts } from './helpers/orderWorld.js';
import { CAT } from './helpers/kubo.js';
import { OPTIONS, RESOURCES, worldOrSkip } from './helpers/flowWorld.js';
import { StateCache } from '../stateCache.js';
import { TermsRefused } from '../requestTerms.js';
import { SAVED, UNSAVED } from '../resultStates.js';
import { LOCAL_CHAIN, LOCAL_STATES } from '../runner.js';
import { cidv1Raw } from '../ipfs.js';
import { utf8Bytes } from '../suite2Crypto.js';
import { ECError, ECLog } from '../enums.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import EthernityCloudRunner from '../runner.js';

// The ESR wallet of the states of these tests, and the runner's chain.
const ESR = ethers.getAddress(`0x${'5e'.repeat(20)}`);
const CHAIN = '8995';
const cidOf = (text) => cidv1Raw(utf8Bytes(text));

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

// The registry's commits of `cids` under `key` of ESR, a block each.
const commits = (w, key, cids) => {
  for (const cid of cids) {
    w.chain.actions.push((ctx) => stateCommit(w.stateRegistry, ESR, key, cid, ctx));
    w.chain.mine();
  }
};

// The world's run() replaced by one that records each payload and ends
// with `stop`, running no task.
const stubbed = (w) => {
  const codes = [];
  const stop = new Error('the task would run');
  w.runner.run = async (resources, enclave, code) => {
    codes.push(code);
    throw stop;
  };
  return { codes, stop };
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

// The text of an envelope bound to order `order` whose esr is ESR's
// `entries`.
const envelope = (entries, order) => JSON.stringify({ ecld: 1, type: 'json', data: { read: true }, esr: { wallet: ESR, entries }, order_id: order, challenge: ENCLAVE_CHALLENGE });

test('a cached entry the registry holds is served by reads of the chain alone, the head and getState at it, and no task is sent', async () => {
  const w = runnerWorld();
  const held = cidOf('v1');
  commits(w, 'counter', [held]);
  w.runner._getStateCache().set(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'counter', { n: 1 }, 1, held);
  w.chain.served.length = 0;
  const answer = await w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: 'demo' });
  assert.deepEqual(answer, { state: { n: 1 }, version: 1, cid: held, wallet: ESR, fromCache: true, checkedOnChain: true, standing: SAVED });
  assert.deepEqual(w.chain.served.map(([method]) => method), ['eth_getBlockByNumber', 'eth_call', 'eth_call']);
  assert.deepEqual(w.chain.sentNames(), []);
  assert.equal(w.pox.state.requests.length, 0);
});

test('with the state cache turned off no entry is read and the task runs, and enableStateCache turns it on again', async () => {
  const w = runnerWorld();
  const held = cidOf('v1');
  commits(w, 'counter', [held]);
  w.runner._getStateCache().set(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'counter', { n: 1 }, 1, held);
  w.runner.disableStateCache();
  assert.equal(w.runner._getStateCache(), null);
  const { codes, stop } = stubbed(w);
  await assert.rejects(w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: 'demo' }), (e) => e === stop);
  assert.deepEqual(codes, ['ecld.fetch("counter")']);
  const cache = w.runner.enableStateCache();
  assert.equal(w.runner._getStateCache(), cache);
  assert.equal(cache.get(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'counter'), null);
});

test('an entry of the registry\'s version and another CID is not served: the task runs', async () => {
  const w = runnerWorld();
  commits(w, 'counter', [cidOf('v1')]);
  w.runner._getStateCache().set(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'counter', { n: 0 }, 1, cidOf('another save of version 1'));
  const { codes, stop } = stubbed(w);
  await assert.rejects(w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: 'demo' }), (error) => error === stop);
  assert.deepEqual(codes, ['ecld.fetch("counter")']);
});

test('an entry cached under another registry, under another chain, or of another securelock\'s result, is not read', async () => {
  const w = runnerWorld();
  const held = cidOf('v1');
  commits(w, 'counter', [held]);
  const cache = w.runner._getStateCache();
  cache.set(CHAIN, `0x${'5a'.repeat(20)}`, 'demo', ESR, 'counter', { n: 1 }, 1, held);
  cache.set('80002', NAMED.stateRegistry, 'demo', ESR, 'counter', { n: 1 }, 1, held);
  cache.set(CHAIN, NAMED.stateRegistry, 'another-securelock', ESR, 'counter', { n: 1 }, 1, held);
  const counts = {};
  counted(w.stateRegistry, 'getState', counts);
  const { codes, stop } = stubbed(w);
  await assert.rejects(w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: 'demo' }), (error) => error === stop);
  assert.equal(codes.length, 1);
  assert.equal(counts.getState, 0);
});

test('the versions decide only where a CID is missing on one side', async () => {
  const w = runnerWorld();
  commits(w, 'counter', [cidOf('v1')]);
  const cache = w.runner._getStateCache();
  const { codes } = stubbed(w);
  const read = (key) => w.runner.esrRead({ key, enclaveWallet: ESR, secureLockEnclave: 'demo' }).catch(() => null);
  cache.set(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'counter', { n: 1 }, 1, null);
  assert.deepEqual(await read('counter'), { state: { n: 1 }, version: 1, cid: null, wallet: ESR, fromCache: true, checkedOnChain: true, standing: SAVED });
  cache.set(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'counter', { n: 2 }, 2, null);
  assert.equal(await read('counter'), null);
  cache.set(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'never', { n: 1 }, 1, cidOf('v1'));
  assert.equal(await read('never'), null);
  cache.set(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'never', null, 0, null);
  assert.equal((await read('never')).fromCache, true);
  assert.equal(codes.length, 2);
});

test('with force the task runs beside a cached entry the registry holds, and a runner that ran nothing ends with its sentence', async () => {
  const w = runnerWorld();
  const held = cidOf('v1');
  commits(w, 'counter', [held]);
  w.runner._getStateCache().set(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'counter', { n: 1 }, 1, held);
  const counts = {};
  counted(w.stateRegistry, 'getState', counts);
  await assert.rejects(w.runner.esrRead({ key: 'counter' }), (error) => !(error instanceof TypeError)
    && error.message === 'esrRead needs secureLockEnclave (no previous run to inherit from)');
  const { codes, stop } = stubbed(w);
  await assert.rejects(w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: 'demo', force: true }), (error) => error === stop);
  assert.equal(codes.length, 1);
  assert.equal(counts.getState, 0);
});

test('a free check that fails is told and the task runs; close() ends the call', async () => {
  const w = runnerWorld();
  const held = cidOf('v1');
  commits(w, 'counter', [held]);
  w.runner._getStateCache().set(CHAIN, NAMED.stateRegistry, 'demo', ESR, 'counter', { n: 1 }, 1, held);
  w.stateRegistry.views.getState = () => {
    throw new Revert('busy');
  };
  const { codes, stop } = stubbed(w);
  await assert.rejects(w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: 'demo' }), (error) => error === stop);
  assert.equal(codes.length, 1);
  assert.ok(w.events.some(([message, level]) => level === ECLog.DEBUG && message.startsWith('esrRead free check failed (') && message.endsWith('); running task')));
  at(w, 1, () => w.runner.close());
  await assert.rejects(w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: 'demo' }), (error) => error.code === ECError.CLOSED);
  assert.equal(codes.length, 1);
});

test('the state read\'s payload is ecld.fetch of the key as one JSON string literal, and readCode is sent as the caller wrote it', async () => {
  const w = runnerWorld();
  const { codes } = stubbed(w);
  const key = 'a"b\\c\nd';
  await w.runner.esrRead({ key, secureLockEnclave: 'demo' }).catch(() => null);
  await w.runner.esrRead({ key, secureLockEnclave: 'demo', readCode: 'ecld.fetch("a")' }).catch(() => null);
  assert.deepEqual(codes, ['ecld.fetch("a\\"b\\\\c\\nd")', 'ecld.fetch("a")']);
  assert.equal(codes[0], `ecld.fetch(${JSON.stringify(key)})`);
});

test('a fetched state is answered with its standing: saved and cached, then served; one the registry does not hold, not cached', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const held = cidOf('v1');
  commits(w, 'counter', [held]);
  w.result = (orderId) => ({ code: 0, text: envelope([{ key: 'counter', version: 1, cid: held, state: { n: 1 } }, { key: 'other', version: 2, cid: cidOf('o'), state: { o: 2 } }], orderId) });
  const read = (key) => w.runner.esrRead({ key, enclaveWallet: ESR, secureLockEnclave: SECURELOCK, resources: RESOURCES, options: OPTIONS });
  assert.deepEqual(await read('counter'), { state: { n: 1 }, version: 1, cid: held, wallet: ESR, fromCache: false, checkedOnChain: true, standing: SAVED });
  assert.equal(w.runner._getStateCache().get(CHAIN, NAMED.stateRegistry, SECURELOCK, ESR, 'counter').cid, held);
  assert.deepEqual((await read('counter')).fromCache, true);
  assert.equal(w.pox.state.requests.length, 1);
  assert.deepEqual(await read('other'), { state: { o: 2 }, version: 2, cid: cidOf('o'), wallet: ESR, fromCache: false, checkedOnChain: true, standing: UNSAVED });
  assert.equal(w.runner._getStateCache().get(CHAIN, NAMED.stateRegistry, SECURELOCK, ESR, 'other'), null);
  assert.equal(w.pox.state.requests.length, 2);
});

test('a saved state enters the cache under the securelock whose result carried it, and is served to a read on that securelock alone; a result of a record that names no securelock enters none', async (t) => {
  for (const secureLock of ['securelock-b', null]) {
    const { w, record, keys } = await orderOf(t);
    record.secureLock.name = secureLock;
    const held = cidOf('v1');
    commits(w, 'counter', [held]);
    const { resultTxt, cid } = await posts(w, keys, { text: envelope([{ key: 'counter', version: 1, cid: held, state: { n: 'of b' } }], 0) });
    w.kubo.serve(CAT, cid, resultTxt);
    const answer = await w.runner.getResultFromOrder(record);
    assert.equal(answer.resultStates[0].standing, SAVED, String(secureLock));
    const kept = w.runner._getStateCache().backend.map;
    assert.deepEqual([...kept.values()].map((entry) => entry.secureLock), secureLock === null ? [] : [secureLock]);
    const { codes, stop } = stubbed(w);
    await assert.rejects(w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: SECURELOCK }), (error) => error === stop);
    assert.equal(codes.length, 1, 'the read on another securelock runs its task');
    if (secureLock !== null) {
      assert.deepEqual(await w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: secureLock }), {
        state: { n: 'of b' }, version: 1, cid: held, wallet: ESR, fromCache: true, checkedOnChain: true, standing: SAVED
      });
    }
  }
});

test('a run that throws passes its own error, and a run that ends in another task code throws the sentence of a failed task', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.result = { code: 4, text: 'BASE_EXCEPTION: boom' };
  const read = (resources) => w.runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: SECURELOCK, resources, options: OPTIONS });
  await assert.rejects(read({ ...RESOURCES, cores: 2 }), (error) => error instanceof TermsRefused && error.message.includes('cores'));
  await assert.rejects(read(RESOURCES), {
    message: 'esrRead task failed for key "counter": The task failed in the enclave with BASE_EXCEPTION (4); the result holds its error report.'
  });
});

test('in LOCAL mode a result\'s states have no standing and are cached under LOCAL and no registry, and every read runs the task', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const held = cidOf('v1');
  const result = JSON.stringify({ ecld: 1, type: 'json', data: { n: 1 }, esr: { wallet: ESR, entries: [{ key: 'counter', version: 1, cid: held, state: { n: 1 } }, { key: 'x', version: '5', cid: null, state: 1 }] } });
  const payloads = [];
  globalThis.fetch = async (url, init) => {
    if (init && init.body) payloads.push(JSON.parse(init.body).payload);
    const body = url.endsWith('/v1/health') ? { backend: [] } : { task_code: 0, task_code_name: 'SUCCESS', result };
    return { ok: true, json: async () => body };
  };
  const runner = new EthernityCloudRunner('LOCAL');
  await runner.run(null, 'demo', 'f()');
  const structured = runner.getStructuredResult();
  assert.deepEqual(Object.keys(structured), ['type', 'data', 'esr', 'raw', 'resultStates']);
  assert.deepEqual(structured.resultStates, [
    { key: 'counter', version: 1, cid: held, standing: null, registryVersion: null, registryCid: null, refusedRows: [], why: LOCAL_STATES },
    { key: 'x', version: '5', cid: null, standing: null, registryVersion: null, registryCid: null, refusedRows: [], why: LOCAL_STATES }
  ]);
  assert.equal(StateCache.key(LOCAL_CHAIN, '', '', ESR, 'counter'), `LOCAL||""|${ESR.toLowerCase()}|counter`);
  assert.deepEqual(runner._getStateCache().get(LOCAL_CHAIN, '', '', ESR, 'counter').state, { n: 1 });
  assert.equal(runner._getStateCache().get(LOCAL_CHAIN, '', '', ESR, 'x'), null);
  for (const turn of [1, 2]) {
    assert.deepEqual(await runner.esrRead({ key: 'counter', enclaveWallet: ESR, secureLockEnclave: 'demo' }), {
      state: { n: 1 }, version: 1, cid: held, wallet: ESR, fromCache: false, checkedOnChain: false, standing: null
    });
    assert.equal(payloads.at(-1), 'ecld.fetch("counter")', String(turn));
  }
  assert.equal(payloads.length, 3);
});
