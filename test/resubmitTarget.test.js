// A run pins every DO request to the node the caller asked for ('' for any
// node), a request sent again after an operator fault included, and
// approves the order of every open request. Over the stand-in chain with the
// release's contracts and a Kubo API of the caller's own; the first
// attempt's order fails on its node's side, the second's gives the result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { ECStatus } from '../enums.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { placeOrder } from './helpers/poxModels.js';
import { SECURELOCK, runnerWorld } from './helpers/runnerWorld.js';
import { API, Kubo } from './helpers/kubo.js';
import { specOrSkip } from './helpers/litvmSpec.js';

const NODE = ethers.getAddress(`0x${'22'.repeat(20)}`);
const RESOURCES = { cpu: 1, memory: 1, storage: 40, bandwidth: 1, execution: { maxGflops: 100 } };
const OPTIONS = { v2: { maxPricePerCuHourWei: 5n * 10n ** 18n }, retryDelayMs: 0 };

// A world whose node places an order on each request; the first order fails
// on the node's side, the second's result stands in for itself.
const resubmitting = async (t, ks) => {
  const w = runnerWorld({ keySets: ks });
  new Kubo().install(t);
  configureResultKeyStore({ store: new MemoryResultKeyStore() });
  t.after(() => configureResultKeyStore());
  const placed = new Set();
  w.clock.waits.push(() => {
    const { requests } = w.pox.state;
    const id = requests.length - 1;
    if (id >= 0 && !placed.has(id) && requests[id].status === 0) {
      placed.add(id);
      w.chain.actions.push((ctx) => placeOrder(w.pox, id, NODE, ctx.timestamp));
    }
  });
  let attempts = 0;
  w.runner.waitforTaskToBeProcessed = async () => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error('the order was not started by its node'), { operatorFault: true });
    return true;
  };
  w.runner.getOrderResult = async () => {
    w.runner.result = 'ok';
    w.runner.status = ECStatus.SUCCESS;
  };
  await w.runner.initializeStorage(API);
  return w;
};

test('an open request is sent again open and its order approved, not pinned to the node of the failed order', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const w = await resubmitting(t, ks);
  await w.runner.run(RESOURCES, SECURELOCK, 'code', '', null, OPTIONS);
  assert.deepEqual(w.pox.state.requests.map((r) => r.strings[3]), ['', '']);
  assert.equal(w.chain.sentNames().filter((name) => name === '_approveOrder').length, 2);
});

test('a request pinned by the caller is sent again to that node and never approved', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const w = await resubmitting(t, ks);
  w.pox.state.nodes = { [NODE.toLowerCase()]: { record: [0n, 0, 0, 0, false, 0, ethers.ZeroHash, [1]], terms: [true, true, 0, 0, false, 0n, 0, false] } };
  w.chain.mine();
  await w.runner.run(RESOURCES, SECURELOCK, 'code', NODE, null, OPTIONS);
  assert.deepEqual(w.pox.state.requests.map((r) => r.strings[3]), [NODE, NODE]);
  assert.equal(w.chain.sentNames().includes('_approveOrder'), false);
});
