// The world of a task's request (runnerWorld.js) with a Kubo API of the
// caller's own (kubo.js) and a node that places an order on each request
// once it is on chain and AVAILABLE; the wait for the result and its
// reading stand in for themselves, and the record of each request that
// reached them is kept.
import { ethers } from 'ethers';
import { ECStatus } from '../../enums.js';
import { placeOrder } from './poxModels.js';
import { SECURELOCK, runnerWorld } from './runnerWorld.js';
import { API, Kubo } from './kubo.js';
import { specOrSkip } from './litvmSpec.js';

export const ETHER = 10n ** 18n;
export const NODE = ethers.getAddress(`0x${'22'.repeat(20)}`);
export const OTHER_NODE = ethers.getAddress(`0x${'33'.repeat(20)}`);
export const CODE = '___etny_result___("hello")';
export const RESOURCES = { cpu: 1, memory: 1, storage: 40, bandwidth: 1, execution: { maxGflops: 100 } };
export const OPTIONS = { v2: { maxPricePerCuHourWei: 5n * ETHER } };

// `place`: whether the node places; `pinned`: the node that places, NODE
// where null.
export const flowWorld = async (t, ks, { place = true, pinned = null } = {}) => {
  const w = runnerWorld({ keySets: ks });
  w.kubo = new Kubo().install(t);
  w.placed = [];
  w.records = [];
  w.runner.waitforTaskToBeProcessed = async () => true;
  w.runner.getOrderResult = async (record) => {
    w.records.push(record);
    w.runner.result = 'ok';
    w.runner.status = ECStatus.SUCCESS;
  };
  w.clock.waits.push(() => {
    const { requests } = w.pox.state;
    const id = requests.length - 1;
    if (place && id >= 0 && !w.placed.includes(id) && requests[id].status === 0) {
      w.placed.push(id);
      w.chain.actions.push((ctx) => placeOrder(w.pox, id, pinned || NODE, ctx.timestamp));
    }
  });
  await w.runner.initializeStorage(API, undefined, undefined, 'writer-token');
  return w;
};

// The flow world, or null where key-set.json is not at hand (the test skips).
export const worldOrSkip = async (t, settings) => {
  const ks = specOrSkip(t, 'key-set.json');
  return ks ? flowWorld(t, ks, settings) : null;
};

// The error run() ends with, null where it ends without one.
export const runOf = async (w, { resources = RESOURCES, options = OPTIONS, node = '', code = CODE } = {}) => {
  try {
    await w.runner.run(resources, SECURELOCK, code, node, null, options);
    return null;
  } catch (error) {
    return error;
  }
};
