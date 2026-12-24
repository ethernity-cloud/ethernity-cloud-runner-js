// The world of a task's request (runnerWorld.js) with a Kubo API of the
// caller's own (kubo.js) and a node that places an order on each request
// once it is on chain and AVAILABLE, and (unless the world is made with
// `post` false) starts each order once it is PROCESSING and posts its
// result: the stored result of `w.result` ({ code,
// text, storedObject, runBlock }, or a function of the order's id that gives
// it) the trustedzone signs for the request's keys, its result.txt served by
// the API's cat. `w.records` keeps the record
// of each request whose result the run read.
import { ethers } from 'ethers';
import { placeOrder, resultOrder, startOrder } from './poxModels.js';
import { POX, SECURELOCK, runnerWorld } from './runnerWorld.js';
import { API, CAT, Kubo } from './kubo.js';
import { specOrSkip } from './litvmSpec.js';
import { storedOf, taskKey } from './resultStandIn.js';
import { challengeOf } from '../../chainReads.js';

export const ETHER = 10n ** 18n;
export const NODE = ethers.getAddress(`0x${'22'.repeat(20)}`);
export const OTHER_NODE = ethers.getAddress(`0x${'33'.repeat(20)}`);
export const CODE = '___etny_result___("hello")';
export const RESOURCES = { cpu: 1, memory: 1, storage: 40, bandwidth: 1, execution: { maxGflops: 100 } };
export const OPTIONS = { v2: { maxPricePerCuHourWei: 5n * ETHER } };

// The node's start and result of order `orderId` of the world `w`, of the
// keys the runner's key ring holds for its request, in the next block.
const postResult = async (w, orderId) => {
  const order = w.pox.state.orders[orderId];
  const keys = await (await w.runner.keyRing()).find(challengeOf(w.pox.state.requests[order.request].strings[0]));
  const { stored, resultTxt, cid } = await storedOf(keys, orderId, w.chain.chainId, POX, typeof w.result === 'function' ? w.result(orderId) : w.result);
  if (cid !== null) w.kubo.serve(CAT, cid, resultTxt);
  const taskWallet = new ethers.Wallet(taskKey(keys.clientChallenge)).address;
  w.chain.actions.push((ctx) => {
    startOrder(w.pox, orderId, taskWallet, ctx);
    resultOrder(w.pox, orderId, stored, ctx);
  });
};

// `place`: whether the node places; `pinned`: the node that places, NODE
// where null; `post`: whether it posts the results of its orders.
export const flowWorld = async (t, ks, { place = true, pinned = null, post = true } = {}) => {
  const w = runnerWorld({ keySets: ks });
  w.kubo = new Kubo().install(t);
  w.placed = [];
  w.posted = new Set();
  w.records = [];
  w.result = { code: 0, text: 'ok' };
  w.nodeErrors = [];
  const getOrderResult = w.runner.getOrderResult.bind(w.runner);
  w.runner.getOrderResult = async (record) => {
    w.records.push(record);
    return getOrderResult(record);
  };
  w.clock.waits.push(() => {
    const { requests, orders } = w.pox.state;
    const id = requests.length - 1;
    if (place && id >= 0 && !w.placed.includes(id) && requests[id].status === 0) {
      w.placed.push(id);
      w.chain.actions.push((ctx) => placeOrder(w.pox, id, pinned || NODE, ctx.timestamp));
    }
    orders.forEach((order, orderId) => {
      if (!post || order.status !== 1 || w.posted.has(orderId)) return;
      w.posted.add(orderId);
      postResult(w, orderId).catch((error) => w.nodeErrors.push(error));
    });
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
