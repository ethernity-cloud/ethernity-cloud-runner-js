// An order without a result, and the money, over the stand-in chain with the
// release's contracts (runnerWorld.js) whose PoX ends orders by its own
// rules (poxModels.js: the deadlines, the late end, notice, expire, reclaim,
// terminateOrder, withdraw): the expiry of an order past its deadline, at a
// block 60 s of chain time past the first read beyond it, with a notice first
// on a chain with a base fee and both within the order's gas price cap, which
// a wallet that signs itself is given as their fee, a base fee above the cap
// a refusal and a fee above the ceiling told, the order read again either
// way, and a node's error answer to the estimate the order's RequestError;
// the notice's logs in ranges of LOG_RANGE_BLOCKS; an order whose session
// holds a row judged by the validators first; a verdict the approvals
// contract holds; an order a LIVE verdict ended, whose block orderResultAt
// answers beside the time 0; the setting expireOrders; terminateOrder,
// settlement, ledgerBalance, withdraw, reclaim; attachTask, which approves
// nothing without the keys of its request (naming the call that serves it)
// or with a file nobody serves, and whose order too near its end is
// rejected and its request cancelled where the rejection stands, an approval
// or a rejection the wallet's user refuses ending the call, and a rejection
// or a cancel that is not sent, for the fee ceiling or the node's answer to
// its estimate, ending it with what stands of the request; a request its order's node
// ended by its rejection, and one its data owner cancelled after its own;
// the result of an order that was rejected; the reads that follow each send
// of the runner's own, answered by a replica a block behind it; and a read
// of an id the PoX does not hold, which ends with the PoX's reason.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { CHAIN, NODE, at, judgedLive, newKeys, orderOf } from './helpers/orderWorld.js';
import { KEY, NAMED, POX, TOKEN, WALLET } from './helpers/runnerWorld.js';
import { placeOrder, resultOrder, startOrder } from './helpers/poxModels.js';
import { CAT } from './helpers/kubo.js';
import { askingWallet } from './helpers/askingWallet.js';
import { Revert, noText, rpcError } from './helpers/chainStandIn.js';
import { CEILING_SENTENCE, feeRises, feeRisesAfter, onceEstimated, underCeiling } from './helpers/feeCeiling.js';
import { REASONS, unsent } from './helpers/unsentSends.js';
import { storedOf, taskKey } from './helpers/resultStandIn.js';
import {
  CAME_BACK, CAME_BACK_LESS, CANCEL_AFTER_SECONDS, CANCEL_ATTEMPTS, CHAIN_POLL_SECONDS, ENDED_STANDS, END_NODE_ANSWER, EXPIRY_OFF, FILE_NOT_SERVED,
  IS_CANCELED, KEYS_CANCEL, KEYS_NOT_HELD, KEYS_TERMINATE, NoNodeError, ORDER_WAIT_TOLD_SECONDS, READS_FAILING_SECONDS, REJECTED_UNRUN, RequestError,
  STATUS_REFUSED, TOO_NEAR_BOOKED, TOO_NEAR_CANCELLED, VALIDATORS_JUDGE, VERDICT_HELD, WAIT_ANSWERS, WAIT_FAILING
} from '../runner.js';
import { REQUEST_AVAILABLE, REQUEST_CANCELED } from '../requestTerms.js';
import { CAP_BELOW_BASE_FEE, FeeCeilingError, SendRefused } from '../sends.js';
import { LOG_RANGE_BLOCKS } from '../utils.js';
import { ECLog, ECStatus } from '../enums.js';
import { ReadReverted } from '../chainReads.js';
import { MemoryResultKeyStore, configureResultKeyStore, openResultKeyStore } from '../resultKeyStore.js';
import { plainEntry } from '../entrySeal.js';
import { imageString } from '../suitePrefix.js';
import { cidv1Raw } from '../ipfs.js';
import { utf8Bytes } from '../suite2Crypto.js';

const OTHER = ethers.getAddress(`0x${'44'.repeat(20)}`);
const CAP = 2000000n;
const REFUNDED_LIVE = 'the validators refunded the order while it ran';

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

// The world of order 0, PROCESSING with no start, its start time-out
// START_TIMEOUT and the end terms' noticeSeconds NOTICE_SECONDS; on a chain
// whose pricing answers hasBaseFee() true with the base fee `baseFee` where
// it is given, the runner's entry of EIP-1559's fees, the order's gas price
// cap CAP.
const START_TIMEOUT = 60;
const NOTICE_SECONDS = 60;
const endOf = async (t, baseFee = null) => {
  const o = await orderOf(t);
  o.w.pox.state.orders[0].startTimeout = START_TIMEOUT;
  o.w.pox.state.endTerms[1] = NOTICE_SECONDS;
  if (baseFee !== null) {
    o.w.chain.baseFee = baseFee;
    o.w.pricing.state.baseFee = true;
    o.w.pox.state.gasCap = CAP;
    o.w.runner.entry = { ...o.w.runner.entry, eip1559: true, maxFeePerGasGwei: 1000, priorityFeeGwei: 0 };
  }
  o.w.chain.mine();
  return o;
};

// [function name, maxFeePerGas or null, the time of its block or null] of
// each transaction the wallet handed over, in order.
const sent = (w) => [...new Set(w.chain.sent)].filter((hash) => w.chain.transactions.has(hash)).map((hash) => {
  const tx = w.chain.transactions.get(hash);
  return [w.chain.model(tx.to).iface.parseTransaction({ data: tx.data }).name, tx.maxFee, tx.block === null ? null : w.chain.blocks[tx.block].timestamp];
});

const dueOf = (w) => w.pox.state.orders[0].approvedAt + START_TIMEOUT + 1;

// The test's clock `seconds` on with no block between, then one block at
// that time.
const jump = async (w, seconds) => {
  w.chain.every = null;
  await w.clock.sleep(seconds);
  w.chain.every = 5;
  w.chain.lastAuto = w.clock.now();
  w.chain.mine();
};

// A send of the PoX's `name` with `args` by `from` in the next block, as
// another wallet makes it.
const another = (w, name, args, from = OTHER) => w.chain.actions.push((ctx) => w.pox.sends[name](w.pox.state, args, {
  from: from.toLowerCase(), gasPrice: null, timestamp: ctx.timestamp, block: ctx.block, model: (address) => w.chain.model(address),
  emit: (event, values) => ctx.emit(POX, event, values)
}));

// The time of the block of the head.
const headTime = (w) => w.chain.blocks[w.chain.head].timestamp;

test('an order whose start never comes is expired 60 s past its deadline at any gas price', async (t) => {
  const { w, record } = await endOf(t);
  const result = await w.runner.getResultFromOrder(record);
  const [[name, maxFee, time], ...more] = sent(w);
  assert.equal(more.length, 0);
  assert.deepEqual([name, maxFee], ['expire', null]);
  assert.ok(time >= dueOf(w) + CANCEL_AFTER_SECONDS);
  assert.deepEqual([result.ended, result.outcome], ['it expired', 3]);
  assert.deepEqual([result.report.row, result.report.sentAgain], ['ended', true]);
  assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], 10n ** 18n);
});

test('on a chain with a base fee a notice comes first and both within the order\'s cap', async (t) => {
  const { w, record } = await endOf(t, 1000000n);
  const result = await w.runner.getResultFromOrder(record);
  const transactions = sent(w);
  assert.deepEqual(transactions.map(([name]) => name), ['notice', 'expire']);
  assert.ok(transactions.every(([, maxFee]) => maxFee !== null && maxFee <= CAP));
  assert.ok(transactions[0][2] >= dueOf(w) + CANCEL_AFTER_SECONDS);
  assert.ok(transactions[1][2] >= w.pox.state.orders[0].noticedAt + w.pox.state.endTerms[1]);
  assert.equal(result.outcome, 3);
});

// A wallet that signs and hands over itself, as a browser wallet does, put in
// the place of the runner's signer: it keeps each transaction it is asked
// for and signs it with the world's key at the pending count, at the fee the
// transaction names, else at a gas price of its own.
const browserWallet = (w) => {
  const wallet = {
    asked: [],
    async getAddress() { return WALLET; },
    async sendUncheckedTransaction(tx) {
      wallet.asked.push(tx);
      const nonce = Number(BigInt(await w.provider.send('eth_getTransactionCount', [WALLET, 'pending'])));
      const fee = tx.maxFeePerGas !== undefined
        ? { type: 2, maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas }
        : { gasPrice: tx.gasPrice ?? 1000000n };
      const raw = await new ethers.Wallet(KEY).signTransaction({ to: tx.to, data: tx.data, nonce, gasLimit: tx.gasLimit, chainId: CHAIN, ...fee });
      await w.provider.send('eth_sendRawTransaction', [raw]);
      return ethers.keccak256(raw);
    }
  };
  w.runner.pox.getSigner = () => wallet;
  return wallet;
};

const FEE_FIELDS = ['type', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas'];

test('another signer\'s notice and expiry name the order\'s cap as their fee on a chain with a base fee', async (t) => {
  const { w, record } = await endOf(t, 1000000n);
  const wallet = browserWallet(w);
  assert.equal((await w.runner.getResultFromOrder(record)).outcome, 3);
  assert.deepEqual(sent(w).map(([name]) => name), ['notice', 'expire']);
  assert.equal(wallet.asked.length, 2);
  for (const tx of wallet.asked) {
    assert.deepEqual([tx.type, tx.maxFeePerGas, tx.gasPrice], [2, CAP, undefined]);
    assert.ok(tx.maxPriorityFeePerGas <= CAP);
  }
});

test('on a chain without a base fee another signer\'s expiry names no fee', async (t) => {
  const { w, record } = await endOf(t);
  const wallet = browserWallet(w);
  assert.equal((await w.runner.getResultFromOrder(record)).outcome, 3);
  assert.deepEqual(sent(w).map(([name]) => name), ['expire']);
  assert.equal(wallet.asked.length, 1);
  assert.deepEqual(FEE_FIELDS.filter((field) => field in wallet.asked[0]), []);
});

test('a base fee above the order\'s cap refuses the notice at each read of the order until it falls, and nothing is sent above it', async (t) => {
  const { w, record } = await endOf(t, 3000000n);
  let lowered = null;
  w.clock.waits.push(() => {
    if (lowered === null && headTime(w) >= dueOf(w) + 120) {
      lowered = headTime(w);
      w.chain.baseFee = 1500000n;
    }
  });
  await w.runner.getResultFromOrder(record);
  const transactions = sent(w);
  assert.deepEqual(transactions.map(([name]) => name), ['notice', 'expire']);
  assert.ok(transactions[0][2] > lowered);
  assert.ok(transactions.every(([, maxFee]) => maxFee <= CAP));
});

test('a base fee above the order\'s cap at its deadline is the refusal of the notice: the order is read again, and a result that lands meanwhile is read with nothing sent', async (t) => {
  const { w, record, keys } = await endOf(t, 3000000n);
  const { stored, resultTxt, cid } = await storedOf(keys, 0, CHAIN, POX, { text: 'landed while the base fee stood above the cap' });
  w.kubo.serve(CAT, cid, resultTxt);
  let posted = false;
  w.clock.waits.push(() => {
    if (!posted && headTime(w) >= dueOf(w) + 300) {
      posted = true;
      w.chain.actions.push((ctx) => {
        startOrder(w.pox, 0, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx);
        resultOrder(w.pox, 0, stored, ctx);
      });
    }
  });
  // A wait that does not end by then ends with the error of a closed runner.
  at(w, 3600, () => w.runner.close());
  const result = await w.runner.getResultFromOrder(record);
  assert.equal(result.resultValue, 'landed while the base fee stood above the cap');
  assert.deepEqual(sent(w), []);
  const refused = `The notice of order 0 was refused (${CAP_BELOW_BASE_FEE(3000000n, CAP)}).`;
  assert.ok(w.events.some(([message, level]) => message === refused && level === ECLog.INFO));
  assert.equal(CAP_BELOW_BASE_FEE(3000000n, CAP), "the network's base fee of 3000000 wei is above the order's cap of 2000000 wei");
});

test('a base fee that stands above the order\'s cap past the late end has the expiry sent there, with no notice and no gas test', async (t) => {
  const { w, record } = await endOf(t, 3000000n);
  w.pox.state.endTerms[2] = 600;
  w.chain.mine();
  at(w, 7200, () => w.runner.close());
  const result = await w.runner.getResultFromOrder(record);
  const [[name, , time], ...more] = sent(w);
  assert.equal(more.length, 0);
  assert.equal(name, 'expire');
  assert.ok(time >= dueOf(w) + 600, `${time}`);
  assert.deepEqual([result.ended, result.outcome], ['it expired', 3]);
});

test('a fee above the ceiling at an order\'s deadline is told at WARNING once, naming the order and attachTask, and the wait for its end goes on', async (t) => {
  for (const ending of ['result', 'ceiling raised']) {
    const { w, record, keys } = await endOf(t);
    // A base fee of 2 gwei on a chain whose fees follow EIP-1559, under the
    // order's cap, and a fee ceiling of 1 gwei.
    w.chain.baseFee = 2000000000n;
    w.pricing.state.baseFee = true;
    w.pox.state.gasCap = 3000000000n;
    w.runner.entry = { ...w.runner.entry, eip1559: true, maxFeePerGasGwei: 1, priorityFeeGwei: 0 };
    w.chain.mine();
    let acted = false;
    const { stored, resultTxt, cid } = await storedOf(keys, 0, CHAIN, POX, { text: 'landed past the ceiling' });
    w.kubo.serve(CAT, cid, resultTxt);
    w.clock.waits.push(() => {
      if (acted || headTime(w) < dueOf(w) + 300) return;
      acted = true;
      if (ending === 'ceiling raised') {
        w.runner.setMaxFeePerGas(10);
        return;
      }
      w.chain.actions.push((ctx) => {
        startOrder(w.pox, 0, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx);
        resultOrder(w.pox, 0, stored, ctx);
      });
    });
    const result = await w.runner.getResultFromOrder(record);
    const told = w.events.filter(([message]) => message.startsWith('The notice of order 0 was not sent: '));
    assert.equal(told.length, 1, ending);
    const [[message, level]] = told;
    assert.equal(level, ECLog.WARNING);
    assert.ok(message.endsWith(" The wait for the order's end goes on and reads it again; attachTask(0) reads order 0 in a later run."), message);
    assert.ok(message.includes('above the fee ceiling of 1 gwei'), message);
    if (ending === 'result') {
      assert.equal(result.resultValue, 'landed past the ceiling');
      assert.deepEqual(sent(w), []);
    } else {
      assert.deepEqual(sent(w).map(([name]) => name), ['notice', 'expire']);
      assert.equal(result.outcome, 3);
    }
  }
});

test('a node\'s error answer to the estimate of an expiry ends the wait with a RequestError of the request and the order', async (t) => {
  const { w, record } = await endOf(t);
  const answer = w.chain.answer.bind(w.chain);
  const selector = w.pox.iface.getFunction('expire').selector;
  w.chain.answer = (method, params, index) => {
    if (method === 'eth_estimateGas' && String(params[0].data).startsWith(selector)) throw rpcError(-32005, 'the node is out of its request quota');
    return answer(method, params, index);
  };
  const error = await w.runner.getResultFromOrder(record).catch((e) => e);
  assert.ok(error instanceof RequestError, error && error.message);
  assert.deepEqual([error.doRequestId, error.orderId], [0, 0]);
  assert.equal(error.message, `${END_NODE_ANSWER('The expiry of order 0', 'the node is out of its request quota')} Request 0, order 0: attachTask(0) waits for it again.`);
  assert.equal(END_NODE_ANSWER('The expiry of order 0', 'm'), "The expiry of order 0 ended on the node's error answer (m).");
  assert.deepEqual(sent(w), []);
  assert.equal(w.pox.state.orders[0].status, 1);
});

test('the notice\'s logs are read from the first block of the deadline, found once and kept, in ranges of LOG_RANGE_BLOCKS blocks', async (t) => {
  const { w, record } = await endOf(t, 1000000n);
  // An RPC that refuses a log query over more than LOG_RANGE_BLOCKS blocks,
  // and the queries of OrderNoticed each kept as [fromBlock, toBlock].
  const queries = [];
  const noticed = w.pox.iface.getEvent('OrderNoticed').topicHash;
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    if (method === 'eth_getLogs') {
      const from = Number(BigInt(params[0].fromBlock));
      const to = Number(BigInt(params[0].toBlock));
      if (to - from + 1 > LOG_RANGE_BLOCKS) throw rpcError(-32000, `eth_getLogs range exceeds ${LOG_RANGE_BLOCKS} blocks; split the range`);
      if ((params[0].topics || [])[0] === noticed) queries.push([from, to]);
    }
    return answer(method, params, index);
  };
  // Once the deadline has passed, 3,100 blocks in one go: the notice's range
  // is wider than one query.
  let grown = false;
  w.clock.waits.push(() => {
    if (!grown && headTime(w) >= dueOf(w) + 10) {
      grown = true;
      w.chain.mine(3100);
    }
  });
  const result = await w.runner.getResultFromOrder(record);
  assert.deepEqual(sent(w).map(([name]) => name), ['notice', 'expire']);
  assert.equal(result.outcome, 3);
  assert.ok(queries.length > 1);
  assert.ok(queries.every(([from, to]) => to - from + 1 <= LOG_RANGE_BLOCKS));
  const firstBlock = w.chain.blocks.findIndex((block) => block.timestamp >= dueOf(w));
  const starts = new Set(queries.filter(([from], i) => i === 0 || queries[i - 1][1] + 1 !== from).map(([from]) => from));
  assert.deepEqual([...starts], [firstBlock]);
});

test('a start after a standstill carries the gap and nothing is expired', async (t) => {
  const { w, record, keys } = await endOf(t);
  const { stored, resultTxt, cid } = await storedOf(keys, 0, CHAIN, POX);
  w.kubo.serve(CAT, cid, resultTxt);
  w.chain.every = null;
  const standstill = headTime(w);
  let resumed = false;
  w.clock.waits.push((now) => {
    if (!resumed && now >= standstill + 5 * START_TIMEOUT) {
      resumed = true;
      w.chain.actions.push((ctx) => {
        startOrder(w.pox, 0, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx);
        resultOrder(w.pox, 0, stored, ctx);
      });
      w.chain.mine();
      w.chain.every = 5;
      w.chain.lastAuto = now;
    }
  });
  const result = await w.runner.getResultFromOrder(record);
  assert.deepEqual(sent(w), []);
  assert.equal(result.resultValue, 'Hello, World!');
});

test('an order whose session holds a row is judged first and expired alone at its late end', async (t) => {
  const { w, record } = await endOf(t, 1000000n);
  const order = w.pox.state.orders[0];
  Object.assign(order, { startedAt: order.placedAt, startBlock: 1, taskWallet: WALLET, lastOutputAt: order.placedAt, sessionStatus: 1 });
  w.pox.state.endTerms[2] = 1200;
  await jump(w, 7200 + 1100);
  const due = order.placedAt + 3600 + 3600;
  const result = await w.runner.getResultFromOrder(record);
  const [[name, , time], ...more] = sent(w);
  assert.equal(more.length, 0);
  assert.equal(name, 'expire');
  assert.ok(time >= due + 1200 + CANCEL_AFTER_SECONDS);
  assert.ok(w.events.some(([message, level]) => message === `Order 0: ${VALIDATORS_JUDGE}` && level === 2));
  assert.equal(result.outcome, 3);
});

test('a verdict the approvals contract holds is waited for and decides', async (t) => {
  const { w, record } = await endOf(t);
  w.approvals.state.held[0] = true;
  const order = w.pox.state.orders[0];
  Object.assign(order, { startedAt: order.placedAt, startBlock: 1, lastOutputAt: order.placedAt, sessionStatus: 1 });
  w.pox.state.endTerms[2] = 0;
  await jump(w, 7200 - 100);
  const due = order.placedAt + 3600 + 3600;
  let judged = false;
  w.clock.waits.push(() => {
    if (!judged && headTime(w) >= due + 120) {
      judged = true;
      w.chain.actions.push(() => {
        delete w.approvals.state.held[0];
      });
      judgedLive(w, 0);
    }
  });
  const result = await w.runner.getResultFromOrder(record);
  assert.deepEqual(sent(w), []);
  assert.ok(w.events.some(([message]) => message === `Order 0: ${VERDICT_HELD}`));
  assert.deepEqual([result.ended, result.outcome], [REFUNDED_LIVE, 2]);
});

test('an order a LIVE verdict ended while it ran, of which orderResultAt answers the time 0 and the verdict\'s block, ends the wait at once with its refund and no result', async (t) => {
  for (const started of [true, false]) {
    const { w, record, keys } = await orderOf(t);
    if (started) w.chain.actions.push((ctx) => startOrder(w.pox, 0, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx));
    at(w, 60, () => judgedLive(w, 0));
    const result = await w.runner.getResultFromOrder(record);
    const [time, block] = (await w.runner.chainReads().call(w.chain.head, record.poxContract.getContract(), 'orderResultAt', 0)).map(Number);
    const judged = w.pox.state.verdicts[0][1];
    assert.deepEqual([time, w.chain.blocks[block].timestamp], [0, judged]);
    assert.ok(w.clock.now() - judged <= 10, 'the wait ends at its next read of the verdict\'s block');
    assert.deepEqual([result.ended, result.outcome, result.success], [REFUNDED_LIVE, 2, false]);
    assert.deepEqual([result.report.row, result.report.sentAgain], ['ended', true]);
    assert.deepEqual([result.resultHash, result.resultTaskCodeInt, result.resultValue, result.resultReading], ['', null, null, null]);
    assert.ok(w.events.some(([message, level]) => message === `Order 0 was canceled without a result: ${REFUNDED_LIVE}.` && level === ECLog.WARNING));
    assert.ok(!w.events.some(([message]) => message.includes('OrderResult logs of order')), 'no result\'s log is asked for');
    assert.equal(await w.runner.ledgerBalance(), 10n ** 18n);
    assert.deepEqual(sent(w), []);
  }
});

test('an expiry another sent ends the wait and nothing is sent', async (t) => {
  const { w, record } = await endOf(t);
  let expired = false;
  w.clock.waits.push(() => {
    if (!expired && headTime(w) >= dueOf(w) + 10) {
      expired = true;
      another(w, 'expire', [0n]);
    }
  });
  assert.equal((await w.runner.getResultFromOrder(record)).outcome, 3);
  assert.deepEqual(sent(w), []);
});

test('a notice another sent stands and the expiry follows its time', async (t) => {
  const { w, record } = await endOf(t, 1000000n);
  let noticed = false;
  w.clock.waits.push(() => {
    if (!noticed && headTime(w) >= dueOf(w) + 10) {
      noticed = true;
      another(w, 'notice', [0n]);
    }
  });
  await w.runner.getResultFromOrder(record);
  const [[name, , time], ...more] = sent(w);
  assert.equal(more.length, 0);
  assert.equal(name, 'expire');
  assert.ok(time >= w.pox.state.orders[0].noticedAt + w.pox.state.endTerms[1]);
});

test('with expireOrders off the wait ends naming the order as live', async (t) => {
  const { w, record } = await endOf(t);
  w.runner.setExpireOrders(false);
  const error = await w.runner.getResultFromOrder(record).catch((e) => e);
  assert.ok(error instanceof RequestError);
  assert.equal(error.message, `${EXPIRY_OFF(0)} Request 0, order 0: attachTask(0) waits for it again.`);
  assert.deepEqual(sent(w), []);
  assert.equal(w.pox.state.orders[0].status, 1);
});

test('terminateOrder ends a running order of this wallet once', async (t) => {
  const { w } = await endOf(t);
  assert.equal(await w.runner.terminateOrder(0), true);
  assert.ok(w.pox.state.orders[0].terminatedAt);
  assert.deepEqual(sent(w).map(([name]) => name), ['terminateOrder']);
  assert.equal(await w.runner.terminateOrder(0), true);
  assert.equal(sent(w).length, 1);
  w.pox.state.orders[0].owner = OTHER.toLowerCase();
  w.chain.mine();
  await assert.rejects(w.runner.terminateOrder(0), (e) => e instanceof RequestError && e.message === 'Order 0 is not of this wallet: nothing was sent.');
  Object.assign(w.pox.state.orders[0], { owner: WALLET.toLowerCase(), status: 2, terminatedAt: 0 });
  w.chain.mine();
  await assert.rejects(w.runner.terminateOrder(0), (e) => e instanceof RequestError && e.message === 'Order 0 is not running (status 2): nothing was sent.');
  assert.equal(sent(w).length, 1);
});

test('settlement reads the reader\'s settlement and the PoX\'s verdict', async (t) => {
  const { w } = await endOf(t);
  w.reader.state.settlements[0] = [1, 10n, 2n, 3n, 4n, 1];
  w.pox.state.verdicts[0] = [0x10, 1234];
  w.chain.mine();
  assert.deepEqual(await w.runner.settlement(0), {
    orderId: 0, hoursBilled: 1, workWei: 10n, feesWei: 2n, chainPaidWei: 3n, refundWei: 4n, outcome: 1, outcomeName: 'validated', verdictWord: 0x10, judgedAt: 1234
  });
});

test('settlement of an id the PoX does not hold ends with the PoX\'s reason, not with the reader\'s zeros', async (t) => {
  const { w } = await endOf(t);
  const error = await w.runner.settlement(77).catch((e) => e);
  assert.ok(error instanceof ReadReverted);
  assert.equal(error.reason, 'The order id does not exist');
  assert.deepEqual(sent(w), []);
});

test('a wait whose reads fail for 70 s tells WAIT_FAILING once and WAIT_ANSWERS at the first read that answers; one that fails for 55 s tells neither', async (t) => {
  for (const seconds of [70, 55]) {
    const { w } = await endOf(t);
    const until = w.clock.now() + seconds;
    const answer = await w.runner.polled(async () => {
      if (w.clock.now() < until) throw new Error('503 Service Unavailable');
      return 'answered';
    });
    assert.equal(answer, 'answered');
    const lines = w.events.filter(([message]) => message.startsWith('The reads of the wait '));
    if (seconds === 70) assert.deepEqual(lines, [[WAIT_FAILING('the wait', 60, '503 Service Unavailable'), ECLog.WARNING], [WAIT_ANSWERS('the wait', 70), ECLog.WARNING]]);
    else assert.deepEqual(lines, []);
  }
  assert.equal(WAIT_FAILING('the wait', 60, 'm'), 'The reads of the wait have failed for 60 s with none answering (m); they are made again.');
  assert.equal(WAIT_ANSWERS('session 7', 70), 'The reads of session 7 answer again after 70 s of failed reads.');
  assert.equal(READS_FAILING_SECONDS, ORDER_WAIT_TOLD_SECONDS);
});

test('the ledger balance is withdrawn in part or whole and never above it', async (t) => {
  const { w } = await endOf(t);
  w.pox.state.ledger[WALLET.toLowerCase()] = 100n;
  w.chain.mine();
  assert.equal(await w.runner.ledgerBalance(), 100n);
  assert.equal(await w.runner.withdraw(30n), 30n);
  assert.equal(await w.runner.ledgerBalance(), 70n);
  await assert.rejects(w.runner.withdraw(71n), (e) => e instanceof RangeError && e.message === 'The balance inside the PoX holds 70 wei, less than 71: nothing was sent.');
  await assert.rejects(w.runner.withdraw(0), TypeError);
  assert.equal(await w.runner.withdraw(), 70n);
  assert.equal(await w.runner.ledgerBalance(), 0n);
  assert.equal(await w.runner.withdraw(), 0n);
  assert.deepEqual(sent(w).map(([name]) => name), ['withdraw', 'withdraw']);
});

test('reclaim takes back an unjudged result only from its time', async (t) => {
  const { w } = await endOf(t);
  w.pox.state.endTerms[2] = 1200;
  const order = w.pox.state.orders[0];
  w.chain.mine();
  await assert.rejects(w.runner.reclaim(0), RequestError);
  Object.assign(order, { status: 2, resultAt: headTime(w), resultBlock: w.chain.head });
  w.chain.mine();
  await assert.rejects(w.runner.reclaim(0), (e) => e instanceof RequestError && /reclaimable from/.test(e.message));
  assert.deepEqual(sent(w), []);
  await w.clock.sleep(1300);
  w.reader.state.settlements[0] = [0, 0n, 0n, 0n, 10n ** 18n, 5];
  const settled = await w.runner.reclaim(0);
  assert.equal(order.outcome, 5);
  assert.equal(settled.outcome, 5);
  assert.deepEqual(sent(w).map(([name]) => name), ['reclaim']);
});

test('reclaim waits while a verdict is held, and the verdict decides', async (t) => {
  const { w } = await endOf(t);
  w.pox.state.endTerms[2] = 1200;
  const order = w.pox.state.orders[0];
  Object.assign(order, { status: 2, resultAt: headTime(w), resultBlock: w.chain.head });
  w.approvals.state.held[0] = true;
  await jump(w, 2000);
  at(w, 30, () => w.chain.actions.push((ctx) => {
    delete w.approvals.state.held[0];
    order.outcome = 1;
    w.pox.state.verdicts[0] = [0x10, ctx.timestamp];
  }));
  assert.equal((await w.runner.reclaim(0)).verdictWord, 0x10);
  assert.deepEqual(sent(w), []);
});

// ---- attachTask ----

// A request of the wallet with its strings (its payload string `payloadString`
// where it is given, a text or its bytes), its keys kept in the store
// where `kept`, its files served by the caller's API where `served`, and,
// where `placed`, an order of NODE placed on it `placedAgo` seconds ago,
// approved where `approved` (orderId null without one); the runner holds no
// keys of it.
const attachable = async (t, { served = true, kept = true, placedAgo = 0, approved = false, placed = true, payloadString = null } = {}) => {
  const { w } = await endOf(t);
  const keys = newKeys();
  const challenge = utf8Bytes('the challenge\'s line');
  const payload = utf8Bytes('the sealed payload');
  const challengeCid = cidv1Raw(challenge);
  const payloadCid = cidv1Raw(payload);
  if (kept) await (await w.runner.keyRing()).keep(challengeCid, keys);
  w.kubo.serve(CAT, challengeCid, challenge);
  if (served) w.kubo.serve(CAT, payloadCid, payload);
  const strings = [
    imageString('QmSecurelockTree', 'tz', 'QmCompose', challengeCid), payloadString ?? `v4:${payloadCid}:${'a'.repeat(64)}`, `v4::${'b'.repeat(64)}`, ''
  ];
  const requestId = w.pox.state.requests.length;
  w.chain.actions.push((ctx) => {
    w.pox.state.requests.push({
      owner: WALLET.toLowerCase(), hours: 1, status: 0, escrow: 10n ** 18n, taken: 0n, createdAt: ctx.timestamp, createdBlock: ctx.block,
      session: false, pinned: null, order: null, strings, arguments: []
    });
    ctx.emit(POX, 'DORequestData', [requestId, ...strings]);
  });
  w.chain.mine();
  if (!placed) return { w, keys, requestId, orderId: null, challengeCid, payloadCid };
  w.chain.actions.push((ctx) => placeOrder(w.pox, requestId, NODE, ctx.timestamp));
  w.chain.mine();
  const orderId = w.pox.state.orders.length - 1;
  if (approved) Object.assign(w.pox.state.orders[orderId], { status: 1, approvedAt: w.pox.state.orders[orderId].placedAt });
  if (placedAgo) await jump(w, placedAgo);
  w.chain.mine();
  return { w, keys, requestId, orderId, challengeCid, payloadCid };
};

test('attachTask without the keys of its request approves nothing', async (t) => {
  const { w, requestId, orderId } = await attachable(t, { kept: false });
  const error = await w.runner.attachTask(orderId).catch((e) => e);
  assert.ok(error instanceof RequestError);
  assert.equal(error.message, KEYS_NOT_HELD(requestId, openResultKeyStore().location(), KEYS_CANCEL(requestId)));
  assert.deepEqual(sent(w), []);
  assert.equal(w.pox.state.orders[orderId].status, 0);
});

test('attachTask of a request whose payload string is no UTF-8 text and whose keys are not held ends with the error of keys not held, by its order and by its id, and approves nothing', async (t) => {
  for (const placed of [true, false]) {
    const { w, requestId, orderId } = await attachable(t, { kept: false, placed, payloadString: noText('v4:', `:${'a'.repeat(64)}`) });
    // A call that has not ended by then ends with the error of a closed
    // runner.
    at(w, READS_FAILING_SECONDS * 2, () => w.runner.close());
    const error = await w.runner.attachTask(placed ? orderId : { request: requestId }).catch((e) => e);
    assert.ok(error instanceof RequestError, error && error.message);
    assert.equal(error.message, KEYS_NOT_HELD(requestId, openResultKeyStore().location(), KEYS_CANCEL(requestId)));
    assert.deepEqual([error.doRequestId, error.orderId], [requestId, orderId]);
    assert.deepEqual(sent(w), []);
  }
});

test('attachTask with keys that do not open approves nothing', async (t) => {
  const { w, requestId, orderId, challengeCid } = await attachable(t, { kept: false });
  const keys = newKeys();
  await openResultKeyStore().put(challengeCid, plainEntry(OTHER.toLowerCase(), keys.clientChallenge, keys.seed));
  const error = await w.runner.attachTask(orderId).catch((e) => e);
  assert.equal(error.message, KEYS_NOT_HELD(requestId, openResultKeyStore().location(), KEYS_CANCEL(requestId)));
  assert.ok(w.events.some(([message]) => message.includes(`This entry is sealed for the wallet ${OTHER.toLowerCase()}`)));
  assert.deepEqual(sent(w), []);
  assert.equal(w.pox.state.orders[orderId].status, 0);
});

test('attachTask with a file nobody serves approves nothing', async (t) => {
  const { w, requestId, orderId, payloadCid } = await attachable(t, { served: false });
  const error = await w.runner.attachTask({ request: requestId }).catch((e) => e);
  assert.ok(error instanceof RequestError);
  assert.equal(error.message, FILE_NOT_SERVED(payloadCid, requestId));
  assert.deepEqual(sent(w), []);
  assert.equal(w.pox.state.orders[orderId].status, 0);
  assert.equal(w.runner.getStatus(), ECStatus.ERROR);
  assert.equal(w.events.filter(([message]) => message === error.message).length, 1);
});

test('attachTask of an order placed hours ago rejects it and cancels its request', async (t) => {
  const { w, requestId, orderId } = await attachable(t, { placedAgo: 3 * 3600 });
  const error = await w.runner.attachTask(orderId).catch((e) => e);
  assert.ok(error instanceof NoNodeError);
  assert.equal(error.message, TOO_NEAR_CANCELLED(orderId, requestId));
  assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder', '_cancelDORequest']);
  assert.equal(w.pox.state.requests[requestId].status, 2);
});

test('attachTask without the keys of its request names the call that serves it: cancelRequest of a request AVAILABLE, terminateOrder of an order PROCESSING, none of an order that has ended', async (t) => {
  const available = await attachable(t, { kept: false, placed: false });
  let error = await available.w.runner.attachTask({ request: available.requestId }).catch((e) => e);
  assert.equal(error.message, KEYS_NOT_HELD(available.requestId, openResultKeyStore().location(), KEYS_CANCEL(available.requestId)));
  assert.equal(error.message, `The keys of request ${available.requestId} are not in ${openResultKeyStore().location()}: its result could not be opened. Attach where they are, or cancelRequest(${available.requestId}).`);

  const running = await attachable(t, { kept: false, approved: true });
  error = await running.w.runner.attachTask(running.orderId).catch((e) => e);
  assert.equal(error.message, KEYS_NOT_HELD(running.requestId, openResultKeyStore().location(), KEYS_TERMINATE(running.orderId)));
  assert.ok(error.message.endsWith(`Attach where they are, or terminateOrder(${running.orderId}).`));

  const ended = await attachable(t, { kept: false });
  ended.w.pox.state.orders[ended.orderId].status = 2;
  ended.w.chain.mine();
  error = await ended.w.runner.attachTask({ request: ended.requestId }).catch((e) => e);
  assert.equal(error.message, KEYS_NOT_HELD(ended.requestId, openResultKeyStore().location(), ''));
  assert.ok(error.message.endsWith('Attach where they are.'));
  for (const { w } of [available, running, ended]) assert.deepEqual(sent(w), []);
});

// The node's start and result `stored` of order `orderId` of `w` once the
// order is PROCESSING, by the task wallet of `keys`.
const postsOnceRunning = (w, keys, orderId, stored) => {
  let posted = false;
  w.clock.waits.push(() => {
    if (!posted && w.pox.state.orders[orderId].status === 1) {
      posted = true;
      w.chain.actions.push((ctx) => {
        startOrder(w.pox, orderId, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx);
        resultOrder(w.pox, orderId, stored, ctx);
      });
    }
  });
};

// The first hand-over of a transaction of the PoX's `name`, where `act(ctx)`
// is put first in the next block, as another wallet's send.
const before = (w, name, act) => {
  let done = false;
  w.chain.sendHooks.push((hash, handed, tx) => {
    if (done || w.chain.model(tx.to).iface.parseTransaction({ data: tx.data }).name !== name) return null;
    done = true;
    w.chain.actions.push(act);
    return null;
  });
};

// The PoX's `name` of `args` sent by `from` in the block of `ctx`.
const sendOf = (w, name, args, from, ctx) => w.pox.sends[name](w.pox.state, args, {
  from: from.toLowerCase(), gasPrice: null, timestamp: ctx.timestamp, block: ctx.block, model: (address) => w.chain.model(address),
  emit: (event, values) => ctx.emit(POX, event, values)
});

test('attachTask of an order too near whose rejection is refused because another send approved it cancels nothing and reads its result', async (t) => {
  const { w, keys, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
  const { stored, resultTxt, cid } = await storedOf(keys, orderId, CHAIN, POX, { text: 'approved by another' });
  w.kubo.serve(CAT, cid, resultTxt);
  postsOnceRunning(w, keys, orderId, stored);
  before(w, 'rejectOrder', (ctx) => sendOf(w, '_approveOrder', [BigInt(orderId)], NODE, ctx));
  const result = await w.runner.attachTask(orderId);
  assert.equal(result.resultValue, 'approved by another');
  assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder']);
  assert.equal(w.pox.state.requests[requestId].status, 1);
  assert.ok(!w.events.some(([message]) => message.includes('ends too near to run: it is rejected')));
});

test('attachTask of an order too near whose rejection the wallet\'s user refuses asks the wallet once and ends with that refusal: the order stays OPEN, its request booked with its escrow', async (t) => {
  for (const byRequest of [false, true]) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
    const wallet = askingWallet(w, w.runner, ['rejectOrder']);
    const error = await w.runner.attachTask(byRequest ? { request: requestId } : orderId).catch((e) => e);
    assert.ok(error instanceof SendRefused, error && error.message);
    assert.equal(error.message, `The rejection of order ${orderId}: the transaction was not taken (the wallet refused it). Nothing was sent.`);
    assert.deepEqual([error.byWallet, error.cause], [true, wallet.refusals[0]]);
    assert.deepEqual(wallet.asked, ['rejectOrder']);
    assert.deepEqual(sent(w), []);
    const request = w.pox.state.requests[requestId];
    assert.deepEqual([w.pox.state.orders[orderId].status, request.status, request.escrow], [0, 1, ATTACHED_ESCROW]);
    assert.equal(w.runner.getStatus(), ECStatus.ERROR);
  }
});

test('attachTask whose approval the wallet\'s user refuses asks the wallet once and ends with an error that names the order, which stands OPEN, and its request; one another send approved as the wallet asked is read to its result', async (t) => {
  for (const [byRequest, approvedByThen] of [[false, false], [true, false], [false, true]]) {
    const { w, keys, requestId, orderId } = await attachable(t);
    const { stored, resultTxt, cid } = await storedOf(keys, orderId, CHAIN, POX, { text: 'approved by another' });
    w.kubo.serve(CAT, cid, resultTxt);
    postsOnceRunning(w, keys, orderId, stored);
    const wallet = askingWallet(w, w.runner, ['_approveOrder']);
    if (approvedByThen) {
      const ask = wallet.sendUncheckedTransaction;
      wallet.sendUncheckedTransaction = (tx) => {
        w.chain.sendAs(NODE, POX, '_approveOrder', [orderId]);
        w.chain.mine();
        return ask(tx);
      };
    }
    const ended = await w.runner.attachTask(byRequest ? { request: requestId } : orderId).catch((e) => e);
    assert.deepEqual(wallet.asked, ['_approveOrder']);
    assert.deepEqual(sent(w), []);
    if (approvedByThen) {
      assert.equal(ended.resultValue, 'approved by another', ended && ended.message);
      assert.ok(w.events.some(([message]) => message === `The approval of order ${orderId} was refused (the wallet refused it); its status decides.`));
      continue;
    }
    assert.ok(ended instanceof RequestError && !(ended instanceof NoNodeError), ended && ended.message);
    assert.equal(ended.message, `The approval of order ${orderId}: the transaction was not taken (the wallet refused it). Nothing was sent. Order ${orderId} of request ${requestId} stands OPEN until it is approved or its start time-out passes, after which its node may reject it: attachTask(${orderId}) approves it, and cancelRequest(${requestId}) rejects it and cancels the request.`);
    assert.deepEqual([ended.doRequestId, ended.orderId], [requestId, orderId]);
    assert.ok(ended.cause instanceof SendRefused && ended.cause.byWallet);
    assert.equal(ended.cause.cause, wallet.refusals[0]);
    const request = w.pox.state.requests[requestId];
    assert.deepEqual([w.pox.state.orders[orderId].status, request.status, request.escrow], [0, 1, ATTACHED_ESCROW]);
    assert.equal(w.runner.getStatus(), ECStatus.ERROR);
    assert.equal(w.events.filter(([message]) => message === ended.message).length, 1);
    // The call it names returns the escrow.
    assert.equal(await w.runner.cancelRequest(requestId), true);
    assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], ATTACHED_ESCROW);
  }
});

test('attachTask of an order too near whose rejection a node refuses sends it again CHAIN_POLL_SECONDS later while the order stays OPEN', async (t) => {
  const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
  // The first three rejections handed over are refused by the node, which
  // takes the fourth.
  const handed = [];
  w.chain.sendHooks.push((hash, before, tx) => {
    if (w.pox.iface.parseTransaction({ data: tx.data }).name !== 'rejectOrder') return null;
    handed.push(w.clock.now());
    if (handed.length <= 3) throw rpcError(-32000, 'insufficient funds for gas * price + value');
    return null;
  });
  const error = await w.runner.attachTask(orderId).catch((e) => e);
  assert.ok(error instanceof NoNodeError, error && error.message);
  assert.equal(handed.length, 4);
  for (let i = 1; i < handed.length; i += 1) assert.ok(handed[i] - handed[i - 1] >= CHAIN_POLL_SECONDS, `${handed}`);
  assert.deepEqual([w.pox.state.orders[orderId].outcome, w.pox.state.requests[requestId].status], [4, 2]);
  assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], ATTACHED_ESCROW);
});

test('attachTask of an order too near whose cancel a placement overtakes ends with TOO_NEAR_BOOKED naming the order placed, and no NoNodeError', async (t) => {
  const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
  before(w, '_cancelDORequest', (ctx) => placeOrder(w.pox, requestId, OTHER, ctx.timestamp));
  const error = await w.runner.attachTask(orderId).catch((e) => e);
  const placed = w.pox.state.orders.length - 1;
  assert.ok(error instanceof RequestError && !(error instanceof NoNodeError));
  assert.equal(error.message, TOO_NEAR_BOOKED(orderId, requestId, placed, 'attachTask'));
  assert.equal(error.message, `Order ${orderId} ends too near to run: it is rejected, and a node placed order ${placed} on request ${requestId} before its cancel: attachTask(${placed}) serves that order.`);
  assert.deepEqual([error.doRequestId, error.orderId], [requestId, orderId]);
  assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder', '_cancelDORequest']);
  assert.equal(w.pox.state.requests[requestId].status, 1);
});

// The escrow of attachable's request, and what the gas table credits a node
// for its two sends of an order it rejects, in wei.
const ATTACHED_ESCROW = 10n ** 18n;
const NODE_CREDIT = 3n * 10n ** 14n;

test('attachTask of an order too near whose node rejects it ahead of the runner sends no cancel where the rejection ended the request, and cancels one it left AVAILABLE: a NoNodeError with what came back', async (t) => {
  for (const credit of [NODE_CREDIT, 0n]) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
    w.pox.state.nodeCredit = credit;
    w.chain.aheadOf('rejectOrder', () => w.chain.sendAs(NODE, POX, 'rejectOrder', [orderId]));
    const error = await w.runner.attachTask(orderId).catch((e) => e);
    assert.ok(error instanceof NoNodeError, error && error.message);
    assert.deepEqual([error.doRequestId, error.orderId], [requestId, orderId]);
    const came = credit === 0n ? CAME_BACK : CAME_BACK_LESS(orderId, ATTACHED_ESCROW - credit, credit);
    assert.equal(error.message, TOO_NEAR_CANCELLED(orderId, requestId, came));
    assert.deepEqual(sent(w).map(([name]) => name), credit === 0n ? ['rejectOrder', '_cancelDORequest'] : ['rejectOrder']);
    assert.deepEqual([w.pox.state.requests[requestId].status, w.pox.state.ledger[WALLET.toLowerCase()]], [2, ATTACHED_ESCROW - credit]);
  }
  assert.equal(TOO_NEAR_CANCELLED(4, 2), 'Order 4 ends too near to run: it is rejected, and request 2 was cancelled; its escrow is in your balance inside the PoX.');
  assert.equal(TOO_NEAR_CANCELLED(4, 2, CAME_BACK_LESS(4, 70n, 30n)), "Order 4 ends too near to run: it is rejected, and request 2 was cancelled; the node of order 4 rejected that order, which was not approved, and so ended the request: 30 wei of the request's escrow went to the node, for the gas of its placement and its rejection, and the rest, 70 wei, is in your balance inside the PoX.");
});

// The attachable request whose OPEN order `by` rejects its start time-out
// after its placement: NODE, credited NODE_CREDIT, which ends the request,
// or WALLET, which then cancels it.
const canceledBy = async (t, by) => {
  const o = await attachable(t, { placedAgo: 900 });
  o.w.pox.state.nodeCredit = NODE_CREDIT;
  o.w.chain.sendAs(by, POX, 'rejectOrder', [o.orderId]);
  if (by === WALLET) o.w.chain.sendAs(by, POX, '_cancelDORequest', [o.requestId]);
  o.w.chain.mine();
  assert.equal(o.w.pox.state.requests[o.requestId].status, 2);
  return o;
};

test('attachTask of a request that is CANCELED tells what came back of its escrow by the logs of its end: the whole of it, or the refund and the node\'s credit', async (t) => {
  for (const by of [NODE, WALLET]) {
    const { w, requestId, orderId } = await canceledBy(t, by);
    const came = by === NODE ? CAME_BACK_LESS(orderId, ATTACHED_ESCROW - NODE_CREDIT, NODE_CREDIT) : CAME_BACK;
    for (const target of [orderId, { request: requestId }]) {
      const error = await w.runner.attachTask(target).catch((e) => e);
      assert.ok(error instanceof RequestError && !(error instanceof NoNodeError), error && error.message);
      assert.equal(error.message, IS_CANCELED(requestId, came));
      assert.deepEqual([error.doRequestId, error.orderId], [requestId, typeof target === 'number' ? orderId : null]);
    }
    assert.deepEqual(sent(w), []);
  }
});

test('the log of a request\'s cancel is looked for from the block of the read down, in queries of at most LOG_RANGE_BLOCKS blocks, up to the first that holds it: one query for a cancel some hundred thousand blocks after the request was made; and never below the block it was made in', async (t) => {
  // [the blocks between the request's order's rejection and its cancel, those
  // after the cancel, the queries asked].
  for (const [between, later, asked] of [[250000, 10, 1], [0, 2 * LOG_RANGE_BLOCKS + 5, 3]]) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 900 });
    const created = w.pox.state.requests[requestId].createdBlock;
    w.chain.sendAs(WALLET, POX, 'rejectOrder', [orderId]);
    w.chain.mine();
    w.chain.idle(between);
    w.chain.sendAs(WALLET, POX, '_cancelDORequest', [requestId]);
    w.chain.mine();
    w.chain.idle(later);
    const { head } = w.chain;
    w.chain.every = null;
    const queries = [];
    const cancelled = w.pox.iface.getEvent('DORequestCancelled').topicHash;
    const answer = w.chain.answer.bind(w.chain);
    w.chain.answer = (method, params, index) => {
      if (method === 'eth_getLogs' && params[0].topics[0] === cancelled) queries.push([Number(BigInt(params[0].fromBlock)), Number(BigInt(params[0].toBlock))]);
      return answer(method, params, index);
    };
    const error = await w.runner.attachTask(orderId).catch((e) => e);
    assert.equal(error.message, IS_CANCELED(requestId, CAME_BACK));
    assert.equal(queries.length, asked);
    queries.forEach(([from, to], i) => assert.deepEqual([from, to], [Math.max(created, head - (i + 1) * LOG_RANGE_BLOCKS + 1), head - i * LOG_RANGE_BLOCKS]));
    if (between === 0) assert.equal(queries[asked - 1][0], created, 'the last query begins at the block the request was made in');
  }
});

test('the result of an order that was rejected says that it has none and gets no verdict, and what stands of its request: AVAILABLE, booked by another order, or CANCELED with what came back; it points to no verdict and no settlement', async (t) => {
  const escrow = 10n ** 18n;
  // Who rejects the OPEN order 0 of request 0, what then happens to the
  // request, whether it is a session's, and what the result says of it.
  for (const [by, then, session, stands] of [
    [WALLET, null, false, ENDED_STANDS[REQUEST_AVAILABLE](0)],
    [WALLET, 'placed', false, 'is booked by order 1: attachTask(1) goes on with the task and answers its result.'],
    [WALLET, 'placed', true, 'is booked by order 1: attachSession(1) approves it and gives its handle.'],
    [WALLET, 'cancelled', false, ENDED_STANDS[REQUEST_CANCELED](0, 0, CAME_BACK)],
    [NODE, null, false, ENDED_STANDS[REQUEST_CANCELED](0, 0, CAME_BACK_LESS(0, escrow - NODE_CREDIT, NODE_CREDIT))]
  ]) {
    const { w, record } = await endOf(t);
    Object.assign(w.pox.state.orders[0], { status: 0, approvedAt: 0 });
    w.pox.state.nodeCredit = NODE_CREDIT;
    await jump(w, START_TIMEOUT);
    w.chain.sendAs(by, POX, 'rejectOrder', [0]);
    if (then === 'cancelled') w.chain.sendAs(by, POX, '_cancelDORequest', [0]);
    w.chain.mine();
    if (then === 'placed') w.chain.actions.push((ctx) => placeOrder(w.pox, 0, OTHER, ctx.timestamp));
    w.chain.mine();
    const result = await w.runner.getResultFromOrder({ ...record, session });
    const name = `${by} ${then} ${session}`;
    const block = Number(/At block (\d+) request 0 /.exec(result.resultTold)[1]);
    assert.equal(result.resultTold, `${REJECTED_UNRUN(0, block, 0)}${stands}`, name);
    assert.deepEqual([result.ended, result.outcome, result.success, result.report, result.resultTaskCodeInt], ['it was rejected', 4, false, null, null], name);
    assert.doesNotMatch(result.resultTold, /validators|decides|settlement/, name);
    assert.equal(w.events.filter(([message, level]) => message === result.resultTold && level === ECLog.WARNING).length, 1, name);
    assert.ok(!w.events.some(([message]) => message.includes('settlement(0)')), name);
    assert.deepEqual(sent(w), [], name);
  }
  assert.equal(REJECTED_UNRUN(7, 12, 3), 'Order 7 was rejected before it ran: it has no result and gets no verdict. At block 12 request 3 ');
});

test('attachTask of an order its node rejects while the call reads it answers the result of a rejected order, with what came back of the request the rejection ended', async (t) => {
  const { w, requestId, orderId } = await attachable(t, { placedAgo: 900 });
  w.pox.state.nodeCredit = NODE_CREDIT;
  const dispatch = w.runner.dispatchECEvent;
  w.runner.dispatchECEvent = (message, ...more) => {
    dispatch(message, ...more);
    if (message !== `Order ${orderId} of node ${NODE} is placed on request ${requestId}.`) return;
    w.chain.sendAs(NODE, POX, 'rejectOrder', [orderId]);
    w.chain.mine();
  };
  const result = await w.runner.attachTask(orderId);
  const block = Number(/At block (\d+) request /.exec(result.resultTold)[1]);
  assert.equal(result.resultTold, `${REJECTED_UNRUN(orderId, block, requestId)}${ENDED_STANDS[REQUEST_CANCELED](requestId, orderId, CAME_BACK_LESS(orderId, ATTACHED_ESCROW - NODE_CREDIT, NODE_CREDIT))}`);
  assert.deepEqual([result.ended, result.outcome, result.report], ['it was rejected', 4, null]);
  assert.deepEqual(sent(w), []);
});

test('settlement answers alike for an order whose node\'s rejection ended its request and one whose data owner rejected it and cancelled the request: zeros and the outcome rejected', async (t) => {
  for (const by of [NODE, WALLET]) {
    const { w, orderId } = await canceledBy(t, by);
    assert.deepEqual(await w.runner.settlement(orderId), {
      orderId, hoursBilled: 0, workWei: 0n, feesWei: 0n, chainPaidWei: 0n, refundWei: 0n, outcome: 4, outcomeName: 'rejected', verdictWord: 0, judgedAt: 0
    });
    assert.deepEqual(sent(w), []);
  }
});

test('attachTask approves an open order and reads its result', async (t) => {
  const { w, keys, orderId } = await attachable(t);
  const { stored, resultTxt, cid } = await storedOf(keys, orderId, CHAIN, POX, { text: 'attached' });
  w.kubo.serve(CAT, cid, resultTxt);
  let posted = false;
  w.clock.waits.push(() => {
    if (!posted && w.pox.state.orders[orderId].status === 1) {
      posted = true;
      w.chain.actions.push((ctx) => {
        startOrder(w.pox, orderId, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx);
        resultOrder(w.pox, orderId, stored, ctx);
      });
    }
  });
  const result = await w.runner.attachTask(orderId);
  assert.equal(result.resultValue, 'attached');
  assert.deepEqual(sent(w).map(([name]) => name), ['_approveOrder']);
});

test('attachTask of an order a LIVE verdict ends while it waits, or ended before it, answers the refund', async (t) => {
  for (const ended of [false, true]) {
    const { w, keys, orderId } = await attachable(t, { approved: true });
    w.chain.actions.push((ctx) => startOrder(w.pox, orderId, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx));
    if (ended) judgedLive(w, orderId);
    else at(w, 60, () => judgedLive(w, orderId));
    w.chain.mine();
    const result = await w.runner.attachTask(orderId);
    assert.deepEqual([result.orderId, result.ended, result.outcome, result.success], [orderId, REFUNDED_LIVE, 2, false]);
    assert.deepEqual([result.report.row, result.resultHash, result.resultTaskCodeInt], ['ended', '', null]);
    assert.ok(w.clock.now() - w.pox.state.verdicts[orderId][1] <= 10);
    assert.deepEqual(sent(w), []);
  }
});

// ---- what follows a send is read with the send in it ----

// The lines of `w` that tell a send that was refused.
const refusals = (w) => w.events.map(([message]) => message).filter((message) => message.includes(' was refused ('));

test('attachTask of an order too near, the reads after each of its sends answered by a replica a block behind it: the request is cancelled, its whole escrow is told, and no text names the rejected order as placed', async (t) => {
  for (const behind of [1, 3, 6, 10, 16]) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
    const replica = w.chain.behindSends(WALLET, behind);
    const error = await w.runner.attachTask(orderId).catch((e) => e);
    assert.ok(error instanceof NoNodeError, `${behind}: ${error && error.message}`);
    assert.equal(error.message, TOO_NEAR_CANCELLED(orderId, requestId, CAME_BACK), String(behind));
    assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder', '_cancelDORequest'], String(behind));
    const request = w.pox.state.requests[requestId];
    assert.deepEqual([request.status, request.escrow, w.pox.state.ledger[WALLET.toLowerCase()]], [2, 0n, ATTACHED_ESCROW], String(behind));
    assert.deepEqual(refusals(w), [], String(behind));
    assert.equal(replica.answered, behind);
  }
});

// The cancels of `w` whose gas estimate and its replay a replica answers on
// the state before the runner's last send, the first `count` of them: the
// PoX's refusal of a request that is BOOKED. Answers the times of the test's
// clock at which a cancel was estimated.
const cancelsRefused = (w, count) => {
  const replica = w.chain.behindSends(WALLET, 0);
  replica.passesOn = true;
  const index = w.chain.replicas.indexOf(replica);
  const { selector } = w.pox.iface.getFunction('_cancelDORequest');
  const estimated = [];
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, asked) => {
    const cancels = ['eth_estimateGas', 'eth_call'].includes(method) && String(params[0].data).startsWith(selector);
    if (method === 'eth_estimateGas' && cancels) estimated.push(w.clock.now());
    return answer(method, params, cancels && estimated.length <= count ? index : asked);
  };
  return estimated;
};

test('a cancel refused over the status of a request that reads AVAILABLE is sent again CHAIN_POLL_SECONDS later and lands, CANCEL_ATTEMPTS times in all; refused each time it ends with the PoX\'s reason, the request AVAILABLE and no order named as placed', async (t) => {
  assert.equal(CANCEL_ATTEMPTS, 3);
  for (let refused = 0; refused <= CANCEL_ATTEMPTS; refused += 1) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
    const estimated = cancelsRefused(w, refused);
    const error = await w.runner.attachTask(orderId).catch((e) => e);
    assert.equal(estimated.length, Math.min(refused + 1, CANCEL_ATTEMPTS));
    for (let i = 1; i < estimated.length; i += 1) assert.ok(estimated[i] - estimated[i - 1] >= CHAIN_POLL_SECONDS, `${estimated}`);
    assert.ok(error instanceof RequestError, error && error.message);
    if (refused < CANCEL_ATTEMPTS) {
      assert.ok(error instanceof NoNodeError, error.message);
      assert.equal(error.message, TOO_NEAR_CANCELLED(orderId, requestId, CAME_BACK));
      assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder', '_cancelDORequest']);
      assert.deepEqual([w.pox.state.requests[requestId].status, w.pox.state.ledger[WALLET.toLowerCase()]], [2, ATTACHED_ESCROW]);
    } else {
      assert.ok(!(error instanceof NoNodeError));
      assert.equal(error.message, `The cancel of request ${requestId} was refused (execution reverted: ${STATUS_REFUSED}).`);
      assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder']);
      assert.deepEqual([w.pox.state.requests[requestId].status, w.pox.state.requests[requestId].escrow], [0, ATTACHED_ESCROW]);
    }
  }
});

test('an answer that names the rejected order as the one that books its request is asked again: the request is cancelled, and the rejected order is not named as placed', async (t) => {
  for (const stale of [2, 4]) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
    // The first `stale` reads of the request's status and of its order after
    // the rejection are answered on the state before it.
    const replica = w.chain.behindSends(WALLET, 0);
    replica.passesOn = true;
    const index = w.chain.replicas.indexOf(replica);
    const selectors = ['getDORequestStamp', 'orderOfDORequest'].map((name) => w.pox.iface.getFunction(name).selector);
    const answer = w.chain.answer.bind(w.chain);
    let left = stale;
    w.chain.answer = (method, params, asked) => {
      const read = method === 'eth_call' && selectors.some((selector) => String(params[0].data).startsWith(selector));
      if (!read || replica.frozen === null || left === 0) return answer(method, params, asked);
      left -= 1;
      return answer(method, params, index);
    };
    const error = await w.runner.attachTask(orderId).catch((e) => e);
    assert.equal(left, 0);
    assert.ok(error instanceof NoNodeError, error && error.message);
    assert.equal(error.message, TOO_NEAR_CANCELLED(orderId, requestId, CAME_BACK));
    assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder', '_cancelDORequest']);
    assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], ATTACHED_ESCROW);
  }
});

// What the FeeCeilingError of a cancel of request `id` tells of it.
const standsWithCall = (id) => `${CEILING_SENTENCE} Request ${id} stands AVAILABLE with its escrow: cancelRequest(${id}) cancels it once the ceiling admits the send.`;

// Request `requestId` of `w` as a cancel above the ceiling leaves it,
// AVAILABLE with its whole escrow; then the cancel of it under a ceiling
// that admits it, which returns that escrow.
const cancelledUnderHigherCeiling = async (w, requestId) => {
  const standing = () => [w.pox.state.requests[requestId].status, w.pox.state.requests[requestId].escrow, w.pox.state.ledger[WALLET.toLowerCase()] ?? 0n];
  assert.deepEqual(standing(), [0, ATTACHED_ESCROW, 0n]);
  w.runner.setMaxFeePerGas(100);
  assert.equal(await w.runner.cancelRequest(requestId), true);
  assert.deepEqual(standing(), [2, 0n, ATTACHED_ESCROW]);
};

test('attachTask of an order too near whose cancel the fee ceiling refuses, after the rejection, ends with the ceiling\'s error, which names the request, the order and the call that cancels it: the request AVAILABLE with its whole escrow', async (t) => {
  for (const byRequest of [false, true]) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
    underCeiling(w, w.runner);
    feeRisesAfter(w, 'rejectOrder');
    const error = await w.runner.attachTask(byRequest ? { request: requestId } : orderId).catch((e) => e);
    assert.ok(error instanceof FeeCeilingError, error && error.message);
    assert.equal(error.message, standsWithCall(requestId));
    assert.deepEqual([error.name, error.doRequestId, error.orderId], ['FeeCeilingError', requestId, orderId]);
    assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder']);
    assert.equal(w.runner.getStatus(), ECStatus.ERROR);
    assert.equal(w.events.filter(([message]) => message === error.message).length, 1);
    await cancelledUnderHigherCeiling(w, requestId);
  }
});

test('attachTask of a request no node takes in its wait, whose cancel the fee ceiling refuses, ends with the ceiling\'s error, which names the request and the call that cancels it', async (t) => {
  const { w, requestId } = await attachable(t, { placed: false });
  underCeiling(w, w.runner);
  feeRises(w);
  const error = await w.runner.attachTask({ request: requestId }).catch((e) => e);
  assert.ok(error instanceof FeeCeilingError, error && error.message);
  assert.equal(error.message, standsWithCall(requestId));
  assert.deepEqual([error.doRequestId, error.orderId], [requestId, null]);
  assert.deepEqual(sent(w), []);
  await cancelledUnderHigherCeiling(w, requestId);
});

test('a cancel sent again after a refusal over the request\'s status, which the fee ceiling then refuses, ends with the ceiling\'s error of the request', async (t) => {
  const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
  underCeiling(w, w.runner);
  const estimated = cancelsRefused(w, 1);
  let risen = false;
  w.clock.waits.push(() => {
    if (risen || estimated.length === 0) return;
    risen = true;
    feeRises(w);
  });
  const error = await w.runner.attachTask(orderId).catch((e) => e);
  assert.ok(error instanceof FeeCeilingError, error && error.message);
  assert.equal(error.message, standsWithCall(requestId));
  assert.deepEqual([error.doRequestId, error.orderId, estimated.length], [requestId, orderId, 2]);
  await cancelledUnderHigherCeiling(w, requestId);
});

test('a request a node booked, or another send cancelled, by the time the fee ceiling refuses its cancel is not told AVAILABLE: attachTask names the order placed, or what came back', async (t) => {
  for (const then of ['placed', 'cancelled']) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
    underCeiling(w, w.runner);
    feeRisesAfter(w, 'rejectOrder');
    onceEstimated(w, '_cancelDORequest', () => {
      if (then === 'placed') w.chain.actions.push((ctx) => placeOrder(w.pox, requestId, OTHER, ctx.timestamp));
      else w.chain.sendAs(WALLET, POX, '_cancelDORequest', [requestId]);
      w.chain.mine();
    });
    const error = await w.runner.attachTask(orderId).catch((e) => e);
    assert.ok(error instanceof RequestError, error && error.message);
    assert.equal(error instanceof NoNodeError, then === 'cancelled');
    assert.equal(error.message, then === 'placed'
      ? TOO_NEAR_BOOKED(orderId, requestId, w.pox.state.orders.length - 1, 'attachTask')
      : TOO_NEAR_CANCELLED(orderId, requestId, CAME_BACK));
    assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder'], 'the runner sends no cancel');
  }
});

// What the error of a send that is not sent (unsentSends.js) says stands: the
// OPEN order `order` of the request `id` it books, and the request AVAILABLE,
// each with the call that returns the escrow.
const openStands = (order, id, once) => `Order ${order} stands OPEN and books request ${id} with its escrow: cancelRequest(${id}) rejects it and cancels the request ${once}.`;
const availableStands = (id, once) => `Request ${id} stands AVAILABLE with its escrow: cancelRequest(${id}) cancels it ${once}.`;

// Order `orderId` of request `requestId` of `w` as a rejection not sent
// leaves it, OPEN, the request booked by it with its whole escrow, where
// `open`, else the request as a cancel not sent leaves it, AVAILABLE with
// that escrow; then, `send` admitted, cancelRequest() of the request, which
// returns that escrow.
const returnedOnceSent = async (w, send, requestId, orderId, open = true) => {
  const request = () => [w.pox.state.requests[requestId].status, w.pox.state.requests[requestId].escrow, w.pox.state.ledger[WALLET.toLowerCase()] ?? 0n];
  assert.deepEqual(request(), [open ? 1 : 0, ATTACHED_ESCROW, 0n]);
  if (open) assert.deepEqual([w.pox.state.requests[requestId].order, w.pox.state.orders[orderId].status], [orderId, 0]);
  send.admit();
  assert.equal(await w.runner.cancelRequest(requestId), true);
  assert.deepEqual(request(), [2, 0n, ATTACHED_ESCROW]);
  if (open) assert.equal(w.pox.state.orders[orderId].outcome, 4);
};

test('attachTask of an order too near whose rejection is not sent, for the fee ceiling or for the node\'s error answer to its gas estimate, ends with that reason and what stands, the order OPEN and its request booked with its escrow; once it is sent, cancelRequest returns the whole escrow', async (t) => {
  for (const reason of REASONS) {
    for (const byRequest of [false, true]) {
      const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
      const send = unsent(w, w.runner, reason, 'rejectOrder');
      send.begin();
      const error = await w.runner.attachTask(byRequest ? { request: requestId } : orderId).catch((e) => e);
      send.held(error, `The rejection of order ${orderId}`, openStands(orderId, requestId, send.once), [requestId, orderId]);
      assert.deepEqual(sent(w), []);
      assert.equal(w.runner.getStatus(), ECStatus.ERROR);
      assert.equal(w.events.filter(([message]) => message === error.message).length, 1);
      await returnedOnceSent(w, send, requestId, orderId);
    }
  }
});

test('attachTask of an order whose approval the fee ceiling or the node refuses until its end is too near, and whose rejection is then not sent, ends with what stands of the order and its request; once it is sent, cancelRequest returns the whole escrow', async (t) => {
  for (const reason of REASONS) {
    // The order's end is too near from 2,100 s after its placement on.
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2000 });
    const send = unsent(w, w.runner, reason, 'rejectOrder');
    if (reason === 'node') {
      w.chain.sendHooks.push((hash, before, tx) => {
        if (w.pox.iface.parseTransaction({ data: tx.data }).name === '_approveOrder') throw rpcError(-32000, 'insufficient funds for gas * price + value');
        return null;
      });
    }
    send.begin();
    const error = await w.runner.attachTask(orderId).catch((e) => e);
    send.held(error, `The rejection of order ${orderId}`, openStands(orderId, requestId, send.once), [requestId, orderId]);
    const approvals = w.events.filter(([message]) => message.startsWith(`The approval of order ${orderId} was ${reason === 'node' ? 'refused (' : 'not sent: '}`));
    assert.ok(approvals.length > 10, `${reason}: ${approvals.length}`);
    assert.ok(headTime(w) > w.pox.state.orders[orderId].placedAt + 2100);
    assert.deepEqual(sent(w), []);
    await returnedOnceSent(w, send, requestId, orderId);
  }
});

test('a rejection lost to another transaction of its nonce and then not sent again ends attachTask with what stands of the order and its request', async (t) => {
  for (const reason of REASONS) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
    const send = unsent(w, w.runner, reason, 'rejectOrder');
    // Another transaction of the wallet is mined at the nonce of the first
    // rejection handed over, before the node takes it.
    const handed = [];
    w.chain.sendHooks.push((hash, before, tx) => {
      if (w.chain.model(tx.to).iface.parseTransaction({ data: tx.data }).name !== 'rejectOrder') return null;
      handed.push(tx.nonce);
      if (handed.length > 1) return null;
      w.chain.sendAs(WALLET, TOKEN, 'approve', [OTHER, 1n]);
      w.chain.mine();
      send.begin();
      return null;
    });
    const error = await w.runner.attachTask(orderId).catch((e) => e);
    send.held(error, `The rejection of order ${orderId}`, openStands(orderId, requestId, send.once), [requestId, orderId]);
    assert.equal(handed.length, 1);
    await returnedOnceSent(w, send, requestId, orderId);
  }
});

test('an order another send approved, or its node rejected, by the time its rejection is not sent is not told OPEN: attachTask reads its result, tells what came back, or cancels the request the rejection left AVAILABLE', async (t) => {
  for (const reason of REASONS) {
    for (const then of ['approved', 'rejected', 'rejected for nothing']) {
      const { w, keys, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
      const { stored, resultTxt, cid } = await storedOf(keys, orderId, CHAIN, POX, { text: 'approved by another' });
      w.kubo.serve(CAT, cid, resultTxt);
      postsOnceRunning(w, keys, orderId, stored);
      w.pox.state.nodeCredit = then === 'rejected' ? NODE_CREDIT : 0n;
      const send = unsent(w, w.runner, reason, 'rejectOrder', () => {
        w.chain.sendAs(NODE, POX, then === 'approved' ? '_approveOrder' : 'rejectOrder', [orderId]);
        w.chain.mine();
      });
      send.begin();
      const ended = await w.runner.attachTask(orderId).catch((e) => e);
      const name = `${reason} ${then}: ${ended && ended.message}`;
      const told = w.events.filter(([message]) => /^The rejection of order \d+ was not sent, and at block \d+ it is no OPEN order of request \d+: its status decides\.$/.test(message));
      assert.equal(told.length, 1, name);
      if (then === 'approved') {
        assert.equal(ended.resultValue, 'approved by another', name);
        assert.deepEqual(sent(w), [], name);
      } else if (then === 'rejected') {
        assert.ok(ended instanceof NoNodeError, name);
        assert.equal(ended.message, TOO_NEAR_CANCELLED(orderId, requestId, CAME_BACK_LESS(orderId, ATTACHED_ESCROW - NODE_CREDIT, NODE_CREDIT)));
        assert.deepEqual(sent(w), [], name);
      } else if (reason === 'node') {
        assert.ok(ended instanceof NoNodeError, name);
        assert.equal(ended.message, TOO_NEAR_CANCELLED(orderId, requestId, CAME_BACK));
        assert.deepEqual(sent(w).map(([sentName]) => sentName), ['_cancelDORequest'], name);
      } else {
        // The ceiling refuses the cancel as well.
        send.held(ended, null, availableStands(requestId, send.once), [requestId, orderId]);
        await returnedOnceSent(w, send, requestId, orderId, false);
      }
    }
  }
});

test('attachTask whose cancel meets the node\'s error answer to its gas estimate, after its rejection of an order too near, after a wait no node ended, or as the cancel is sent again, ends with that answer and the request AVAILABLE with its whole escrow; once it is sent, cancelRequest returns it', async (t) => {
  for (const road of ['rejection', 'wait', 'again']) {
    const { w, requestId, orderId } = await attachable(t, road === 'wait' ? { placed: false } : { placedAgo: 2600 });
    const estimated = road === 'again' ? cancelsRefused(w, 1) : null;
    const send = unsent(w, w.runner, 'node', '_cancelDORequest');
    if (road === 'again') w.clock.waits.push(() => { if (estimated.length === 1) send.begin(); });
    else send.begin();
    const error = await w.runner.attachTask(road === 'rejection' ? orderId : { request: requestId }).catch((e) => e);
    send.held(error, `The cancel of request ${requestId}`, availableStands(requestId, send.once), [requestId, orderId]);
    assert.deepEqual(sent(w).map(([name]) => name), road === 'wait' ? [] : ['rejectOrder'], road);
    assert.equal(w.runner.getStatus(), ECStatus.ERROR);
    assert.equal(w.events.filter(([message]) => message === error.message).length, 1);
    await returnedOnceSent(w, send, requestId, orderId, false);
  }
});

test('a request a node booked, or another send cancelled, by the time the node answers the estimate of its cancel with an error is not told AVAILABLE: attachTask names the order placed, or what came back', async (t) => {
  for (const then of ['placed', 'cancelled']) {
    const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
    const send = unsent(w, w.runner, 'node', '_cancelDORequest', () => {
      if (then === 'placed') w.chain.actions.push((ctx) => placeOrder(w.pox, requestId, OTHER, ctx.timestamp));
      else w.chain.sendAs(WALLET, POX, '_cancelDORequest', [requestId]);
      w.chain.mine();
    });
    send.begin();
    const error = await w.runner.attachTask(orderId).catch((e) => e);
    assert.ok(error instanceof RequestError, error && error.message);
    assert.equal(error instanceof NoNodeError, then === 'cancelled');
    assert.equal(error.message, then === 'placed'
      ? TOO_NEAR_BOOKED(orderId, requestId, w.pox.state.orders.length - 1, 'attachTask')
      : TOO_NEAR_CANCELLED(orderId, requestId, CAME_BACK));
    assert.deepEqual(sent(w).map(([name]) => name), ['rejectOrder'], 'the runner sends no cancel');
  }
});

test('a cancel the PoX refuses for a reason other than the request\'s status is sent once and ends with that reason', async (t) => {
  const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
  let asked = 0;
  w.pox.sends._cancelDORequest = () => {
    asked += 1;
    throw new Revert('request escrowed by another implementation');
  };
  const error = await w.runner.attachTask(orderId).catch((e) => e);
  assert.ok(error instanceof RequestError && !(error instanceof NoNodeError));
  assert.equal(error.message, `The cancel of request ${requestId} was refused (execution reverted: request escrowed by another implementation).`);
  assert.equal(asked, 2, 'one estimate and its replay');
});

test('an order another node places between the rejection and the cancel is the one named, with the reads after the rejection answered by a replica a block behind it; placed in the rejection\'s own block, no cancel is sent', async (t) => {
  for (const behind of [0, 3, 6, 10]) {
    for (const sameBlock of [false, true]) {
      const { w, requestId, orderId } = await attachable(t, { placedAgo: 2600 });
      w.chain.behindSends(WALLET, behind);
      if (sameBlock) {
        // The placement follows the rejection's execution in its block.
        const { rejectOrder } = w.pox.sends;
        let armed = false;
        w.chain.aheadOf('rejectOrder', () => { armed = true; });
        w.pox.sends.rejectOrder = (s, args, ctx) => {
          rejectOrder(s, args, ctx);
          if (!armed) return;
          armed = false;
          placeOrder(w.pox, requestId, OTHER, ctx.timestamp);
        };
      } else {
        before(w, '_cancelDORequest', (ctx) => placeOrder(w.pox, requestId, OTHER, ctx.timestamp));
      }
      const error = await w.runner.attachTask(orderId).catch((e) => e);
      const placed = w.pox.state.orders.length - 1;
      assert.notEqual(placed, orderId);
      assert.ok(error instanceof RequestError && !(error instanceof NoNodeError), `${behind} ${sameBlock}: ${error && error.message}`);
      assert.equal(error.message, TOO_NEAR_BOOKED(orderId, requestId, placed, 'attachTask'), `${behind} ${sameBlock}`);
      assert.deepEqual(sent(w).map(([name]) => name), sameBlock ? ['rejectOrder'] : ['rejectOrder', '_cancelDORequest'], `${behind} ${sameBlock}`);
      assert.equal(w.pox.state.requests[requestId].status, 1);
    }
  }
});

test('terminateOrder, ledgerBalance, withdraw and cancelRequest called right after a send of the runner\'s read it, whichever replica answers', async (t) => {
  for (const behind of [1, 3, 6]) {
    const { w } = await endOf(t);
    w.pox.state.ledger[WALLET.toLowerCase()] = 100n;
    w.chain.mine();
    w.chain.behindSends(WALLET, behind);
    // A termination that landed is not sent again.
    assert.equal(await w.runner.terminateOrder(0), true);
    assert.equal(await w.runner.terminateOrder(0), true, String(behind));
    assert.deepEqual(sent(w).map(([name]) => name), ['terminateOrder']);
    // A withdrawal that landed has left the balance, and the next takes the rest.
    assert.equal(await w.runner.withdraw(30n), 30n);
    assert.equal(await w.runner.ledgerBalance(), 70n, String(behind));
    assert.equal(await w.runner.withdraw(), 70n, String(behind));
    assert.equal(await w.runner.withdraw(), 0n, String(behind));
    // What a cancel returned is in the balance the withdrawal reads.
    const now = headTime(w);
    w.pox.state.requests.push({
      owner: WALLET.toLowerCase(), hours: 1, status: 0, escrow: 10n ** 18n, taken: 0n, createdAt: now, createdBlock: w.chain.head, session: false,
      pinned: null, order: null, strings: ['', '', '', ''], arguments: []
    });
    w.chain.mine();
    assert.equal(await w.runner.cancelRequest(1), true);
    assert.equal(await w.runner.withdraw(), 10n ** 18n, String(behind));
    assert.equal(await w.runner.cancelRequest(1), true);
    assert.deepEqual(sent(w).map(([name]) => name), ['terminateOrder', 'withdraw', 'withdraw', '_cancelDORequest', 'withdraw']);
    assert.deepEqual(refusals(w), []);
  }
});

test('the settlement reclaim answers holds the reclaim, whichever replica answers', async (t) => {
  for (const behind of [1, 2, 4, 8]) {
    const { w } = await endOf(t);
    w.pox.state.endTerms[2] = 1200;
    Object.assign(w.pox.state.orders[0], { status: 2, resultAt: headTime(w), resultBlock: w.chain.head });
    const { reclaim } = w.pox.sends;
    w.pox.sends.reclaim = (s, args, ctx) => {
      reclaim(s, args, ctx);
      ctx.model(NAMED.reader).state.settlements[0] = [0, 0n, 0n, 0n, 10n ** 18n, 5];
    };
    await jump(w, 1300);
    w.chain.behindSends(WALLET, behind);
    const settled = await w.runner.reclaim(0);
    assert.deepEqual([settled.outcome, settled.refundWei], [5, 10n ** 18n], String(behind));
    assert.deepEqual(sent(w).map(([name]) => name), ['reclaim']);
  }
});

test('one notice and one expiry end an order, the reads after each answered by a replica a block behind it', async (t) => {
  for (const behind of [3, 14, 30]) {
    const { w, record } = await endOf(t, 1000000n);
    w.chain.behindSends(WALLET, behind);
    const result = await w.runner.getResultFromOrder(record);
    assert.deepEqual(sent(w).map(([name]) => name), ['notice', 'expire'], String(behind));
    assert.ok(sent(w).every(([, , time]) => time !== null));
    assert.deepEqual(refusals(w), [], String(behind));
    assert.equal(result.outcome, 3);
  }
});

test('a notice that stands is looked for again where a replica answers its logs empty, and is sent again only where none of those answers holds it', async (t) => {
  // How many of the queries of the notice's logs after its landing are
  // answered empty.
  for (const empty of [1, 4]) {
    const { w, record } = await endOf(t, 1000000n);
    const noticed = w.pox.iface.getEvent('OrderNoticed').topicHash;
    const answer = w.chain.answer.bind(w.chain);
    let left = empty;
    w.chain.answer = (method, params, index) => {
      const given = answer(method, params, index);
      if (method !== 'eth_getLogs' || params[0].topics[0] !== noticed || !given.length || left === 0) return given;
      left -= 1;
      return [];
    };
    assert.equal((await w.runner.getResultFromOrder(record)).outcome, 3);
    assert.equal(left, 0);
    assert.deepEqual(sent(w).map(([name]) => name), ['notice', 'expire'], String(empty));
    assert.deepEqual(refusals(w), [], String(empty));
  }
  // A reorganization of the chain drops the notice that landed.
  const { w, record } = await endOf(t, 1000000n);
  const noticed = w.pox.iface.getEvent('OrderNoticed').topicHash;
  const [order] = w.pox.state.orders;
  let dropped = false;
  w.clock.waits.push(() => {
    if (dropped || !order.noticedAt) return;
    dropped = true;
    order.noticedAt = 0;
    for (const block of w.chain.blocks) block.logs = block.logs.filter((log) => log.topics[0] !== noticed);
  });
  assert.equal((await w.runner.getResultFromOrder(record)).outcome, 3);
  assert.deepEqual(sent(w).map(([name]) => name), ['notice', 'notice', 'expire']);
});

// ---- a read that reverts ----

test('cancelRequest of an id the PoX does not hold ends with the PoX\'s reason and sends nothing', async (t) => {
  const { w } = await endOf(t);
  const served = w.chain.served.length;
  const error = await w.runner.cancelRequest(99).catch((e) => e);
  assert.ok(error instanceof ReadReverted);
  assert.equal(error.reason, 'The request id does not exist');
  assert.equal(error.message, `The contract reverts the read at block ${error.block}: The request id does not exist. Nothing was sent.`);
  assert.deepEqual(sent(w), []);
  assert.ok(w.chain.served.slice(served).filter(([method]) => method === 'eth_call').length === 1);
});

test('a revert at a block below a head the reads read is asked again, and one at the head is the contract\'s answer', async (t) => {
  const { w } = await endOf(t);
  const reads = w.runner.chainReads();
  const head = await reads.head();
  const revert = (block) => Object.assign(new Error('execution reverted'), { code: 'CALL_EXCEPTION', reason: 'The order id does not exist', readBlock: block });
  assert.equal(reads.reverted(revert(head.number - 1)), null);
  assert.ok(reads.reverted(revert(head.number)) instanceof ReadReverted);
  assert.equal(reads.reverted({ code: 'CALL_EXCEPTION', reason: null, readBlock: head.number }), null);
  assert.equal(reads.reverted(Object.assign(new Error('header not found'), { readBlock: head.number })), null);
  await assert.rejects(w.runner.terminateOrder(77), (e) => e instanceof ReadReverted && e.reason === 'The order id does not exist');
  await assert.rejects(w.runner.reclaim(77), (e) => e instanceof ReadReverted && e.reason === 'The order id does not exist');
  assert.deepEqual(sent(w), []);
});
