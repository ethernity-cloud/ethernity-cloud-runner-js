// A task's request up to its approved order, over the stand-in chain with
// the release's contracts (runnerWorld.js) and a Kubo API of the caller's
// own that the test stands in for (kubo.js): the settings and the strings
// refused before anything is read or sent, the reads of the terms, the files
// added and held to the runner's CIDs, the escrow covered (the balance
// inside the PoX first, the faucet, the token's approval for the whole
// escrow), the add, the wait for a node by orderOfDORequest and its cancel in
// chain time, the approval while the order's end lies far enough ahead and
// the rejection otherwise; an approval or a rejection the wallet's user
// refuses, and a rejection or a cancel that is not sent, for the fee ceiling
// or the node's answer to its estimate, with what stands of the request; an
// order its node rejected, and a request that is CANCELED, with what is told
// of its escrow; the reads that follow each send of the run, answered by a
// replica a block behind it. What follows the approval is a later step's: the wait for
// the result and its reading stand in for themselves here.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ethers } from 'ethers';
import { ECError, ECLog, ECStatus } from '../enums.js';
import {
  ADD_ATTEMPTS, APPROVAL_REFUSED, CAME_BACK, CAME_BACK_LESS, CAME_BACK_UNREAD, CANCEL_LOG_READS, CANCEL_UNSENT, CHAIN_POLL_SECONDS,
  CREDIT_REJECTION, ENDED_BEFORE_APPROVAL, IS_CANCELED, NO_STORAGE, NoNodeError, ONCE_ADMITTED, ONCE_ANSWERED, RECOVER, RECOVER_TASK, REJECTION_UNSENT, RequestError,
  UNAPPROVED_CANCELED, WAS_CANCELLED
} from '../runner.js';
import { CLAIMS_ON, LARGE_FILE, STILL_OPEN, TermsRefused, imageKey } from '../requestTerms.js';
import { FeeCeilingError, SendRefused, SendReverted } from '../sends.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { entrySealed } from '../entrySeal.js';
import { AT_BLOCK_ATTEMPTS, NotHeld, challengeOf } from '../chainReads.js';
import { cidv1Raw, pointerCid, unixfsCid } from '../ipfs.js';
import { bytesToHex } from '../suite2Crypto.js';
import { requestDigest, requestDigestKey } from '../taskDigest.js';
import { placeOrder, resultOrder, startOrder } from './helpers/poxModels.js';
import { Replica, Revert, noText, rpcError } from './helpers/chainStandIn.js';
import { storedOf, taskKey } from './helpers/resultStandIn.js';
import { COMPOSE_CID, IMAGE_CID, NAMED, POX, SECURELOCK, TOKEN, TRUSTEDZONE, WALLET, parameterSet, runnerWorld } from './helpers/runnerWorld.js';
import { API, CAT } from './helpers/kubo.js';
import { askingWallet } from './helpers/askingWallet.js';
import { CEILING_SENTENCE, feeRises, feeRisesAfter, onceEstimated, underCeiling } from './helpers/feeCeiling.js';
import { REASONS, unsent } from './helpers/unsentSends.js';
import { CODE, ETHER, NODE, OPTIONS, OTHER_NODE, RESOURCES, flowWorld, runOf, worldOrSkip } from './helpers/flowWorld.js';
import { counting, signWithNonce } from './helpers/nonceSigner.js';
import { specOrSkip } from './helpers/litvmSpec.js';

// The escrow of a request on RESOURCES and OPTIONS: the work 5 tETNY, 5 %,
// 2 % and the template's 10 % of it, and the world's chain fee.
const ESCROW = 5_850_000_000_000_000_000n + 10n ** 15n;
const ALLOWANCE = `${WALLET.toLowerCase()}|${POX.toLowerCase()}`;

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

// The block of the first transaction that called `name`.
const blockOf = (w, name) => {
  for (const hash of new Set(w.chain.sent)) {
    const tx = w.chain.transactions.get(hash);
    if (tx && tx.block !== null && w.chain.model(tx.to).iface.parseTransaction({ data: tx.data }).name === name) return w.chain.blocks[tx.block];
  }
  return null;
};

// ---- refused before anything is read or sent ----

test('a run is refused before anything is read or sent', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const cases = [
    [{ options: { v2: { ...OPTIONS.v2, maxBidPerCuHourWei: 1n } } }, 'options.v2 holds "maxBidPerCuHourWei", which this release does not read'],
    [{ code: new Uint8Array([1]) }, 'code must be a string, not Uint8Array'],
    [{ code: 'etny-sw|7|0x1' }, "the code begins with the reserved prefix 'etny-sw|'"],
    [{ options: { ...OPTIONS, inputData: 'ecld-handover-v2:rest' } }, "the input begins with the reserved prefix 'ecld-handover-v2:'"],
    [{ resources: { ...RESOURCES, execution: { durationHours: 0 } } }, 'execution.durationHours must be an integer between 1 and 65535']
  ];
  for (const [given, refusal] of cases) {
    const served = w.chain.served.length;
    const error = await runOf(w, given);
    assert.ok(error && error.message.includes(refusal), `${refusal}: ${error && error.message}`);
    assert.equal(w.chain.served.length, served, refusal);
  }
  assert.deepEqual(w.chain.sent, []);
  assert.deepEqual(w.kubo.added, []);
});

test("a run that names no API of the caller's own is refused", async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const w = runnerWorld({ keySets: ks });
  for (const storage of [null, 'intake']) {
    if (storage === 'intake') w.runner.initializePublicIntake();
    const error = await runOf(w);
    assert.equal(error.message, NO_STORAGE);
  }
  assert.ok(NO_STORAGE.includes('initializeStorage(url, undefined, undefined, token)'));
  assert.deepEqual(w.chain.sent, []);
});

test('a network serving requests by claims is refused', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.chain.model(NAMED.matching).state.claims = true;
  w.chain.mine();
  const error = await runOf(w);
  assert.equal(error.message, CLAIMS_ON);
  assert.deepEqual(w.chain.sent, []);
  assert.deepEqual(w.kubo.added, []);
});

test('a marked image is refused unless the settings take it', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.chain.model(NAMED.matching).state.marked[imageKey(IMAGE_CID)] = true;
  w.chain.mine();
  const error = await runOf(w);
  assert.ok(error.message.includes(`marks the image ${IMAGE_CID}`), error.message);
  assert.deepEqual(w.chain.sent, []);
  assert.equal(await runOf(w, { options: { ...OPTIONS, allowMarkedImage: true } }), null);
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
});

test('a pinned node that gets no order is refused before the add', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const standing = (inForce, bond, paused, offers) => ({
    record: [0n, 0, 0, 0, false, 0, ethers.ZeroHash, offers],
    terms: [inForce, bond, 0, 0, false, 0n, 0, paused]
  });
  for (const [node, refusal] of [
    [standing(false, true, false, [1]), 'holds no record in force'],
    [standing(true, true, false, []), 'holds no offer'],
    [standing(true, false, false, [1]), 'holds no bond'],
    [standing(true, true, true, [1]), 'is paused']
  ]) {
    const w = await flowWorld(t, ks);
    w.pox.state.nodes = { [NODE.toLowerCase()]: node };
    w.chain.mine();
    const error = await runOf(w, { node: NODE });
    assert.ok(error.message.includes(refusal), error.message);
    assert.deepEqual(w.chain.sent, []);
    assert.deepEqual(w.kubo.added, []);
  }
});

test('a file above the bound of the parameter set is refused unless the settings take it', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.chain.model(NAMED.matching).state.sets = [parameterSet({ fileMax: 3000 })];
  w.chain.mine();
  const input = 'x'.repeat(4000);
  const error = await runOf(w, { options: { ...OPTIONS, inputData: input } });
  assert.ok(error.message.includes(LARGE_FILE), error.message);
  assert.deepEqual(w.chain.sent, []);
  assert.equal(await runOf(w, { options: { ...OPTIONS, inputData: input, allowLargeFiles: true } }), null);
  assert.ok(w.events.some(([message, level]) => message === LARGE_FILE && level === ECLog.WARNING));
});

// ---- the storage ----

test('an API that answers another CID names nothing and nothing is sent', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.kubo.answers = ['bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'];
  const error = await runOf(w);
  assert.ok(error.message.includes('the pointer rule gives them'), error.message);
  assert.deepEqual(w.chain.sent, []);
});

test('a 429 once is tried again and the run goes on', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.kubo.answers = [429];
  assert.equal(await runOf(w), null);
  assert.equal(w.kubo.added.length, 2);
});

test('a refusal of the API ends the run before the add', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  for (const status of [400, 403, 404, 413]) {
    const w = await flowWorld(t, ks);
    w.kubo.answers = [status];
    const error = await runOf(w);
    assert.ok(error.message.includes(`(${status}`), error.message);
    if (status === 403) assert.ok(error.message.includes('initializeStorage(url, undefined, undefined, token)'));
    assert.deepEqual(w.chain.sent, []);
    assert.deepEqual(w.pox.state.requests, []);
  }
});

test('answers of the API that take no byte for ten minutes end the run', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.kubo.answers = Array(1000).fill(503);
  const error = await runOf(w);
  assert.ok(error.message.includes('took no add for 600 s'), error.message);
  assert.deepEqual(w.chain.sent, []);
});

// ---- the add ----

test('a task is added on its terms and its order approved', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  assert.equal(await runOf(w), null);
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
  const [request] = w.pox.state.requests;
  assert.deepEqual(request.arguments, [[1n, 2n, 40n, 1n, 2n, 2n, 0n], 100n, 1n, 1n, 5n * ETHER, 0n, ETHER, 0n, 0n]);
  assert.equal(request.escrow, ESCROW);
  const [metadata1, metadata2, , metadata4] = request.strings;
  const [record] = w.records;
  assert.deepEqual(metadata1.split(':').slice(1, 4), [IMAGE_CID, TRUSTEDZONE, COMPOSE_CID]);
  assert.equal(metadata1.split(':')[4], record.challenge.cid);
  assert.equal(metadata4, '');
  assert.deepEqual(w.kubo.added.map((content) => unixfsCid(content)), [metadata1.split(':')[4], metadata2.split(':')[1]]);
  assert.ok(w.kubo.headers.every((headers) => headers.authorization === 'writer-token'));
  assert.ok(w.kubo.urls.every((url) => url === `${API}/api/v0/add?cid-version=1&raw-leaves=true&chunker=size-262144`));
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', '_approveOrder']);
  // The approved order ran to the result its node posted: CLOSED.
  assert.equal(w.pox.state.orders[0].status, 2);
  assert.deepEqual([record.doRequestId, record.orderId, record.node], [0, 0, NODE]);
  assert.ok(w.events.some(([message]) => message === `Request 0 is on chain; escrow ${ESCROW} wei, 0 of it from the balance inside the PoX.`));
});

test('the balance inside the PoX pays first and the token is approved for the whole escrow', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.pox.state.ledger[WALLET.toLowerCase()] = 2n * ETHER;
  w.chain.mine();
  assert.equal(await runOf(w), null);
  const [request] = w.pox.state.requests;
  assert.equal(request.taken, 2n * ETHER);
  assert.equal(w.chain.model(TOKEN).state.balances[WALLET.toLowerCase()], 10n ** 24n - (ESCROW - 2n * ETHER));
  assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], 0n);
  assert.ok(w.events.some(([message]) => message === `Approving the PoX ${POX} for the escrow of ${ESCROW} wei of tETNY`));
});

test('an allowance that covers what the ledger leaves is not approved again', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.chain.model(TOKEN).state.allowances[ALLOWANCE] = 10n ** 21n;
  w.chain.mine();
  assert.equal(await runOf(w), null);
  assert.deepEqual(w.chain.sentNames(), ['addDORequestV2', '_approveOrder']);
});

test('a wallet below the escrow draws the faucet first', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.chain.model(TOKEN).state.balances[WALLET.toLowerCase()] = 0n;
  w.chain.mine();
  assert.equal(await runOf(w), null);
  assert.deepEqual(w.chain.sentNames().slice(0, 3), ['faucet', 'approve', 'addDORequestV2']);
  assert.ok(w.events.some(([message]) => message === "The wallet holds 0 wei of tETNY; it draws the token's faucet."));
});

test('a wallet the faucet leaves below the escrow is refused with both figures', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const token = w.chain.model(TOKEN);
  token.state.balances[WALLET.toLowerCase()] = 0n;
  token.sends.faucet = (s, args, ctx) => {
    s.balances[ctx.from] = (s.balances[ctx.from] || 0n) + 1n;
    return true;
  };
  w.chain.mine();
  const error = await runOf(w);
  assert.ok(error.message.includes('holds 0 wei inside the PoX and 1 wei of tETNY'), error.message);
  assert.deepEqual(w.chain.sentNames(), ['faucet']);
});

test('an allowance another run used between the approval and the add is approved anew', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const used = [];
  w.chain.sendHooks.push((hash, handed) => {
    // The second transaction of the run is its add: another run of the wallet has used the allowance.
    if (new Set(w.chain.sent).size === 2 && handed === 0 && !used.length) {
      used.push(hash);
      w.chain.model(TOKEN).state.allowances[ALLOWANCE] = 0n;
    }
    return null;
  });
  assert.equal(await runOf(w), null);
  assert.equal(w.chain.receipts.get(used[0]).status, '0x0');
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', 'approve', 'addDORequestV2', '_approveOrder']);
  assert.equal(w.pox.state.requests.length, 1);
});

test('a balance inside the PoX that pays the whole escrow is drawn on alone: nothing is approved or pulled, and the allowance stands', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.pox.state.ledger[WALLET.toLowerCase()] = ESCROW + ETHER;
  w.chain.model(TOKEN).state.allowances[ALLOWANCE] = 7n;
  w.chain.mine();
  assert.equal(await runOf(w), null);
  assert.deepEqual(w.chain.sentNames(), ['addDORequestV2', '_approveOrder']);
  assert.equal(w.pox.state.requests[0].taken, ESCROW);
  assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], ETHER);
  assert.equal(w.chain.model(TOKEN).state.balances[WALLET.toLowerCase()], 10n ** 24n);
  assert.equal(w.chain.model(TOKEN).state.allowances[ALLOWANCE], 7n);
  assert.ok(!w.events.some(([message]) => message.startsWith('Approving the PoX')));
});

test('an allowance at or above what the add pulls and below the escrow is not approved again, and what the add leaves of it stands: the sends of runner-terms.json allowance-covers-the-pull', async (t) => {
  const w = await worldOrSkip(t);
  const terms = specOrSkip(t, 'runner-terms.json');
  if (!w || !terms) return;
  w.pox.state.ledger[WALLET.toLowerCase()] = 2n * ETHER;
  const pulled = ESCROW - 2n * ETHER;
  w.chain.model(TOKEN).state.allowances[ALLOWANCE] = pulled + 5n;
  w.chain.mine();
  assert.ok(pulled + 5n < ESCROW);
  assert.equal(await runOf(w), null);
  assert.deepEqual(w.chain.sentNames(), ['addDORequestV2', '_approveOrder']);
  // The sends before the order's approval: runner-terms.json
  // allowance-covers-the-pull, the add alone.
  const covered = terms.cases.find((c) => c.name === 'allowance-covers-the-pull');
  assert.equal(covered.settings.allowanceCovers, true);
  assert.deepEqual(w.chain.sentNames().slice(0, w.chain.sentNames().indexOf('_approveOrder')), covered.expected.sends);
  assert.equal(w.chain.model(TOKEN).state.allowances[ALLOWANCE], 5n);
  assert.equal(w.chain.model(TOKEN).state.balances[WALLET.toLowerCase()], 10n ** 24n - pulled);
});

test('on an entry whose faucet gives only below a balance, a wallet below the pull that holds that balance draws no faucet and is refused, and one that holds less draws it', async (t) => {
  // A bid of 200 tETNY a CU-hour: an escrow above 100 tETNY.
  const options = { v2: { maxPricePerCuHourWei: 200n * ETHER } };
  for (const [held, draws] of [[150n * ETHER, false], [50n * ETHER, true]]) {
    const w = await worldOrSkip(t);
    if (!w) return;
    w.runner.entry = { ...w.runner.entry, faucetBelow: 100 };
    w.chain.model(TOKEN).state.balances[WALLET.toLowerCase()] = held;
    w.chain.mine();
    const error = await runOf(w, { options });
    if (draws) {
      assert.equal(error, null);
      assert.deepEqual(w.chain.sentNames().slice(0, 3), ['faucet', 'approve', 'addDORequestV2']);
      continue;
    }
    assert.ok(error instanceof TermsRefused, error && error.message);
    const escrow = BigInt(/the escrow is (\d+) wei/.exec(error.message)[1]);
    assert.ok(escrow > held);
    assert.ok(error.message.includes(`the escrow is ${escrow} wei, and the wallet ${WALLET} holds 0 wei inside the PoX and ${held} wei of tETNY: a transfer of ${escrow - held} wei of tETNY or more covers it`), error.message);
    assert.deepEqual(w.chain.sentNames(), []);
  }
});

test('an add reverted three times, the funds moved between the tries, ends the run with the third\'s error and is not tried a fourth time', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const adds = [];
  w.chain.sendHooks.push((hash, handed, tx) => {
    // Each add, once handed over: another run of the wallet has used the allowance.
    if (handed === 0 && w.pox.iface.parseTransaction({ data: tx.data }).name === 'addDORequestV2') {
      adds.push(hash);
      w.chain.model(TOKEN).state.allowances[ALLOWANCE] = 0n;
    }
    return null;
  });
  const error = await runOf(w);
  assert.ok(error instanceof SendReverted, error && error.message);
  assert.equal(error.transactionHash, adds[2]);
  assert.equal(ADD_ATTEMPTS, 3);
  assert.equal(adds.length, ADD_ATTEMPTS);
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', 'approve', 'addDORequestV2', 'approve', 'addDORequestV2']);
  assert.deepEqual(w.pox.state.requests, []);
});

test('an escrow above options.v2.escrowWei is refused', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const error = await runOf(w, { options: { v2: { ...OPTIONS.v2, escrowWei: ETHER } } });
  assert.ok(error.message.includes('above options.v2.escrowWei'), error.message);
  assert.deepEqual(w.pox.state.requests, []);
});

test('the open requests of the wallet are told before another add', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  const wait = w.runner.waitForOrder.bind(w.runner);
  let first = true;
  w.runner.waitForOrder = async (record, since) => {
    if (first) {
      first = false;
      throw new Error('the wait ends here');
    }
    return wait(record, since);
  };
  // The first run adds request 0 and ends before a node takes it: the request stays open.
  const error = await runOf(w);
  assert.ok(error instanceof RequestError && error.doRequestId === 0, error.message);
  assert.equal(w.pox.state.requests[0].status, 0);
  w.events.length = 0;
  await runOf(w, { options: { ...OPTIONS, orderWaitSeconds: 60 } });
  assert.ok(w.events.some(([message, level]) => message === STILL_OPEN(0, ESCROW) && level === ECLog.WARNING));
});

// ---- the wait and the approval ----

test('a request no node takes is cancelled in chain time and its escrow is in the ledger', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  const error = await runOf(w, { options: { ...OPTIONS, orderWaitSeconds: 300 } });
  assert.equal(error.message, 'Request 0 was cancelled; its escrow is in your balance inside the PoX.');
  assert.equal(error.code, ECError.NO_NODE);
  assert.deepEqual([error.doRequestId, error.orderId], [0, null]);
  const [request] = w.pox.state.requests;
  assert.equal(request.status, 2);
  assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], ESCROW);
  assert.ok(blockOf(w, '_cancelDORequest').timestamp >= request.createdAt + 300 + 60);
});

test('the wait over a standstill of the chain cancels in chain time alone', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  const stood = {};
  w.clock.waits.push((now) => {
    const [request] = w.pox.state.requests;
    // No block is made for 900 s once the add has settled.
    if (!('from' in stood) && request && w.chain.head >= request.createdBlock + 10) {
      stood.from = now;
      w.chain.every = null;
    } else if ('from' in stood && !('to' in stood) && now - stood.from >= 900) {
      stood.to = now;
      stood.sent = w.chain.sentNames();
      w.chain.lastAuto = now;
      w.chain.every = 5;
    }
  });
  const error = await runOf(w, { options: { ...OPTIONS, orderWaitSeconds: 60 } });
  assert.equal(error.message, 'Request 0 was cancelled; its escrow is in your balance inside the PoX.');
  assert.deepEqual(stood.sent, ['approve', 'addDORequestV2']);
  assert.ok(blockOf(w, '_cancelDORequest').timestamp >= stood.to + 60);
});

const OTHER_IMAGE = `v3:QmOther:${TRUSTEDZONE}:QmOtherCompose:${pointerCid(2, createHash('sha256').update('other').digest())}:`;

// Once the add has settled, a reorganization of the chain gives id 0 to
// another add, whose image string is `image`, a text or its bytes, and names
// another challenge, and, where `moved`, this run's request comes back as
// id 1; a node places an order on id 0 and, where `moved`, OTHER_NODE one on
// id 1, in the same block.
const reorganization = (w, moved, image = OTHER_IMAGE) => {
  w.clock.waits.push(() => {
    const [request] = w.pox.state.requests;
    if (request && !w.placed.length && w.chain.head >= request.createdBlock + 10) {
      w.placed.push(0);
      w.chain.actions.push((ctx) => {
        const s = w.pox.state;
        const first = s.requests[0];
        if (moved) {
          s.requests.push({ ...structuredClone(first), createdBlock: ctx.block, status: 0 });
          ctx.emit(POX, '_addDORequestEV', [ethers.getAddress(first.owner), 1]);
          ctx.emit(POX, 'DORequestData', [1, ...first.strings]);
        }
        first.createdBlock = ctx.block;
        first.strings = [image, ...first.strings.slice(1)];
        ctx.emit(POX, 'DORequestData', [0, ...first.strings]);
        placeOrder(w.pox, 0, NODE, ctx.timestamp);
        if (moved) placeOrder(w.pox, 1, OTHER_NODE, ctx.timestamp);
      });
    }
  });
};

test('an id a reorganization gave to another request is looked for again and its order approved', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  reorganization(w, true);
  assert.equal(await runOf(w), null);
  const [record] = w.records;
  assert.deepEqual([record.doRequestId, record.orderId], [1, 1]);
  assert.deepEqual(w.pox.state.orders.map((o) => o.status), [0, 2]);
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', '_approveOrder']);
});

test('an id a reorganization gave to another request with no request of the challenge approves nothing', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  reorganization(w, false);
  const error = await runOf(w);
  assert.ok(error.message.startsWith("The request's id names another request after a reorganization"), error.message);
  assert.ok(error instanceof RequestError && error.doRequestId === 0);
  assert.equal(w.chain.sentNames().includes('_approveOrder'), false);
});

test('an id a reorganization gave to a request whose image string is no UTF-8 text has the run\'s own request looked for, past that one: found, its order is approved; not found, the run ends and approves nothing', async (t) => {
  for (const moved of [true, false]) {
    const w = await worldOrSkip(t, { place: false });
    if (!w) return;
    reorganization(w, moved, noText(`v3:QmOther:${TRUSTEDZONE}:QmOtherCompose:`, `${OTHER_IMAGE.split(':')[4].slice(1)}:`));
    // A run that has not ended by then ends with the error of a closed
    // runner.
    const from = w.clock.now();
    w.clock.waits.push((now) => { if (now - from >= 1800) w.runner.close(); });
    const error = await runOf(w);
    if (moved) {
      assert.equal(error, null, error && error.message);
      const [record] = w.records;
      assert.deepEqual([record.doRequestId, record.orderId], [1, 1]);
      assert.deepEqual(w.pox.state.orders.map((o) => o.status), [0, 2]);
      assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', '_approveOrder']);
    } else {
      assert.ok(error instanceof RequestError && error.doRequestId === 0, error && error.message);
      assert.ok(error.message.startsWith("The request's id names another request after a reorganization"), error.message);
      assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2']);
    }
  }
});

test("a cancel a node's placement overtakes takes the order", async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  const mine = w.chain.mine.bind(w.chain);
  w.chain.mine = (count = 1) => {
    // The node's placement is mined before the cancel, in the same block.
    const names = [...w.chain.pool.values()].map((tx) => w.chain.model(tx.to).iface.parseTransaction({ data: tx.data }).name);
    if (names.includes('_cancelDORequest') && !w.placed.length) {
      w.placed.push(0);
      w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp));
    }
    mine(count);
  };
  assert.equal(await runOf(w, { options: { ...OPTIONS, orderWaitSeconds: 60 } }), null);
  assert.equal(w.pox.state.orders[0].status, 2);
  assert.equal(w.pox.state.requests[0].status, 1);
});

test('an order whose end is too near is rejected and the request waits for another node', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  w.clock.waits.push(() => {
    const { requests, orders } = w.pox.state;
    if (requests.length && !w.placed.length) {
      w.placed.push(0);
      // The first order declares a start time-out of the request's whole hour.
      w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp, 3600));
    } else if (w.placed.length === 1 && orders.length && orders[0].outcome === 4) {
      w.placed.push(1);
      w.chain.actions.push((ctx) => placeOrder(w.pox, 0, OTHER_NODE, ctx.timestamp));
    }
  });
  assert.equal(await runOf(w), null);
  assert.equal(w.pox.state.orders[0].outcome, 4);
  assert.equal(w.pox.state.orders[1].status, 2);
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', 'rejectOrder', '_approveOrder']);
});

test('a run whose wallet\'s user refuses the rejection of an order too near ends with that refusal after one ask, its request named; cancelRequest, its rejection refused, ends with it as well: the order stays OPEN, its request booked with its escrow', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  const wallet = askingWallet(w, w.runner, ['rejectOrder']);
  w.clock.waits.push(() => {
    if (!w.pox.state.requests.length || w.placed.length) return;
    w.placed.push(0);
    // The order declares a start time-out of the request's whole hour.
    w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp, 3600));
  });
  const refused = 'The rejection of order 0: the transaction was not taken (the wallet refused it). Nothing was sent.';
  const ended = await runOf(w);
  assert.ok(ended instanceof RequestError, ended && ended.message);
  assert.equal(ended.message, `${refused} Request 0 holds its escrow: ${RECOVER_TASK}`);
  assert.deepEqual([ended.doRequestId, ended.orderId], [0, 0]);
  assert.ok(ended.cause instanceof SendRefused && ended.cause.byWallet);
  assert.deepEqual(wallet.asked, ['approve', 'addDORequestV2', 'rejectOrder']);

  const error = await w.runner.cancelRequest(0).catch((e) => e);
  assert.ok(error instanceof SendRefused, error && error.message);
  assert.equal(error.message, refused);
  assert.deepEqual([error.byWallet, error.cause], [true, wallet.refusals[1]]);
  assert.deepEqual(wallet.asked, ['approve', 'addDORequestV2', 'rejectOrder', 'rejectOrder']);
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2']);
  assert.deepEqual([w.pox.state.orders[0].status, w.pox.state.requests[0].status, w.pox.state.requests[0].escrow], [0, 1, ESCROW]);
});

test('a run and a session\'s run whose approval the wallet\'s user refuses end after one ask with an error that names the order, which stands OPEN, its request and the calls that approve it and that return the escrow', async (t) => {
  for (const [session, call] of [[false, 'attachTask'], [true, 'attachSession']]) {
    const w = await worldOrSkip(t);
    if (!w) return;
    const wallet = askingWallet(w, w.runner, ['_approveOrder']);
    const error = await endOfRun(w, session);
    assert.ok(error instanceof RequestError && !(error instanceof NoNodeError), error && error.message);
    assert.equal(error.message, `The approval of order 0: the transaction was not taken (the wallet refused it). Nothing was sent. Order 0 of request 0 stands OPEN until it is approved or its start time-out passes, after which its node may reject it: ${call}(0) approves it, and cancelRequest(0) rejects it and cancels the request.`);
    assert.deepEqual([error.doRequestId, error.orderId], [0, 0]);
    assert.ok(error.cause instanceof SendRefused && error.cause.byWallet);
    assert.equal(error.cause.cause, wallet.refusals[0]);
    assert.deepEqual(wallet.asked, ['approve', 'addDORequestV2', '_approveOrder']);
    assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2']);
    assert.equal(w.runner.getStatus(), ECStatus.ERROR);
    const [request] = w.pox.state.requests;
    assert.deepEqual([w.pox.state.orders[0].status, request.status], [0, 1]);
    const { escrow } = request;
    assert.equal(await w.runner.cancelRequest(0), true);
    assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], escrow);
  }
});

// The start time-out of the orders the tests place, in seconds
// (poxModels.placeOrder), and what the gas table credits a node for its two
// sends of an order it rejects, in wei.
const START_TIMEOUT = 900;
const NODE_CREDIT = 3n * 10n ** 14n;

// The test's clock `seconds` on with no block between.
const standstill = (w, seconds) => {
  w.clock.at += seconds;
  w.chain.lastAuto = w.clock.at;
};

// NODE places its order on request 0 once it is on chain, and rejects it
// once its start time-out has passed, `credit` wei its credit by the gas
// table: the chain makes no block from the run's first approval on until
// then, and the rejection is mined ahead of the approval in one block.
// `w.rejectedAt` keeps the clock's time of the rejection's hand-over.
const rejectedByItsNode = (w, credit) => {
  w.pox.state.nodeCredit = credit;
  w.clock.waits.push(() => {
    if (!w.pox.state.requests.length || w.placed.length) return;
    w.placed.push(0);
    w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp));
  });
  w.chain.aheadOf('_approveOrder', () => {
    standstill(w, START_TIMEOUT);
    w.rejectedAt = w.clock.now();
    w.chain.sendAs(NODE, POX, 'rejectOrder', [0]);
  });
};

test('an order its node rejected sends the run back to the wait, where the rejection credits the node nothing and leaves the request AVAILABLE', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  rejectedByItsNode(w, 0n);
  w.clock.waits.push(() => {
    const { requests, orders } = w.pox.state;
    if (w.placed.length !== 1 || !orders.length || orders[0].outcome !== 4) return;
    assert.deepEqual([requests[0].status, requests[0].escrow], [0, ESCROW]);
    w.placed.push(1);
    w.chain.actions.push((ctx) => placeOrder(w.pox, 0, OTHER_NODE, ctx.timestamp));
  });
  assert.equal(await runOf(w), null);
  assert.equal(w.pox.state.orders[1].node, OTHER_NODE);
  assert.equal(w.pox.state.orders[1].status, 2);
  assert.ok(w.events.some(([message]) => message === 'Order 0 ended unapproved; the request waits for another node.'));
  // The task is not sent again: the rejection left its request open.
  assert.equal(w.chain.sentNames().filter((name) => name === 'addDORequestV2').length, 1);
  assert.equal(w.pox.state.requests.length, 1);
});

test('an order its node rejected ends the run as a cancelled request\'s where the rejection credits the node: no cancel is sent, no other node is waited for, and the error states the refund and the credit', async (t) => {
  for (const table of [NODE_CREDIT, ESCROW + 1n]) {
    const w = await worldOrSkip(t, { place: false });
    if (!w) return;
    rejectedByItsNode(w, table);
    const credit = table < ESCROW ? table : ESCROW;
    const error = await runOf(w);
    assert.ok(error instanceof NoNodeError, error && error.message);
    assert.equal(error.code, ECError.NO_NODE);
    assert.deepEqual([error.doRequestId, error.orderId], [0, 0]);
    assert.equal(error.message, UNAPPROVED_CANCELED(0, 0, CAME_BACK_LESS(0, ESCROW - credit, credit)));
    assert.equal(w.runner.getStatus(), ECStatus.ERROR);
    assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', '_approveOrder']);
    assert.ok(w.clock.now() - w.rejectedAt <= 30, `${w.clock.now() - w.rejectedAt} s`);
    assert.equal(w.pox.state.requests.length, 1, 'the task is not sent again');
    assert.deepEqual([w.pox.state.requests[0].status, w.pox.state.requests[0].escrow], [2, 0n]);
    assert.deepEqual([w.pox.state.ledger[WALLET.toLowerCase()], w.pox.state.ledger[NODE.toLowerCase()]], [ESCROW - credit, credit]);
  }
  assert.equal(UNAPPROVED_CANCELED(4, 2, CAME_BACK_LESS(4, 70n, 30n)), "Order 4 ended unapproved. Request 2 is canceled; the node of order 4 rejected that order, which was not approved, and so ended the request: 30 wei of the request's escrow went to the node, for the gas of its placement and its rejection, and the rest, 70 wei, is in your balance inside the PoX.");
});

test('a wait for a node ends where it reads the request CANCELED, and sends no cancel: by its order\'s node, with the refund and the credit, or by its data owner, with the whole escrow', async (t) => {
  for (const by of [NODE, WALLET]) {
    const w = await worldOrSkip(t, { place: false });
    if (!w) return;
    w.pox.state.nodeCredit = NODE_CREDIT;
    // The order's placement and the end of its request between two reads of
    // the wait.
    w.clock.waits.push(() => {
      const [request] = w.pox.state.requests;
      if (!request || w.placed.length || w.chain.head < request.createdBlock + 3) return;
      w.placed.push(0);
      w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp));
      w.chain.mine();
      standstill(w, START_TIMEOUT);
      w.chain.sendAs(by, POX, 'rejectOrder', [0]);
      if (by === WALLET) w.chain.sendAs(by, POX, '_cancelDORequest', [0]);
      w.chain.mine();
      w.rejectedAt = w.clock.now();
    });
    const error = await runOf(w);
    assert.ok(error instanceof NoNodeError, error && error.message);
    assert.equal(error.code, ECError.NO_NODE);
    assert.deepEqual([error.doRequestId, error.orderId], [0, 0]);
    assert.equal(error.message, IS_CANCELED(0, by === NODE ? CAME_BACK_LESS(0, ESCROW - NODE_CREDIT, NODE_CREDIT) : CAME_BACK));
    assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], by === NODE ? ESCROW - NODE_CREDIT : ESCROW);
    assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2']);
    assert.ok(w.clock.now() - w.rejectedAt <= 30, `${w.clock.now() - w.rejectedAt} s`);
  }
  assert.equal(IS_CANCELED(3, CAME_BACK), 'Request 3 is canceled; its escrow is in your balance inside the PoX.');
});

// What the FeeCeilingError of a cancel of request 0 tells of it: with the
// call that cancels it, and from cancelRequest() itself without.
const STANDS = `${CEILING_SENTENCE} Request 0 stands AVAILABLE with its escrow.`;
const STANDS_WITH_CALL = `${CEILING_SENTENCE} Request 0 stands AVAILABLE with its escrow: cancelRequest(0) cancels it once the ceiling admits the send.`;

// Request 0 of `w` as a cancel above the ceiling leaves it, AVAILABLE with
// its whole escrow; then the cancel of it under a ceiling that admits it,
// which returns that escrow.
const cancelledUnderHigherCeiling = async (w) => {
  const standing = () => [w.pox.state.requests[0].status, w.pox.state.ledger[WALLET.toLowerCase()] ?? 0n];
  const { escrow } = w.pox.state.requests[0];
  assert.ok(escrow >= ESCROW, String(escrow));
  assert.deepEqual(standing(), [0, 0n]);
  w.runner.setMaxFeePerGas(100);
  assert.equal(await w.runner.cancelRequest(0), true);
  assert.deepEqual(standing(), [2, escrow]);
};

test('a run and a session\'s run whose wait finds no node, before any order or after the run\'s own rejection, and whose cancel the fee ceiling refuses, end with the ceiling\'s error, which names the request, its rejected order and the call that cancels it: the request AVAILABLE with its whole escrow', async (t) => {
  for (const session of [false, true]) {
    for (const rejects of [false, true]) {
      const w = await worldOrSkip(t, { place: false });
      if (!w) return;
      underCeiling(w, w.runner);
      feeRisesAfter(w, rejects ? 'rejectOrder' : 'addDORequestV2');
      w.clock.waits.push(() => {
        if (!rejects || !w.pox.state.requests.length || w.placed.length) return;
        w.placed.push(0);
        // The order declares a start time-out of the request's whole hour.
        w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp, 3600));
      });
      const options = { ...OPTIONS, orderWaitSeconds: 300 };
      const error = session
        ? await w.runner.runSession(RESOURCES, SECURELOCK, CODE, '', null, options).catch((e) => e)
        : await runOf(w, { options });
      const name = `${session} ${rejects}`;
      assert.ok(error instanceof FeeCeilingError, `${name}: ${error && error.message}`);
      assert.equal(error.message, STANDS_WITH_CALL, name);
      assert.deepEqual([error.doRequestId, error.orderId], [0, rejects ? 0 : null], name);
      assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', ...(rejects ? ['rejectOrder'] : [])], name);
      assert.equal(w.runner.getStatus(), ECStatus.ERROR);
      assert.equal(w.events.filter(([message]) => message === error.message).length, 1);
      await cancelledUnderHigherCeiling(w);
    }
  }
});

test('a run whose request a node books by the time the fee ceiling refuses its cancel goes on with that node\'s order', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  underCeiling(w, w.runner);
  feeRisesAfter(w, 'addDORequestV2');
  onceEstimated(w, '_cancelDORequest', () => {
    w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp));
    w.chain.mine();
    const fallsAt = w.clock.now() + 60;
    w.clock.waits.push((now) => { if (now >= fallsAt) w.chain.baseFee = 10n ** 9n; });
  });
  assert.equal(await runOf(w, { options: { ...OPTIONS, orderWaitSeconds: 300 } }), null);
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', '_approveOrder']);
  assert.equal(w.pox.state.orders[0].status, 2);
});

test('cancelRequest whose cancel the fee ceiling refuses, of a request AVAILABLE or after the rejection of its open order, ends with the ceiling\'s error, which names the request and the order rejected: the request AVAILABLE with its whole escrow', async (t) => {
  for (const ordered of [false, true]) {
    const w = await worldOrSkip(t, { place: ordered });
    if (!w) return;
    underCeiling(w, w.runner);
    if (ordered) {
      assert.equal(await placedOnly(w), null);
      feeRisesAfter(w, 'rejectOrder');
    } else {
      const { waitForOrder } = w.runner;
      w.runner.waitForOrder = async () => { throw new Error('the wait ends here'); };
      assert.ok((await runOf(w)).message.startsWith('the wait ends here'));
      w.runner.waitForOrder = waitForOrder;
      feeRises(w);
    }
    const error = await w.runner.cancelRequest(0).catch((e) => e);
    assert.ok(error instanceof FeeCeilingError, `${ordered}: ${error && error.message}`);
    assert.equal(error.message, STANDS);
    assert.deepEqual([error.doRequestId, error.orderId], [0, ordered ? 0 : null]);
    assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', ...(ordered ? ['rejectOrder'] : [])]);
    await cancelledUnderHigherCeiling(w);
  }
});

// What the error of a send that is not sent (unsentSends.js) says stands: the
// OPEN order `order` of request 0, and the request AVAILABLE, each with the
// call that returns the escrow.
const openStands = (order, once) => `Order ${order} stands OPEN and books request 0 with its escrow: cancelRequest(0) rejects it and cancels the request ${once}.`;
const availableStands = (once) => `Request 0 stands AVAILABLE with its escrow: cancelRequest(0) cancels it ${once}.`;

// Order `orderId` of request 0 of `w` as a rejection not sent leaves it,
// OPEN, the request booked by it with its whole escrow (null: the request as
// a cancel not sent leaves it, AVAILABLE with that escrow); then, `send`
// admitted, cancelRequest() of the request, which returns that escrow.
const returnedOnceSent = async (w, send, orderId) => {
  const [request] = w.pox.state.requests;
  const { escrow } = request;
  assert.ok(escrow >= ESCROW, String(escrow));
  assert.deepEqual([request.status, w.pox.state.ledger[WALLET.toLowerCase()] ?? 0n], [orderId === null ? 0 : 1, 0n]);
  if (orderId !== null) assert.deepEqual([request.order, w.pox.state.orders[orderId].status], [orderId, 0]);
  send.admit();
  assert.equal(await w.runner.cancelRequest(0), true);
  const [after] = w.pox.state.requests;
  assert.deepEqual([after.status, after.escrow, w.pox.state.ledger[WALLET.toLowerCase()]], [2, 0n, escrow]);
  if (orderId !== null) assert.equal(w.pox.state.orders[orderId].outcome, 4);
};

// NODE places one order on request 0 of `w` once it is on chain, its start
// time-out `startTimeout`: one of the request's whole hour leaves the
// order's end too near to run from its placement on.
const placesOnce = (w, startTimeout = 3600) => w.clock.waits.push(() => {
  if (!w.pox.state.requests.length || w.placed.length) return;
  w.placed.push(0);
  w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp, startTimeout));
});

// The error a run of `w`, or a session's run where `session`, ends with.
const endOfRun = (w, session, options = OPTIONS) => (session
  ? w.runner.runSession(RESOURCES, SECURELOCK, CODE, '', null, options).catch((e) => e)
  : runOf(w, { options }));

test('a run and a session\'s run whose rejection of an order too near is not sent, for the fee ceiling or for the node\'s error answer to its gas estimate, end with that reason and what stands, the order OPEN and its request booked with its escrow; once it is sent, cancelRequest returns the whole escrow', async (t) => {
  for (const reason of REASONS) {
    for (const session of [false, true]) {
      const w = await worldOrSkip(t, { place: false });
      if (!w) return;
      placesOnce(w);
      const send = unsent(w, w.runner, reason, 'rejectOrder');
      send.beginAfter('addDORequestV2');
      const error = await endOfRun(w, session);
      send.held(error, 'The rejection of order 0', openStands(0, send.once), [0, 0]);
      assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2'], `${reason} ${session}`);
      assert.equal(w.runner.getStatus(), ECStatus.ERROR);
      assert.equal(w.events.filter(([message]) => message === error.message).length, 1);
      await returnedOnceSent(w, send, 0);
    }
  }
});

test('a run and a session\'s run whose approvals the fee ceiling refuses until the order\'s end is too near end with the ceiling\'s error of its rejection, which names the order, the request it books and the call that returns the escrow', async (t) => {
  for (const session of [false, true]) {
    const w = await worldOrSkip(t, { place: false });
    if (!w) return;
    // The order's end is too near from 100 s after its placement on.
    placesOnce(w, 2900);
    const send = unsent(w, w.runner, 'ceiling', 'rejectOrder');
    send.beginAfter('addDORequestV2');
    const error = await endOfRun(w, session);
    send.held(error, null, openStands(0, send.once), [0, 0]);
    assert.ok(w.events.filter(([message]) => message.startsWith('The approval of order 0 was not sent: ')).length > 10);
    assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2']);
    await returnedOnceSent(w, send, 0);
  }
});

test('cancelRequest whose rejection of the open order, the first or one a node places in the block of the first rejection, is not sent ends with the reason and what stands of that order and the request; once it is sent, it returns the whole escrow', async (t) => {
  for (const reason of REASONS) {
    for (const second of [false, true]) {
      const w = await worldOrSkip(t);
      if (!w) return;
      const send = unsent(w, w.runner, reason, 'rejectOrder');
      assert.equal(await placedOnly(w), null);
      if (second) {
        const { rejectOrder } = w.pox.sends;
        w.pox.sends.rejectOrder = (s, args, ctx) => {
          rejectOrder(s, args, ctx);
          if (ctx.gasPrice !== null && s.orders.length === 1) placeOrder(w.pox, 0, OTHER_NODE, ctx.timestamp);
        };
        send.beginAfter('rejectOrder');
      } else {
        send.begin();
      }
      const error = await w.runner.cancelRequest(0).catch((e) => e);
      const orderId = second ? 1 : 0;
      send.held(error, `The rejection of order ${orderId}`, openStands(orderId, send.once), [0, orderId]);
      assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', ...(second ? ['rejectOrder'] : [])], `${reason} ${second}`);
      await returnedOnceSent(w, send, orderId);
    }
  }
});

test('cancelRequest whose rejection is not sent of an order another send approved by then says that it runs, and of one its node rejected tells what came back and answers true', async (t) => {
  for (const reason of REASONS) {
    for (const then of ['approved', 'rejected']) {
      const w = await worldOrSkip(t, { post: false });
      if (!w) return;
      w.pox.state.nodeCredit = NODE_CREDIT;
      const send = unsent(w, w.runner, reason, 'rejectOrder', () => {
        w.chain.sendAs(NODE, POX, then === 'approved' ? '_approveOrder' : 'rejectOrder', [0]);
        w.chain.mine();
      });
      assert.equal(await placedOnly(w), null);
      standstill(w, START_TIMEOUT);
      w.chain.mine();
      send.begin();
      const answered = await w.runner.cancelRequest(0).catch((e) => e);
      const name = `${reason} ${then}: ${answered && answered.message}`;
      if (then === 'approved') {
        assert.ok(answered instanceof RequestError, name);
        assert.equal(answered.message, 'Request 0\'s order 0 is running: terminateOrder(0) ends it, cancelRequest does not.');
      } else {
        assert.equal(answered, true, name);
        assert.ok(w.events.some(([message]) => message === IS_CANCELED(0, CAME_BACK_LESS(0, ESCROW - NODE_CREDIT, NODE_CREDIT))), name);
      }
      assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2'], name);
    }
  }
});

test('what stands after a rejection of a run that is not sent is read at a block not below the newest its send read, whichever replica answers: an order approved by then is not told OPEN', async (t) => {
  for (const reason of REASONS) {
    for (const behind of [1, 3, 6]) {
      const w = await worldOrSkip(t, { place: false });
      if (!w) return;
      placesOnce(w);
      // Another send's approval is mined before the newest block the
      // rejection's send reads: the head before its estimate where the node
      // answers that with an error, the base fee's after it where the ceiling
      // refuses it. The next `behind` reads after that block's use are
      // answered by a replica that holds no block of the approval.
      const replica = Object.assign(new Replica(), { frozen: 0 });
      const index = w.chain.replicas.push(replica) - 1;
      const lastRead = reason === 'node' ? 'eth_estimateGas' : 'eth_getBlockByNumber';
      let stage = 'before';
      let left = behind;
      const approved = () => {
        w.chain.sendAs(NODE, POX, '_approveOrder', [0]);
        w.chain.mine();
        replica.frozen = w.chain.head - 1;
        stage = 'approved';
      };
      const send = unsent(w, w.runner, reason, 'rejectOrder', reason === 'ceiling' ? approved : null);
      send.beginAfter('addDORequestV2');
      const dispatch = w.runner.dispatchECEvent;
      w.runner.dispatchECEvent = (message, ...more) => {
        dispatch(message, ...more);
        if (reason === 'node' && stage === 'before' && message.startsWith('Order 0 ends at ')) approved();
      };
      w.chain.route = (method) => {
        if (stage === 'approved' && method === lastRead) {
          stage = 'refused';
          return 0;
        }
        if (stage !== 'refused' || left === 0) return 0;
        left -= 1;
        return index;
      };
      const error = await runOf(w);
      assert.equal(error, null, `${reason} ${behind}: ${error && error.message}`);
      assert.equal(w.events.filter(([message]) => message.startsWith('The rejection of order 0 was not sent, and at block ')).length, 1);
      assert.equal(left, 0);
      assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2'], `${reason} ${behind}`);
      assert.equal(w.pox.state.orders[0].status, 2);
    }
  }
});

test('a run, a session\'s run and cancelRequest whose cancel meets the node\'s error answer to its gas estimate, before any order or after their own rejection, end with that answer and the request AVAILABLE with its whole escrow; once it is sent, cancelRequest returns it', async (t) => {
  for (const call of ['run', 'runSession', 'cancelRequest']) {
    for (const rejects of [false, true]) {
      const w = await worldOrSkip(t, { place: false });
      if (!w) return;
      const send = unsent(w, w.runner, 'node', '_cancelDORequest');
      let error;
      if (call === 'cancelRequest') {
        const { waitForOrder } = w.runner;
        if (rejects) placesOnce(w);
        else w.runner.waitForOrder = async () => { throw new Error('the wait ends here'); };
        await placedOnly(w);
        w.runner.waitForOrder = waitForOrder;
        send.begin();
        error = await w.runner.cancelRequest(0).catch((e) => e);
      } else {
        if (rejects) placesOnce(w);
        send.begin();
        error = await endOfRun(w, call === 'runSession', { ...OPTIONS, orderWaitSeconds: 300 });
      }
      const stands = call === 'cancelRequest' ? 'Request 0 stands AVAILABLE with its escrow.' : availableStands(send.once);
      send.held(error, 'The cancel of request 0', stands, [0, rejects ? 0 : null]);
      assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', ...(rejects ? ['rejectOrder'] : [])], `${call} ${rejects}`);
      await returnedOnceSent(w, send, null);
    }
  }
});

test('the README gives what an error of a cancel, a rejection and an approval that is not sent says stands, letter for letter', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  for (const text of [
    CANCEL_UNSENT('', '<id>', ONCE_ADMITTED), CANCEL_UNSENT('', '<id>', null), REJECTION_UNSENT('', '<order>', '<id>', ONCE_ADMITTED),
    APPROVAL_REFUSED(new SendRefused('The approval of order <order>', 'the wallet refused it').message, '<order>', '<id>', 'attachSession')
  ]) {
    assert.ok(readme.includes(`\`${text.trim()}\``), text);
  }
  assert.ok(readme.includes(`\`${ONCE_ANSWERED}\` in the place of \`${ONCE_ADMITTED}\``));
});

test('a run whose request a node books by the time the node answers the estimate of its cancel with an error goes on with that node\'s order', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  unsent(w, w.runner, 'node', '_cancelDORequest', () => {
    w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp));
    w.chain.mine();
  }).begin();
  assert.equal(await runOf(w, { options: { ...OPTIONS, orderWaitSeconds: 300 } }), null);
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', '_approveOrder']);
  assert.equal(w.pox.state.orders[0].status, 2);
});

test('an order too near its end whose node rejects it ahead of the run\'s rejection, credited, ends the run and is waited on no further', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  w.pox.state.nodeCredit = NODE_CREDIT;
  w.clock.waits.push(() => {
    if (!w.pox.state.requests.length || w.placed.length) return;
    w.placed.push(0);
    w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp));
    w.chain.mine();
    // The order's end, an hour after its placement, lies 1,000 s ahead.
    standstill(w, 2600);
    w.chain.mine();
  });
  w.chain.aheadOf('rejectOrder', () => w.chain.sendAs(NODE, POX, 'rejectOrder', [0]));
  const error = await runOf(w);
  assert.ok(error instanceof NoNodeError, error && error.message);
  assert.equal(error.message, IS_CANCELED(0, CAME_BACK_LESS(0, ESCROW - NODE_CREDIT, NODE_CREDIT)));
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', 'rejectOrder']);
});

test('a cancel refused because the request is CANCELED by then is answered as cancelled', async (t) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return;
  // Another program of the wallet cancels the request ahead of the run.
  w.chain.aheadOf('_cancelDORequest', () => w.chain.sendAs(WALLET, POX, '_cancelDORequest', [0]));
  const error = await runOf(w, { options: { ...OPTIONS, orderWaitSeconds: 60 } });
  assert.ok(error instanceof NoNodeError, error && error.message);
  assert.equal(error.code, ECError.NO_NODE);
  assert.equal(error.message, WAS_CANCELLED(0, CAME_BACK));
  assert.ok(w.events.some(([message]) => message === IS_CANCELED(0, CAME_BACK)));
  assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], ESCROW);
  const refused = [...new Set(w.chain.sent)].filter((hash) => w.chain.receipts.has(hash) && w.chain.receipts.get(hash).status === '0x0');
  assert.deepEqual(refused.map((hash) => w.pox.iface.parseTransaction({ data: w.chain.transactions.get(hash).data }).name), ['_cancelDORequest']);
});

test('a cancel no replica answers the receipt of is told by the request\'s logs: the whole escrow of one that landed, and the refund and the credit of a request its order\'s node ended ahead of it', async (t) => {
  for (const ended of [false, true]) {
    const w = await worldOrSkip(t, { place: false });
    if (!w) return;
    w.pox.state.nodeCredit = NODE_CREDIT;
    const { selector } = w.pox.iface.getFunction('_cancelDORequest');
    const answer = w.chain.answer.bind(w.chain);
    w.chain.answer = (method, params, index) => {
      const tx = method === 'eth_getTransactionReceipt' ? w.chain.transactions.get(params[0]) : null;
      return tx && tx.data.startsWith(selector) ? null : answer(method, params, index);
    };
    if (ended) {
      // Between the run's read of the request and its cancel's block, an
      // order whose start time-out has passed is placed and its node rejects
      // it.
      w.chain.aheadOf('_cancelDORequest', () => {
        w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp - START_TIMEOUT));
        w.chain.sendAs(NODE, POX, 'rejectOrder', [0]);
      });
    }
    const error = await runOf(w, { options: { ...OPTIONS, orderWaitSeconds: 60 } });
    assert.ok(error instanceof NoNodeError, error && error.message);
    assert.equal(error.message, WAS_CANCELLED(0, ended ? CAME_BACK_LESS(0, ESCROW - NODE_CREDIT, NODE_CREDIT) : CAME_BACK));
    assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], ended ? ESCROW - NODE_CREDIT : ESCROW);
    assert.equal(w.chain.sentNames().filter((name) => name === '_cancelDORequest').length, 1);
  }
});

test('runner-terms.json rules.approval and ledger.json payments state the ends of an unapproved order the run reads', (t) => {
  const terms = specOrSkip(t, 'runner-terms.json');
  const ledger = specOrSkip(t, 'ledger.json');
  if (!terms || !ledger) return;
  for (const clause of [
    'The start time-out frozen on an order is also the time its data owner has to approve or reject it: from then on its node\'s rejection ends the request.',
    'The data owner\'s rejection, after that time too, credits nobody and makes its request AVAILABLE again with its whole escrow',
    'it is CANCELED and the rest of its escrow is in the data owner\'s ledger balance (DORequestCancelled(doRequestId, owner, refundWei, true), a refundWei of 0 where the credit took the whole escrow)',
    'a cancel and a raise of it are refused ("status must be available")',
    'A credit of 0 leaves the request AVAILABLE again with its whole escrow, as the data owner\'s rejection does: the request\'s status says whether it stands, not who rejected.',
    'settlementOf answers zeros for a rejected order: what its node\'s rejection credited and refunded is read from the two logs.'
  ]) {
    assert.ok(terms.rules.approval.includes(clause), clause);
  }
  const rows = ledger.payments.filter((row) => row.function === 'rejectOrder');
  assert.deepEqual(rows.map((row) => [row.event, row.kind]), [['LedgerCredited', CREDIT_REJECTION], ['DORequestCancelled', null]]);
});

// Closes the runner of `w` once its chain has answered more than `bound`
// requests at one time of the test's clock: a loop of chain reads with no
// pause in it ends there with the error of a closed runner.
const pausing = (w, bound = 2000) => {
  let at = w.clock.now();
  let count = 0;
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    if (w.clock.now() !== at) {
      at = w.clock.now();
      count = 0;
    }
    count += 1;
    if (count > bound) w.runner.close();
    return answer(method, params, index);
  };
};

// The node NODE places its order on the run's request and, in the same
// block, `ends(ctx)` (a chain action) does what else that block holds.
const placedAndEnded = (w, ends) => {
  w.clock.waits.push(() => {
    const [request] = w.pox.state.requests;
    if (!request || w.placed.length) return;
    w.placed.push(0);
    w.chain.actions.push((ctx) => {
      placeOrder(w.pox, 0, NODE, ctx.timestamp);
      ends(ctx);
    });
  });
};

test('an order neither OPEN nor PROCESSING that holds an approval time is an approved order: its end is read, and nothing is sent for its approval', async (t) => {
  const w = await worldOrSkip(t, { place: false, post: false, pinned: NODE });
  if (!w) return;
  w.pox.state.nodes = { [NODE.toLowerCase()]: { record: [0n, 0, 0, 0, false, 0, ethers.ZeroHash, [1]], terms: [true, true, 0, 0, false, 0n, 0, false] } };
  w.chain.mine();
  pausing(w);
  // The pinned request's order is placed PROCESSING and its result lands in
  // the block of its placement: the approval's first read finds it CLOSED.
  w.clock.waits.push(() => {
    const [request] = w.pox.state.requests;
    if (!request || w.placed.length) return;
    w.placed.push(0);
    (async () => {
      const keys = await (await w.runner.keyRing()).find(challengeOf(request.strings[0]));
      const { stored, resultTxt, cid } = await storedOf(keys, 0, w.chain.chainId, POX, { text: 'ended before the approval was read' });
      w.kubo.serve(CAT, cid, resultTxt);
      w.chain.actions.push((ctx) => {
        placeOrder(w.pox, 0, NODE, ctx.timestamp);
        startOrder(w.pox, 0, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx);
        resultOrder(w.pox, 0, stored, ctx);
      });
    })();
  });
  assert.equal(await runOf(w, { node: NODE }), null);
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
  assert.equal(await w.runner.getResult(), 'ended before the approval was read');
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2']);
  assert.ok(w.events.some(([message]) => message === 'Order 0 is approved.'));
  assert.ok(!w.events.some(([message]) => message.includes('ended unapproved')));
  assert.equal(w.pox.state.requests.length, 1);
});

test('an order that ended with no approval time and an outcome other than its rejection ends the run with the request\'s error, and is not waited on', async (t) => {
  const w = await worldOrSkip(t, { place: false, post: false });
  if (!w) return;
  pausing(w);
  // Another sender expired the OPEN order in the block of its placement:
  // CANCELED with outcome 3, its request booked by it.
  placedAndEnded(w, () => Object.assign(w.pox.state.orders[0], { status: 3, outcome: 3 }));
  const error = await runOf(w);
  assert.ok(error instanceof RequestError, error && error.message);
  assert.notEqual(error.code, ECError.CLOSED);
  assert.deepEqual([error.doRequestId, error.orderId], [0, 0]);
  assert.equal(error.message, `${ENDED_BEFORE_APPROVAL(0, 3)} Request 0, order 0: settlement(0) reads what was decided of it.`);
  assert.equal(ENDED_BEFORE_APPROVAL(0, 3), 'Order 0 ended before its approval, with the settlement outcome 3 (expired), and its request stays booked by it.');
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2']);
  assert.ok(!w.events.some(([message]) => message.includes('ended unapproved')));
});

test('an approval refused while the order stays OPEN has the order read again CHAIN_POLL_SECONDS later', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  // The PoX refuses the approval until its refusal has been told twice; the
  // third lands.
  const refusedAt = [];
  const dispatch = w.runner.dispatchECEvent;
  w.runner.dispatchECEvent = (message, level, lines) => {
    if (message.startsWith('The approval of order 0 was refused')) refusedAt.push(w.clock.now());
    dispatch(message, level, lines);
  };
  const approve = w.pox.sends._approveOrder;
  w.pox.sends._approveOrder = (s, args, ctx) => {
    if (refusedAt.length < 2) throw new Revert('order must be open');
    return approve(s, args, ctx);
  };
  assert.equal(await runOf(w), null);
  assert.equal(refusedAt.length, 2);
  assert.ok(refusedAt[1] - refusedAt[0] >= CHAIN_POLL_SECONDS, `${refusedAt}`);
  assert.equal(w.chain.sentNames().filter((name) => name === '_approveOrder').length, 1);
});

test('a runner whose last run named a node approves the OPEN order of a request that names none at its attach', async (t) => {
  const w = await worldOrSkip(t, { pinned: NODE });
  if (!w) return;
  w.pox.state.nodes = { [NODE.toLowerCase()]: { record: [0n, 0, 0, 0, false, 0, ethers.ZeroHash, [1]], terms: [true, true, 0, 0, false, 0n, 0, false] } };
  w.chain.mine();
  assert.equal(await runOf(w, { node: NODE }), null);
  assert.equal(w.chain.sentNames().includes('_approveOrder'), false);
  // An OPEN order of a request of the wallet that names no node, placed in
  // another process: its keys are in the key ring.
  const keys = { clientChallenge: 'c'.repeat(64), seed: new Uint8Array(32).fill(7) };
  const challenge = ethers.toUtf8Bytes('the challenge line of a request that names no node');
  const payload = ethers.toUtf8Bytes('the sealed payload of a request that names no node');
  await (await w.runner.keyRing()).keep(cidv1Raw(challenge), keys);
  w.kubo.serve(CAT, cidv1Raw(challenge), challenge);
  w.kubo.serve(CAT, cidv1Raw(payload), payload);
  const strings = [`v3:${IMAGE_CID}:${TRUSTEDZONE}:${COMPOSE_CID}:${cidv1Raw(challenge)}:`, `v4:${cidv1Raw(payload)}:${'a'.repeat(64)}`, `v4::${'b'.repeat(64)}`, ''];
  const requestId = w.pox.state.requests.length;
  w.chain.actions.push((ctx) => {
    w.pox.state.requests.push({
      owner: WALLET.toLowerCase(), hours: 1, status: 0, escrow: ETHER, taken: 0n, createdAt: ctx.timestamp, createdBlock: ctx.block,
      session: false, pinned: null, order: null, strings, arguments: []
    });
    ctx.emit(POX, 'DORequestData', [requestId, ...strings]);
  });
  w.chain.mine();
  w.placed.push(requestId);
  w.chain.actions.push((ctx) => placeOrder(w.pox, requestId, OTHER_NODE, ctx.timestamp));
  w.chain.mine();
  const orderId = w.pox.state.orders.length - 1;
  assert.equal(w.pox.state.orders[orderId].status, 0);
  const result = await w.runner.attachTask(orderId);
  assert.equal(result.orderId, orderId);
  assert.deepEqual(w.chain.sentNames().slice(-1), ['_approveOrder']);
  assert.equal(w.pox.state.orders[orderId].status, 2);
});

test("a pinned request's order is born approved and no approval is sent", async (t) => {
  const w = await worldOrSkip(t, { pinned: NODE });
  if (!w) return;
  w.pox.state.nodes = { [NODE.toLowerCase()]: { record: [0n, 0, 0, 0, false, 0, ethers.ZeroHash, [1]], terms: [true, true, 0, 0, false, 0n, 0, false] } };
  w.chain.mine();
  assert.equal(await runOf(w, { node: NODE }), null);
  assert.equal(w.pox.state.requests[0].strings[3], NODE);
  assert.equal(w.chain.sentNames().includes('_approveOrder'), false);
});

// ---- what this runner adds ----

test('an error after the add carries the request and its order and says how the escrow comes back', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.runner.approveTask = async () => {
    throw new Error('The approval broke.');
  };
  const error = await runOf(w);
  assert.ok(error instanceof RequestError);
  assert.deepEqual([error.doRequestId, error.orderId], [0, 0]);
  assert.equal(error.message, `The approval broke. Request 0 holds its escrow: ${RECOVER_TASK}`);
  assert.equal(RECOVER_TASK, 'on a connected runner of the same network and wallet, runner.cancelRequest(id) returns the escrow while no order of the request runs; once a node has placed an order on it, listRequests() names the request with its order and the order\'s status, and attachTask(orderId) goes on with the task and answers its result.');
});

test('an error of a session\'s wait after the add says how the escrow of a session\'s request comes back', async (t) => {
  const w = await worldOrSkip(t, { post: false });
  if (!w) return;
  w.runner.approveTask = async () => {
    throw new Error('The approval broke.');
  };
  const error = await w.runner.runSession(RESOURCES, SECURELOCK, CODE, '', null, { v2: { ...OPTIONS.v2, relaysPerHour: 4 } }).catch((e) => e);
  assert.ok(error instanceof RequestError);
  assert.equal(error.message, `The approval broke. Request 0 holds its escrow: ${RECOVER}`);
  assert.equal(RECOVER, 'on a connected runner of the same network and wallet, runner.cancelRequest(id) returns the escrow while no order of the request runs; once a node has placed an order on it, listRequests() names the request with its order and the order\'s status, attachSession(orderId) approves the order and gives a handle that closes it, and listSessions() names the order once it is approved and runs.');
});

test('a run whose wallet signs the text of the keys differently sends no request until the seal none is chosen', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const signer = w.runner.pox.getSigner();
  signer.signMessage = signWithNonce(signer, counting(2n ** 200n));
  const error = await runOf(w);
  assert.ok(error.message.includes('signs the text of the result keys differently'), error.message);
  assert.deepEqual(w.chain.sent, []);
  assert.deepEqual(w.pox.state.requests, []);
  const store = new MemoryResultKeyStore();
  configureResultKeyStore({ store, seal: 'none' });
  assert.equal(await runOf(w), null);
  assert.equal(w.pox.state.requests.length, 1);
  const [name] = await store.names();
  assert.equal(entrySealed(await store.get(name)), false);
});

test('each run and each session seals a challenge of its own, of 64 lower-case hex digits', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  assert.equal(await runOf(w), null);
  assert.equal(await runOf(w), null);
  // The session's order has no start yet: its handle reads no row.
  w.pox.views.sessionOf = () => [ethers.ZeroAddress, 0, 0, 0, 0, 0, 0, 0, 0, 0, ethers.ZeroHash, ethers.ZeroHash, ethers.ZeroAddress, ethers.ZeroAddress];
  const session = await w.runner.runSession(RESOURCES, SECURELOCK, CODE, '', null, OPTIONS);
  const challenges = [...w.records.map((record) => record.clientChallenge), session.record.clientChallenge];
  for (const challenge of challenges) assert.match(challenge, /^[0-9a-f]{64}$/);
  assert.equal(new Set(challenges).size, 3);
  const empty = await requestDigest(await requestDigestKey(session.record.clientChallenge), 'input', new Uint8Array(0));
  assert.equal(w.pox.state.requests[2].strings[2], `v4s::${bytesToHex(empty)}`);
});

// ---- cancelRequest ----

// A run of `w` that ends at its order's placement, the order OPEN: it is not
// approved, and its end is not waited for.
const placedOnly = async (w) => {
  w.runner.approveTask = async () => {};
  w.runner.getOrderResult = async () => {};
  return runOf(w);
};

test('cancelRequest rejects an open order and cancels its request', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  assert.equal(await placedOnly(w), null);
  assert.equal(await w.runner.cancelRequest(0), true);
  assert.equal(w.pox.state.orders[0].outcome, 4);
  assert.equal(w.pox.state.requests[0].status, 2);
  assert.equal(await w.runner.cancelRequest(0), true);
});

test('cancelRequest of a request a node books between the rejection and the cancel', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  assert.equal(await placedOnly(w), null);
  // A node places in the block of the first rejection, after it: armed when
  // the rejection is handed over, the placement follows its execution.
  const placed = [];
  let armed = false;
  w.chain.sendHooks.push((hash, handed, tx) => {
    if (!placed.length && w.pox.iface.parseTransaction({ data: tx.data }).name === 'rejectOrder') armed = true;
    return null;
  });
  const reject = w.pox.sends.rejectOrder;
  w.pox.sends.rejectOrder = (s, args, ctx) => {
    reject(s, args, ctx);
    if (armed) {
      armed = false;
      placed.push(1);
      placeOrder(w.pox, 0, OTHER_NODE, ctx.timestamp);
    }
  };
  assert.equal(await w.runner.cancelRequest(0), true);
  assert.deepEqual(w.pox.state.orders.map((o) => o.outcome), [4, 4]);
  assert.equal(w.pox.state.requests[0].status, 2);
  assert.deepEqual(w.chain.sentNames().slice(-3), ['rejectOrder', 'rejectOrder', '_cancelDORequest']);
});

test('cancelRequest whose third rejection leaves the request AVAILABLE reads it once more and cancels it; booked by another order after each of the three, it rejects no fourth and ends saying so', async (t) => {
  for (const again of [2, 3]) {
    const w = await worldOrSkip(t);
    if (!w) return;
    assert.equal(await placedOnly(w), null);
    // A node places another order in the block of each of the first `again`
    // rejections, after it.
    let rejections = 0;
    const { rejectOrder } = w.pox.sends;
    w.chain.mined = () => { rejections = w.pox.state.orders.filter((order) => order.outcome === 4).length; };
    w.pox.sends.rejectOrder = (s, args, ctx) => {
      rejectOrder(s, args, ctx);
      if (ctx.gasPrice !== null && rejections < again) placeOrder(w.pox, 0, OTHER_NODE, ctx.timestamp);
    };
    const answered = await w.runner.cancelRequest(0).catch((e) => e);
    const names = w.chain.sentNames().slice(-4).filter((name) => ['rejectOrder', '_cancelDORequest'].includes(name));
    const [request] = w.pox.state.requests;
    if (again === 2) {
      assert.equal(answered, true, answered && answered.message);
      assert.deepEqual(names, ['rejectOrder', 'rejectOrder', 'rejectOrder', '_cancelDORequest']);
      assert.deepEqual([request.status, w.pox.state.ledger[WALLET.toLowerCase()]], [2, ESCROW]);
      assert.deepEqual(w.pox.state.orders.map((order) => order.outcome), [4, 4, 4]);
    } else {
      assert.ok(answered instanceof RequestError, String(answered));
      assert.equal(answered.message, 'Request 0 was booked by a node each of 3 times it was to be cancelled: cancelRequest again.');
      assert.deepEqual([answered.doRequestId, answered.orderId], [0, null]);
      assert.deepEqual(names, ['rejectOrder', 'rejectOrder', 'rejectOrder']);
      assert.deepEqual([request.status, request.escrow, request.order], [1, ESCROW, 3]);
      // The next call cancels it.
      w.pox.sends.rejectOrder = rejectOrder;
      assert.equal(await w.runner.cancelRequest(0), true);
      assert.equal(w.pox.state.requests[0].status, 2);
    }
  }
});

test('cancelRequest whose rejection no node takes, the order OPEN after it, sends it again CHAIN_POLL_SECONDS later, one read of the order\'s status a round, three times in all; taken, the request is cancelled, and taken no time the call ends with the order OPEN and its request booked with its escrow', async (t) => {
  for (const refused of [1, 2, 3]) {
    const w = await worldOrSkip(t);
    if (!w) return;
    assert.equal(await placedOnly(w), null);
    // The times at which a rejection was handed over, the first `refused` of
    // them refused by the node, and at which the order's status was read; no
    // more than 40 requests while the clock stands still.
    const [handed, read] = [[], []];
    w.chain.sendHooks.push((hash, before, tx) => {
      if (w.pox.iface.parseTransaction({ data: tx.data }).name !== 'rejectOrder') return null;
      handed.push(w.clock.now());
      if (handed.length <= refused) throw rpcError(-32000, 'insufficient funds for gas * price + value');
      return null;
    });
    const { selector } = w.pox.iface.getFunction('getOrderStatus');
    const answer = w.chain.answer.bind(w.chain);
    w.chain.answer = (method, params, index) => {
      if (method === 'eth_call' && String(params[0].data).startsWith(selector)) read.push(w.clock.now());
      return answer(method, params, index);
    };
    pausing(w, 40);
    const answered = await w.runner.cancelRequest(0).catch((e) => e);
    const tries = Math.min(refused + 1, 3);
    assert.equal(handed.length, tries, `${refused}: ${answered && answered.message}`);
    for (let i = 1; i < tries; i += 1) assert.equal(handed[i] - handed[i - 1], CHAIN_POLL_SECONDS, `${handed}`);
    const [request] = w.pox.state.requests;
    if (refused < 3) {
      assert.equal(answered, true);
      assert.equal(read.length, tries);
      assert.deepEqual([w.pox.state.orders[0].outcome, request.status, w.pox.state.ledger[WALLET.toLowerCase()]], [4, 2, ESCROW]);
    } else {
      assert.ok(answered instanceof RequestError, String(answered));
      assert.equal(answered.message, 'Request 0 was booked by a node each of 3 times it was to be cancelled: cancelRequest again.');
      assert.equal(read.length, tries + 1, 'the request is read once more after the last');
      assert.deepEqual([w.pox.state.orders[0].status, request.status, request.escrow], [0, 1, ESCROW]);
    }
  }
});

// The order of request 0, OPEN on the world `w`, its start time-out passed,
// its node's rejection of it, credited, ahead of the wallet's.
const nodeRejectsFirst = async (w) => {
  assert.equal(await placedOnly(w), null);
  w.pox.state.nodeCredit = NODE_CREDIT;
  standstill(w, START_TIMEOUT);
  w.chain.mine();
  w.chain.aheadOf('rejectOrder', () => w.chain.sendAs(NODE, POX, 'rejectOrder', [0]));
};

test('cancelRequest of a request its order\'s node ends ahead of the wallet\'s rejection answers true, sends no cancel and tells the refund and the credit', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  await nodeRejectsFirst(w);
  const told = IS_CANCELED(0, CAME_BACK_LESS(0, ESCROW - NODE_CREDIT, NODE_CREDIT));
  assert.equal(await w.runner.cancelRequest(0), true);
  assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', 'rejectOrder']);
  assert.equal(w.events.filter(([message]) => message === told).length, 1);
  assert.ok(w.events.some(([message]) => message === 'The rejection of order 0 was refused (execution reverted: order must be open).'));
  // Asked again, the call tells it again and sends nothing.
  assert.equal(await w.runner.cancelRequest(0), true);
  assert.equal(w.events.filter(([message]) => message === told).length, 2);
  assert.equal(w.chain.sentNames().length, 3);
});

test('the logs of a canceled request a replica behind answers empty are read again CHAIN_POLL_SECONDS later, CANCEL_LOG_READS times in all, and where none answers them what came back is told without figures', async (t) => {
  assert.equal(CANCEL_LOG_READS, 5);
  // How many answers of the log of the request's cancel, and of the receipt
  // of its transaction, are a replica's behind: an empty list, no receipt;
  // what is told, and after how many reads.
  for (const [logs, receipts, told, read] of [
    [1, 1, CAME_BACK_LESS(0, ESCROW - NODE_CREDIT, NODE_CREDIT), 3],
    [CANCEL_LOG_READS - 1, 0, CAME_BACK_LESS(0, ESCROW - NODE_CREDIT, NODE_CREDIT), CANCEL_LOG_READS],
    [Infinity, 0, CAME_BACK_UNREAD, CANCEL_LOG_READS],
    [0, Infinity, CAME_BACK_UNREAD, CANCEL_LOG_READS]
  ]) {
    const w = await worldOrSkip(t);
    if (!w) return;
    await nodeRejectsFirst(w);
    const cancelled = w.pox.iface.getEvent('DORequestCancelled').topicHash;
    const behind = { eth_getLogs: logs, eth_getTransactionReceipt: receipts };
    const readAt = [];
    const answer = w.chain.answer.bind(w.chain);
    w.chain.answer = (method, params, index) => {
      const given = answer(method, params, index);
      if (method === 'eth_getLogs' && params[0].topics[0] === cancelled) readAt.push(w.clock.now());
      const asked = method === 'eth_getLogs'
        ? params[0].topics[0] === cancelled
        : method === 'eth_getTransactionReceipt' && given !== null && given.from === NODE.toLowerCase();
      if (!asked || behind[method] === 0) return given;
      behind[method] -= 1;
      return method === 'eth_getLogs' ? [] : null;
    };
    assert.equal(await w.runner.cancelRequest(0), true);
    assert.ok(w.events.some(([message]) => message === IS_CANCELED(0, told)), w.events.map(([m]) => m).join('\n'));
    const unread = w.events.filter(([message, level]) => message.startsWith('The logs of the cancel of request 0 were not read (') && level === ECLog.DEBUG);
    assert.equal(unread.length, told === CAME_BACK_UNREAD ? 1 : 0);
    assert.equal(readAt.length, read);
    for (let i = 1; i < read; i += 1) assert.equal(readAt[i] - readAt[i - 1], CHAIN_POLL_SECONDS);
  }
  assert.equal(CAME_BACK, 'its escrow is in your balance inside the PoX');
  assert.equal(CAME_BACK_UNREAD, 'what came back of its escrow is in your balance inside the PoX (the logs that state the figures were not read)');
});

// ---- what follows a send is read with the send in it ----

// The lines of `w` that tell a send that was refused, and how many of its
// lines are `text`.
const refusals = (w) => w.events.map(([message]) => message).filter((message) => message.includes(' was refused ('));
const toldTimes = (w, text) => w.events.filter(([message]) => message === text).length;

test('a run whose reads after each of its sends are a replica\'s a block behind it draws the faucet once, approves the token once, adds one request and approves its order once', async (t) => {
  for (const behind of [1, 3, 6, 12]) {
    const w = await worldOrSkip(t);
    if (!w) return;
    w.chain.model(TOKEN).state.balances[WALLET.toLowerCase()] = 0n;
    w.chain.mine();
    const replica = w.chain.behindSends(WALLET, behind);
    const error = await runOf(w);
    assert.equal(error, null, `${behind}: ${error && error.message}`);
    assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
    assert.deepEqual(w.chain.sentNames(), ['faucet', 'approve', 'addDORequestV2', '_approveOrder'], String(behind));
    assert.deepEqual(refusals(w), [], String(behind));
    assert.equal(toldTimes(w, `Order 0 of node ${NODE} is placed on request 0.`), 1);
    assert.equal(toldTimes(w, 'Order 0 is approved.'), 1);
    assert.equal(w.pox.state.requests.length, 1);
    assert.equal(replica.answered, 4 * behind);
  }
});

test('a run that rejected an order too near takes it no more, its reads after the rejection a replica\'s a block behind it: the wait goes on to the next node\'s order', async (t) => {
  for (const behind of [1, 2, 5, 9]) {
    const w = await worldOrSkip(t, { place: false });
    if (!w) return;
    w.clock.waits.push(() => {
      const { requests, orders } = w.pox.state;
      if (requests.length && !w.placed.length) {
        w.placed.push(0);
        // The first order declares a start time-out of the request's whole hour.
        w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp, 3600));
      } else if (w.placed.length === 1 && orders.length && orders[0].outcome === 4) {
        w.placed.push(1);
        w.rejectedAt = w.clock.now();
      } else if (w.placed.length === 2 && w.clock.now() >= w.rejectedAt + 60) {
        w.placed.push(2);
        w.chain.actions.push((ctx) => placeOrder(w.pox, 0, OTHER_NODE, ctx.timestamp));
      }
    });
    w.chain.behindSends(WALLET, behind);
    assert.equal(await runOf(w), null, String(behind));
    assert.deepEqual(w.chain.sentNames(), ['approve', 'addDORequestV2', 'rejectOrder', '_approveOrder'], String(behind));
    assert.equal(toldTimes(w, `Order 0 of node ${NODE} is placed on request 0.`), 1, String(behind));
    assert.equal(toldTimes(w, `Order 1 of node ${OTHER_NODE} is placed on request 0.`), 1, String(behind));
    assert.deepEqual(refusals(w), [], String(behind));
  }
});

test('cancelRequest of a request an OPEN order books rejects it once and cancels the request once, its reads after each a replica\'s a block behind it', async (t) => {
  for (const behind of [1, 3, 5, 12]) {
    const w = await worldOrSkip(t);
    if (!w) return;
    assert.equal(await placedOnly(w), null);
    w.chain.behindSends(WALLET, behind);
    assert.equal(await w.runner.cancelRequest(0), true, String(behind));
    assert.deepEqual(w.chain.sentNames().slice(-2), ['rejectOrder', '_cancelDORequest'], String(behind));
    assert.equal(w.chain.sentNames().filter((name) => name === 'rejectOrder').length, 1);
    assert.deepEqual(refusals(w), [], String(behind));
    assert.equal(toldTimes(w, WAS_CANCELLED(0, CAME_BACK)), 1);
    assert.deepEqual([w.pox.state.requests[0].status, w.pox.state.ledger[WALLET.toLowerCase()]], [2, ESCROW]);
    // Asked right after, the wallet's list reads it canceled, or ends with
    // NotHeld where no replica that holds the cancel's block answers in the
    // tries of one read; the call itself sends nothing more.
    const listed = await w.runner.listRequests({ hours: 1 }).catch((e) => e);
    if (behind > AT_BLOCK_ATTEMPTS) assert.ok(listed instanceof NotHeld, String(behind));
    else assert.deepEqual(listed.map((entry) => [entry.doRequestId, entry.status, entry.escrowWei, entry.outcome]), [[0, 2, 0n, 4]], String(behind));
    assert.equal(await w.runner.cancelRequest(0), true);
    assert.equal(w.chain.sentNames().filter((name) => name === '_cancelDORequest').length, 1);
  }
});

test('cancelRequest refuses a request whose order runs', async (t) => {
  const w = await worldOrSkip(t, { post: false });
  if (!w) return;
  // The run ends at its order's approval, the order PROCESSING.
  w.runner.getOrderResult = async () => {};
  assert.equal(await runOf(w), null);
  const sent = w.chain.sent.length;
  const error = await w.runner.cancelRequest(0).catch((e) => e);
  assert.ok(error instanceof RequestError);
  assert.match(error.message, /is running: terminateOrder\(0\) ends it, cancelRequest does not\.$/);
  assert.deepEqual([error.doRequestId, error.orderId], [0, 0]);
  assert.equal(w.chain.sent.length, sent);
});
