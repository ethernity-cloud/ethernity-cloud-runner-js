// What a task's result carries of states, held to the chain, against
// pox-smart-contract-litvm spec/ at SPEC_COMMIT (session-commits.json
// refused.sequence), over the stand-in chain with the release's contracts
// (runnerWorld.js) whose node starts order 0 and posts its result
// (orderWorld.js), an envelope bound to the order whose esr names the states:
// an entry is saved where the registry's pointer is its cid, replaced where
// the key's chain holds its save under a later one, refused where a
// CommitRefused of the order names its key, unsaved otherwise; only a saved
// state is cached, under the chain, the registry, the wallet and the key; an
// entry outside the form of a state, of an esr whose wallet is outside its
// form, past the first 256 or on a PoX that names no registry has no
// standing; what is told of each, once; the result's object and the typed
// view are JSON's.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { NAMED, POX, WALLET } from './helpers/runnerWorld.js';
import { commitRefused, placeOrder, resultOrder, startOrder, stateCommit } from './helpers/poxModels.js';
import { CAT } from './helpers/kubo.js';
import { ENCLAVE_CHALLENGE, storedOf, taskKey } from './helpers/resultStandIn.js';
import { CHAIN, NODE, at, newKeys, orderOf, posts } from './helpers/orderWorld.js';
import {
  KEY_CHAIN_COMMITS, MAX_ENTRIES, REFUSED, REPLACED, SAVED, UNSAVED, entryRefusal, versionOf, walletRefusal
} from '../resultStates.js';
import {
  ESR_NO_STATE, NO_STATE, PAST_ENTRIES, STATES_PAST, STATES_UNREAD, STATE_REFUSED, STATE_REPLACED, STATE_UNSAVED, STATE_WALKED
} from '../runner.js';
import { NO_STATE_REGISTRY } from '../stateRegistry.js';
import { readJsonText } from '../jsonText.js';
import { cidv1Raw } from '../ipfs.js';
import { utf8Bytes } from '../suite2Crypto.js';
import { imageString } from '../suitePrefix.js';
import { ECLog, ECStatus } from '../enums.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';

// The ESR wallet of the states of these tests.
const ESR = ethers.getAddress(`0x${'5e'.repeat(20)}`);
const cidOf = (text) => cidv1Raw(utf8Bytes(text));

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

// The text of an envelope bound to order `order` whose esr is the JSON text
// `esr`, by default the wallet `wallet` and the entries `entries` (a JSON
// text, or a value JSON.stringify writes).
const envelope = (entries, { order = 0, wallet = ESR, esr = null } = {}) => {
  const listed = typeof entries === 'string' ? entries : JSON.stringify(entries);
  const member = esr === null ? `{"wallet":${JSON.stringify(wallet)},"entries":${listed}}` : esr;
  return `{"ecld":1,"type":"json","data":{"done":true},"esr":${member},"order_id":${order},"challenge":"${ENCLAVE_CHALLENGE}"}`;
};

// The registry's commits of `cids` under `key` of ESR, a block each.
const commits = (w, key, cids) => {
  for (const cid of cids) {
    w.chain.actions.push((ctx) => stateCommit(w.stateRegistry, ESR, key, cid, ctx));
    w.chain.mine();
  }
};

// The world of order 0 whose node posts the envelope `text`: `before(w)`
// made before the order starts, `during(w)` 20 s into its run, between its
// start and its result; { w, record, keys, answer }, answer
// getResultFromOrder's, or getOrderResult's run where `run`.
const resultOf = async (t, text, { before = () => {}, during = null, run = false, record = (r) => r } = {}) => {
  const o = await orderOf(t);
  before(o.w);
  const { resultTxt, cid } = await posts(o.w, o.keys, { text });
  o.w.kubo.serve(CAT, cid, resultTxt);
  if (during) at(o.w, 20, () => during(o.w));
  const held = record(o.record);
  if (run) {
    await o.w.runner.getOrderResult(held);
    return { ...o, answer: null };
  }
  return { ...o, answer: await o.w.runner.getResultFromOrder(held) };
};

// The entry of the world's cache of `key` of ESR under the runner's chain and
// the PoX's registry.
const cached = (w, key = 'counter') => w.runner._getStateCache().get(String(CHAIN), NAMED.stateRegistry, ESR, key);

// How many times `text` was told at WARNING.
const told = (w, text) => w.events.filter(([message, level]) => message === text && level === ECLog.WARNING).length;

// The texts told at WARNING that begin with `head`.
const toldAs = (w, head) => w.events.filter(([message, level]) => message.startsWith(head) && level === ECLog.WARNING);

test('each step of refused.sequence stated by a result stands by the registry and by a CommitRefused of its order', async (t) => {
  const sc = specOrSkip(t, 'session-commits.json');
  if (!sc) return;
  const steps = Object.fromEntries(sc.refused.sequence.steps.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(steps), ['other-order-first', 'overtaken', 'made-on-the-overtaken', 'after-reading-again']);
  const landed = [cidOf('v1'), cidOf('v2'), cidOf('v3'), steps['other-order-first'].before.cid, steps['other-order-first'].record.cid];
  const entryOf = (step) => ({ key: 'counter', version: step.record.expectedVersion + 1, cid: step.record.cid, state: { savedBy: step.name } });
  for (const [names, history] of [
    [['other-order-first', 'overtaken', 'made-on-the-overtaken'], landed],
    [['after-reading-again'], [...landed, steps['after-reading-again'].record.cid]]
  ]) {
    for (const refused of [false, true]) {
      const { w, answer } = await resultOf(t, envelope(names.map((name) => entryOf(steps[name]))), {
        before: (world) => commits(world, 'counter', history),
        during: refused ? (world) => world.chain.actions.push((ctx) => commitRefused(world.pox, 0, ESR, 'counter', 2, ctx)) : null
      });
      for (const [index, name] of names.entries()) {
        const step = steps[name];
        assert.deepEqual([step.after.version, step.after.cid], [history.length, history.at(-1)], name);
        const standing = step.answer === 'lands' ? SAVED : (refused ? REFUSED : UNSAVED);
        const version = step.record.expectedVersion + 1;
        assert.deepEqual(answer.resultStates[index], {
          key: 'counter', version, cid: step.record.cid, standing, registryVersion: history.length, registryCid: history.at(-1),
          refusedRows: standing === REFUSED ? [2] : [], why: null
        }, `${name}, ${refused ? 'with' : 'without'} a CommitRefused`);
        if (standing === REFUSED) assert.equal(told(w, STATE_REFUSED(0, 'counter', String(version), String(history.length), [2])), 1, name);
        if (standing === UNSAVED) assert.equal(told(w, STATE_UNSAVED(0, 'counter', String(version), String(history.length))), 1, name);
      }
      const saved = names.find((name) => steps[name].answer === 'lands');
      assert.deepEqual(cached(w).state, { savedBy: saved });
      assert.equal(cached(w).cid, steps[saved].record.cid);
    }
  }
});

test('a save of the result a later order replaced is given as replaced, told once and not cached', async (t) => {
  const saved = cidOf('this order\'s save');
  const later = cidOf('a later order\'s save');
  const { w, answer } = await resultOf(t, envelope([{ key: 'counter', version: 2, cid: saved, state: { n: 2 } }]), {
    before: (world) => commits(world, 'counter', [cidOf('first')]),
    during: (world) => {
      world.chain.actions.push((ctx) => stateCommit(world.stateRegistry, ESR, 'counter', saved, ctx));
      world.chain.actions.push((ctx) => stateCommit(world.stateRegistry, ESR, 'counter', later, ctx));
    }
  });
  const [item] = answer.resultStates;
  assert.deepEqual([item.standing, item.registryVersion, item.registryCid, item.refusedRows], [REPLACED, 3, later, []]);
  assert.equal(cached(w), null);
  assert.equal(told(w, STATE_REPLACED(0, 'counter', '2', '3')), 1);
});

test('an entry of version 0 with no cid is saved where the registry answers version 0, unsaved where it holds a version', async (t) => {
  const { w, answer } = await resultOf(t, envelope([{ key: 'never', version: 0, cid: null, state: null }, { key: 'counter', version: 0, cid: null }]), {
    before: (world) => commits(world, 'counter', [cidOf('v1')])
  });
  const [never, counter] = answer.resultStates;
  assert.deepEqual([never.standing, never.registryVersion, never.registryCid], [SAVED, 0, null]);
  assert.deepEqual([counter.standing, counter.registryVersion, counter.registryCid], [UNSAVED, 1, cidOf('v1')]);
  assert.deepEqual([cached(w, 'never').state, cached(w, 'never').version, cached(w, 'never').cid], [null, 0, null]);
  assert.equal(cached(w), null);
});

// Each entry outside the form of a state, as its JSON text, with its why.
const OUTSIDE = [
  ['{"key":"counter","version":true,"cid":null}', 'its version is no whole number of 0 to 2^64 - 1'],
  ['{"key":"counter","version":"5","cid":null}', 'its version is no whole number of 0 to 2^64 - 1'],
  ['{"key":"counter","version":5.5,"cid":null}', 'its version is no whole number of 0 to 2^64 - 1'],
  ['{"key":"counter","version":5.0,"cid":null}', 'its version is no whole number of 0 to 2^64 - 1'],
  ['{"key":"counter","version":5e0,"cid":null}', 'its version is no whole number of 0 to 2^64 - 1'],
  ['{"key":"counter","version":18446744073709551616,"cid":null}', 'its version is no whole number of 0 to 2^64 - 1'],
  [`{"key":"counter","version":1${'0'.repeat(400)},"cid":null}`, 'its version is no whole number of 0 to 2^64 - 1'],
  ['{"key":"counter","version":-1,"cid":null}', 'its version is no whole number of 0 to 2^64 - 1'],
  ['{"key":7,"version":1,"cid":null}', 'its key is no string'],
  ['{"version":1,"cid":null}', 'its key is no string'],
  ['{"key":"counter","version":1}', 'it holds no cid'],
  ['{"key":"counter","version":1,"cid":null}', 'its cid is none at a version above 0'],
  [`{"key":"counter","version":0,"cid":"${cidOf('x')}"}`, 'its cid stands at version 0'],
  [`{"key":"counter","version":1,"cid":"${cidOf('x').toUpperCase()}"}`, 'its cid is no CID of a pointer kind in its canonical spelling'],
  [`{"key":"counter","version":1,"cid":["${cidOf('x')}"]}`, 'its cid is no CID of a pointer kind in its canonical spelling'],
  ['"counter"', 'the entry is no object'],
  ['null', 'the entry is no object']
];

test('an entry outside the form of a state has no standing, is told once with its why, and is given as the program wrote it', async (t) => {
  for (const [text, why] of OUTSIDE) assert.equal(entryRefusal(readJsonText(text, 8)), why, text);
  for (const text of ['{"key":"counter","version":-0,"cid":null}', `{"key":"counter","version":18446744073709551615,"cid":"${cidOf('x')}"}`]) {
    assert.equal(entryRefusal(readJsonText(text, 8)), null, text);
  }
  assert.equal(versionOf(readJsonText('-0', 8)), 0n);
  assert.equal(walletRefusal({ wallet: `0x${'aB'.repeat(20)}` }), null);
  const { w, answer } = await resultOf(t, envelope(`[${OUTSIDE.map(([text]) => text).join(',')}]`));
  assert.equal(answer.resultStates.length, OUTSIDE.length);
  for (const [index, [text, why]] of OUTSIDE.entries()) {
    const item = answer.resultStates[index];
    assert.deepEqual([item.standing, item.why, item.registryVersion, item.refusedRows], [null, why, null, []], text);
    assert.equal(told(w, NO_STATE(0, index, why)), 1, text);
  }
  assert.deepEqual(answer.resultStates.slice(-2).map((item) => [item.key, item.version, item.cid]), [[null, null, null], [null, null, null]]);
  assert.deepEqual([answer.resultStates[1].version, answer.resultStates[3].version], ['5', '5.0']);
});

test('a whole version above 2^53 is a state given as its text, and 2^64 - 1 with a CID a state', async (t) => {
  const [big, top] = [cidOf('big'), cidOf('top')];
  const { w, answer } = await resultOf(t, envelope(`[{"key":"big","version":9007199254740993,"cid":"${big}"},{"key":"top","version":18446744073709551615,"cid":"${top}"}]`));
  assert.deepEqual(answer.resultStates.map((item) => [item.key, item.version, item.cid, item.standing, item.registryVersion, item.why]), [
    ['big', '9007199254740993', big, UNSAVED, 0, null], ['top', '18446744073709551615', top, UNSAVED, 0, null]
  ]);
  assert.equal(told(w, STATE_UNSAVED(0, 'big', '9007199254740993', '0')), 1);
});

test('a wallet outside its form names no state, told once; an esr of null and entries that are no array give [] on a run that ends in SUCCESS', async (t) => {
  const why = 'its wallet is not 0x and 40 hex digits';
  const odd = `0x${'ab'.repeat(19)}`;
  const { w, answer } = await resultOf(t, envelope([{ key: 'counter', version: 1, cid: cidOf('x') }, { key: 'x', version: '5', cid: null }], { wallet: odd }));
  assert.deepEqual(answer.resultStates.map((item) => [item.standing, item.why]), [[null, why], [null, why]]);
  assert.equal(told(w, ESR_NO_STATE(0, why)), 1);
  assert.deepEqual(toldAs(w, 'Order 0: the result\'s esr entry'), []);
  assert.equal(w.runner._getStateCache().get(String(CHAIN), NAMED.stateRegistry, odd, 'counter'), null);
  for (const esr of ['null', `{"wallet":"${ESR}","entries":5}`, `{"wallet":"${ESR}","entries":{"0":{"key":"counter"}}}`, `{"wallet":"${ESR}"}`]) {
    const run = await resultOf(t, envelope(null, { esr }), { run: true });
    assert.equal(run.w.runner.getStatus(), ECStatus.SUCCESS, esr);
    assert.deepEqual(run.w.runner.getStructuredResult().resultStates, [], esr);
  }
});

test('past the first 256 entries none has a standing, and that is told once', async (t) => {
  const entries = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({ key: `key ${i}`, version: 0, cid: null }));
  const { w, answer } = await resultOf(t, envelope(entries));
  const states = answer.resultStates;
  assert.deepEqual([MAX_ENTRIES, states.length], [256, 257]);
  assert.ok(states.slice(0, MAX_ENTRIES).every((item) => item.standing === SAVED));
  assert.deepEqual([states[MAX_ENTRIES].standing, states[MAX_ENTRIES].why], [null, PAST_ENTRIES]);
  assert.equal(told(w, STATES_PAST(0, 257)), 1);
  assert.deepEqual(toldAs(w, 'Order 0: the result\'s esr entry'), []);
});

test('a key whose chain is longer than the walk reads is unsaved, told with how far the chain was read', async (t) => {
  const first = cidOf('version 1');
  const later = Array.from({ length: KEY_CHAIN_COMMITS + 44 }, (_, i) => cidOf(`version ${i + 2}`));
  const { w, answer } = await resultOf(t, envelope([{ key: 'counter', version: 1, cid: first }]), {
    before: (world) => {
      commits(world, 'counter', [first]);
      for (let from = 0; from < later.length; from += 10) {
        for (const cid of later.slice(from, from + 10)) world.chain.actions.push((ctx) => stateCommit(world.stateRegistry, ESR, 'counter', cid, ctx));
        world.chain.mine();
      }
    }
  });
  const held = KEY_CHAIN_COMMITS + 45;
  const [item] = answer.resultStates;
  assert.deepEqual([item.standing, item.registryVersion, item.refusedRows], [UNSAVED, held, []]);
  assert.equal(told(w, `${STATE_UNSAVED(0, 'counter', '1', String(held))}${STATE_WALKED(KEY_CHAIN_COMMITS, String(held - KEY_CHAIN_COMMITS + 1))}`), 1);
});

test('on a PoX that names no state registry the states are given with no standing, and that is told once', async (t) => {
  const { w, answer } = await resultOf(t, envelope([{ key: 'counter', version: 0, cid: null }, { key: 'other', version: 0, cid: null }]), {
    before: (world) => {
      world.pox.state.named.stateRegistry = ethers.ZeroAddress;
      world.chain.mine();
    },
    record: (r) => ({ ...r, contracts: null })
  });
  const refusal = NO_STATE_REGISTRY(POX);
  assert.deepEqual(answer.resultStates.map((item) => [item.standing, item.why]), [[null, refusal], [null, refusal]]);
  assert.equal(told(w, STATES_UNREAD(0, refusal)), 1);
});

test('the registry is read again at a block the answering replica does not hold', async (t) => {
  const asked = [];
  const { answer } = await resultOf(t, envelope([{ key: 'counter', version: 1, cid: cidOf('v1') }, { key: 'never', version: 0, cid: null }]), {
    before: (world) => {
      commits(world, 'counter', [cidOf('v1')]);
      world.chain.replicas[1].lag = 2;
      let calls = 0;
      world.chain.route = (method) => (method === 'eth_call' ? (calls += 1) % 2 : 0);
      const read = world.stateRegistry.views.getState;
      world.stateRegistry.views.getState = (...args) => {
        asked.push(String(world.chain.served.at(-2)));
        return read(...args);
      };
    }
  });
  assert.deepEqual(answer.resultStates.map((item) => item.standing), [SAVED, SAVED]);
  assert.ok(asked.includes('eth_call,1'), asked.join(' '));
});

test('a result read after the key\'s next save gives its save as replaced', async (t) => {
  const { w } = await orderOf(t);
  const keys = newKeys();
  const challenge = utf8Bytes('the challenge\'s line');
  const payload = utf8Bytes('the sealed payload');
  await (await w.runner.keyRing()).keep(cidv1Raw(challenge), keys);
  w.kubo.serve(CAT, cidv1Raw(challenge), challenge);
  w.kubo.serve(CAT, cidv1Raw(payload), payload);
  const strings = [imageString('QmSecurelockTree', 'tz', 'QmCompose', cidv1Raw(challenge)), `v4:${cidv1Raw(payload)}:${'a'.repeat(64)}`, `v4::${'b'.repeat(64)}`, ''];
  const requestId = w.pox.state.requests.length;
  w.chain.actions.push((ctx) => {
    w.pox.state.requests.push({
      owner: WALLET.toLowerCase(), hours: 1, status: 0, escrow: 10n ** 18n, taken: 0n, createdAt: ctx.timestamp, createdBlock: ctx.block,
      session: false, pinned: null, order: null, strings, arguments: []
    });
    ctx.emit(POX, 'DORequestData', [requestId, ...strings]);
  });
  w.chain.mine();
  w.chain.actions.push((ctx) => placeOrder(w.pox, requestId, NODE, ctx.timestamp));
  w.chain.mine();
  const orderId = w.pox.state.orders.length - 1;
  Object.assign(w.pox.state.orders[orderId], { status: 1, approvedAt: w.pox.state.orders[orderId].placedAt });
  const saved = cidOf('the order\'s save');
  const next = cidOf('the next save');
  const { stored, resultTxt, cid } = await storedOf(keys, orderId, CHAIN, POX, { text: envelope([{ key: 'counter', version: 1, cid: saved, state: { n: 1 } }], { order: orderId }) });
  w.kubo.serve(CAT, cid, resultTxt);
  commits(w, 'counter', [saved]);
  w.chain.actions.push((ctx) => {
    startOrder(w.pox, orderId, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx);
    resultOrder(w.pox, orderId, stored, ctx);
  });
  w.chain.mine();
  assert.equal((await w.runner.attachTask(orderId)).resultStates[0].standing, SAVED);
  commits(w, 'counter', [next]);
  w.chain.mine(3);
  const [item] = (await w.runner.attachTask(orderId)).resultStates;
  assert.deepEqual([item.standing, item.registryVersion, item.registryCid], [REPLACED, 2, next]);
});

test('the result\'s object and the typed view with their states are JSON\'s, and a key is shown as JSON.stringify writes it', async (t) => {
  const entries = `[{"key":"o\\"neil","version":1,"cid":"${cidOf('q')}","state":{"n":1}},{"key":"x","version":"5","cid":null},{"key":"big","version":9007199254740993,"cid":"${cidOf('b')}"}]`;
  const { w, answer } = await resultOf(t, envelope(entries), { before: (world) => commits(world, 'counter', [cidOf('v1')]) });
  assert.deepEqual(JSON.parse(JSON.stringify(answer)), answer);
  assert.equal(answer.resultStates[0].key, 'o"neil');
  assert.equal(told(w, STATE_UNSAVED(0, 'o"neil', '1', '0')), 1);
  assert.ok(STATE_UNSAVED(0, 'o"neil', '1', '0').includes('key "o\\"neil" the result gives'));
  const run = await resultOf(t, envelope(entries), { run: true });
  const structured = run.w.runner.getStructuredResult();
  assert.deepEqual(JSON.parse(JSON.stringify(structured)), structured);
  assert.deepEqual(structured.resultStates.map((item) => item.version), [1, '5', '9007199254740993']);
});
