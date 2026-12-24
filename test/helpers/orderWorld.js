// An order in hand on the stand-in chain (runnerWorld.js): order 0 of
// request 0 of the runner's wallet, PROCESSING, and the record of its
// request on a runner of a Kubo API of the caller's own (kubo.js), whose
// keys it holds in memory; and its node, which starts the order and posts its
// result (poxModels.startOrder, resultOrder) at times of the test's clock.
import { ethers } from 'ethers';
import { NAMED, POX, WALLET, runnerWorld } from './runnerWorld.js';
import { resultOrder, startOrder } from './poxModels.js';
import { API, Kubo } from './kubo.js';
import { storedOf, taskKey } from './resultStandIn.js';
import { cidv1Raw } from '../../ipfs.js';
import { randomBytes, utf8Bytes } from '../../suite2Crypto.js';

export const NODE = ethers.getAddress(`0x${'22'.repeat(20)}`);
export const CHAIN = 8995;

// The keys of a request: its client challenge and its result key's seed.
export const newKeys = () => ({ clientChallenge: ethers.hexlify(randomBytes(32)).slice(2), seed: randomBytes(32) });

// { w, record, keys }: the world of `world` (runnerWorld's settings) with
// order 0 PROCESSING, approved and placed now, on a runner of the caller's
// API `kubo` (a new one installed for the test `t` where none is given).
export const orderOf = async (t, kubo = null, world = {}) => {
  const w = runnerWorld(world);
  w.kubo = kubo || new Kubo().install(t);
  await w.runner.initializeStorage(API);
  const keys = newKeys();
  const now = w.chain.blocks[w.chain.head].timestamp;
  w.pox.state.requests.push({
    owner: WALLET.toLowerCase(), hours: 1, status: 1, escrow: 10n ** 18n, taken: 0n, createdAt: now, createdBlock: 1, session: false,
    pinned: null, order: 0, strings: ['', '', '', ''], arguments: []
  });
  w.pox.state.orders.push({ owner: WALLET.toLowerCase(), node: NODE, request: 0, status: 1, placedAt: now, approvedAt: now, startTimeout: 900, outcome: 0 });
  w.chain.mine();
  const record = {
    ...w.runner.newRecord({ secureLock: 'demo' }), chainId: BigInt(CHAIN), pox: POX, account: WALLET, contracts: NAMED, orderId: 0, doRequestId: 0,
    node: NODE, clientChallenge: keys.clientChallenge, seed: keys.seed, challenge: { line: null, cid: cidv1Raw(utf8Bytes('the challenge line')), digest: null }
  };
  return { w, record, keys };
};

// `action()` once the test's clock is `seconds` past its time now.
export const at = (w, seconds, action) => {
  const when = w.clock.now() + seconds;
  let done = false;
  w.clock.waits.push((now) => {
    if (now >= when && !done) {
      done = true;
      action();
    }
  });
};

// The node starts order 0 after 10 s and posts its result `after` s on: the
// stored result of `keys` storedOf makes of `settings`, or `stored`.
// Answers { stored, resultTxt, cid }.
export const posts = async (w, keys, { stored = null, after: later = 30, ...settings } = {}) => {
  const made = stored === null ? await storedOf(keys, 0, CHAIN, POX, settings) : { stored, resultTxt: null, cid: null };
  const taskWallet = new ethers.Wallet(taskKey(keys.clientChallenge)).address;
  at(w, 10, () => w.chain.actions.push((ctx) => startOrder(w.pox, 0, taskWallet, ctx)));
  at(w, later, () => w.chain.actions.push((ctx) => resultOrder(w.pox, 0, made.stored, ctx)));
  return made;
};
