// A run pins every DO request to the node the caller asked for ('' for any
// node), a request sent again after a node's fault included, sent after
// options.retryDelayMs of the runner's clock, and approves the order of
// every open request. Over the stand-in chain with the release's
// contracts and a Kubo API of the caller's own (flowWorld.js): the first
// attempt's order ends under code 40, a node's fault whose row sends the task
// again, the second's under 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { ECStatus } from '../enums.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { NODE, flowWorld } from './helpers/flowWorld.js';
import { SECURELOCK } from './helpers/runnerWorld.js';
import { specOrSkip } from './helpers/litvmSpec.js';

const RESOURCES = { cpu: 1, memory: 1, storage: 40, bandwidth: 1, execution: { maxGflops: 100 } };
const OPTIONS = { v2: { maxPricePerCuHourWei: 5n * 10n ** 18n }, retryDelayMs: 0 };

// A world whose node places an order on each request; the first order ends
// under code 40, the second under 0; null where key-set.json is not at hand.
const resubmitting = async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return null;
  configureResultKeyStore({ store: new MemoryResultKeyStore() });
  t.after(() => configureResultKeyStore());
  const w = await flowWorld(t, ks);
  w.result = (orderId) => (orderId === 0 ? { code: 40, text: '' } : { code: 0, text: 'ok' });
  return w;
};

test('an open request is sent again open and its order approved, not pinned to the node of the failed order', async (t) => {
  const w = await resubmitting(t);
  if (!w) return;
  await w.runner.run(RESOURCES, SECURELOCK, 'code', '', null, OPTIONS);
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
  assert.deepEqual(w.pox.state.requests.map((r) => r.strings[3]), ['', '']);
  assert.equal(w.chain.sentNames().filter((name) => name === '_approveOrder').length, 2);
});

test('the pause before a request sent again is options.retryDelayMs on the runner\'s clock', async (t) => {
  const w = await resubmitting(t);
  if (!w) return;
  await w.runner.run(RESOURCES, SECURELOCK, 'code', '', null, { ...OPTIONS, retryDelayMs: 30000 });
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
  assert.ok(w.clock.slept.includes(30));
  const [first, second] = w.pox.state.requests;
  assert.ok(second.createdAt >= w.pox.state.orders[first.order].resultAt + 30);
});

test('a request pinned by the caller is sent again to that node and never approved', async (t) => {
  const w = await resubmitting(t);
  if (!w) return;
  w.pox.state.nodes = { [NODE.toLowerCase()]: { record: [0n, 0, 0, 0, false, 0, ethers.ZeroHash, [1]], terms: [true, true, 0, 0, false, 0n, 0, false] } };
  w.chain.mine();
  await w.runner.run(RESOURCES, SECURELOCK, 'code', NODE, null, OPTIONS);
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
  assert.deepEqual(w.pox.state.requests.map((r) => r.strings[3]), [NODE, NODE]);
  assert.equal(w.chain.sentNames().includes('_approveOrder'), false);
});
