// sends.Sender and chainReads over a stand-in chain (test/helpers/chainStandIn.js)
// with two replicas, a pool and blocks the test's clock makes every five
// seconds: each case ends with the number of requests on the chain. The add
// is the purpose of most cases: its effect is chainReads.requestOf, the
// request of the wallet whose image string names the challenge, judged
// eight blocks below the head. A wallet that holds its key (an ethers
// Wallet) is signed for by the runner; a browser wallet signs and hands
// over itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { Chain, Replica, Revert, TestClock, noText, revertError, rpcError } from './helpers/chainStandIn.js';
import { poxModel, tokenModel } from './helpers/poxModels.js';
import { POX_ABI } from '../contract/abi/poxAbi.js';
import { TOKEN_ABI } from '../contract/abi/tokenAbi.js';
import { ChainReads, Highest, NotHeld, requestOf, requestStrings } from '../chainReads.js';
import {
  CAP_BELOW_BASE_FEE, CAP_NO_BASE_FEE, CHAIN_STILL, ESTIMATE_ANSWERED, HANDOVER_REFUSED, NO_RECEIPT, POLL_SECONDS, SendRefused, SendReverted, Sender,
  FeeCeilingError, notSent
} from '../sends.js';
import { ECError, networkEntry } from '../enums.js';
import { cidv1Raw } from '../ipfs.js';
import EthernityCloudRunner from '../runner.js';

const KEY = `0x${'11'.repeat(32)}`;
const WALLET = new ethers.Wallet(KEY).address;
const POX = '0x692De5b4AB4f782a97CCBf795903824710D4DB71';
const TOKEN = '0x02882F03097fE8cD31afbdFbB5D72a498B41112c';
const NODE = `0x${'22'.repeat(20)}`;
const CID = cidv1Raw(ethers.toUtf8Bytes('the challenge line of the request'));
const OTHER_CID = cidv1Raw(ethers.toUtf8Bytes('the challenge line of another request'));
const RESOURCES = [1, 1, 1, 1, 1, 1, 0];
const pox = new ethers.Interface(POX_ABI);
const tokenIface = new ethers.Interface(TOKEN_ABI);

// A chain with the token and the PoX, the wallet funded and the PoX
// approved, its blocks every five seconds; a Sender of the wallet on
// `network` through it, told into `told`.
const world = ({ entry = networkEntry('BLOXBERG', 'TESTNET'), chainId = 8995, baseFee = null, signer = null, address = POX, tokenAddress = TOKEN } = {}) => {
  const clock = new TestClock();
  const chain = new Chain(clock, chainId, baseFee);
  const token = chain.deploy(tokenAddress, tokenModel());
  token.state.balances[WALLET.toLowerCase()] = 10n ** 21n;
  token.state.allowances[`${WALLET.toLowerCase()}|${address.toLowerCase()}`] = 10n ** 21n;
  chain.deploy(address, poxModel({ address, token: tokenAddress }));
  chain.mine();
  const provider = chain.provider();
  const told = [];
  const w = { clock, chain, provider, told, entry, address, tokenAddress };
  w.signer = signer ? signer(w) : new ethers.Wallet(KEY, provider);
  w.sender = new Sender({ provider, signer: w.signer, entry, told: (t) => told.push(t), clock });
  w.contract = new ethers.Contract(address, POX_ABI, provider);
  chain.every = 5;
  return w;
};

const requests = (w) => w.chain.model(w.address).state.requests.length;

// The add of a request whose image string names `cid`, judged eight blocks
// below the head.
const add = (w, cid = CID, sender = w.sender) => {
  const before = requests(w);
  const reads = new ChainReads(w.provider, w.clock);
  const metadata1 = `v3:QmImage:etny-pynithy-testnet-pox20:QmCompose:${cid}:`;
  const data = pox.encodeFunctionData('addDORequestV2', [RESOURCES, 0, 1, 1, 10n ** 19n, 0, 10n ** 18n, 0, 0, metadata1, `v4:QmCode:${'0'.repeat(64)}`, `v4::${'0'.repeat(64)}`, '']);
  return {
    what: 'The request',
    build: () => ({ to: w.address, data }),
    effect: (block) => requestOf(reads, w.contract, WALLET, cid, before, block),
    depth: 8
  };
};

// The distinct transactions the chain was handed.
const ours = (w) => [...new Set(w.chain.sent)];

// Every receipt is read from the second replica, which is `blocks` behind.
const receiptsLate = (w, blocks = 10) => {
  w.chain.replicas[1].lag = blocks;
  w.chain.route = (method) => (method === 'eth_getTransactionReceipt' ? 1 : 0);
};

// Every receipt is read from a third replica, which holds no block past the
// genesis; the other reads go to the first two in turn.
const noReceipts = (w) => {
  const frozen = new Replica();
  frozen.frozen = 0;
  w.chain.replicas.push(frozen);
  let turn = 0;
  w.chain.route = (method) => (method === 'eth_getTransactionReceipt' ? 2 : (turn++) % 2);
};

test('a hand-over answered by a time-out and then by nonce too low while the add is mined: one request', async () => {
  const w = world();
  receiptsLate(w);
  w.chain.lostAnswers = 1;
  const landed = await w.sender.send(add(w));
  assert.ok(landed.receipt !== null || landed.effect === 0);
  assert.equal(ours(w).length, 1);
  assert.ok(w.chain.sent.length >= 2);
  assert.ok(w.chain.refusals.includes('nonce too low'));
  assert.equal(requests(w), 1);
});

test('a chain that makes no block for an hour tells CHAIN_STILL and NO_RECEIPT and sends once: one request', async () => {
  const w = world();
  w.chain.every = null;
  const start = w.clock.now();
  w.clock.waits.push((now) => {
    if (now - start >= 3600 && w.chain.every === null) {
      w.chain.every = 5;
      w.chain.lastAuto = now;
    }
  });
  const landed = await w.sender.send(add(w));
  assert.equal(landed.transactionHash, ours(w)[0]);
  assert.equal(ours(w).length, 1);
  assert.equal(requests(w), 1);
  const waiting = w.told.filter((t) => t.startsWith('The request: transaction'));
  const still = w.told.filter((t) => t.startsWith('The chain has made no block'));
  assert.equal(waiting[0], NO_RECEIPT('The request', ours(w)[0], 60));
  assert.equal(still[0], CHAIN_STILL(180, 1));
  assert.ok(waiting.length >= 55 && waiting.length <= 61, `${waiting.length}`);
  assert.ok(still.length >= 50 && still.length <= 58, `${still.length}`);
});

test('a wallet that replaced the transaction with a higher fee lands by its effect: one request', async () => {
  const w = world();
  receiptsLate(w, 10 ** 6);
  const replaced = [];
  w.chain.sendHooks.push((hash, handed) => {
    if (handed === 0 && replaced.length === 0) replaced.push(hash);
    return null;
  });
  const mine = w.chain.mine.bind(w.chain);
  w.chain.mine = (count = 1) => {
    for (const [hash, held] of [...w.chain.pool]) {
      if (replaced.includes(hash)) {
        w.chain.pool.delete(hash);
        const other = `0x${'ee'.repeat(32)}`;
        w.chain.pool.set(other, { ...held });
        w.chain.transactions.set(other, { ...w.chain.transactions.get(hash) });
      }
    }
    mine(count);
  };
  const landed = await w.sender.send(add(w));
  assert.equal(landed.receipt, null);
  assert.equal(landed.effect, 0);
  assert.equal(ours(w).length, 1);
  assert.equal(requests(w), 1);
});

test('a transaction of another program at the nonce: the add is lost and sent again once, one request', async () => {
  const w = world();
  receiptsLate(w, 10 ** 6);
  const other = new ethers.Wallet(KEY);
  let taken = false;
  w.chain.sendHooks.push((hash, handed, tx) => {
    if (taken) return null;
    taken = true;
    const nonce = w.chain.nonces.get(WALLET.toLowerCase()) || 0;
    const data = tokenIface.encodeFunctionData('approve', [NODE, 1]);
    const signed = ethers.Transaction.from({ to: TOKEN, data, nonce, gasLimit: 60000, gasPrice: 3000000, chainId: 8995 });
    signed.signature = other.signingKey.sign(signed.unsignedHash);
    w.chain.pool.set(signed.hash, { sender: WALLET.toLowerCase(), nonce, to: TOKEN, data, maxFee: null, gasPrice: 3000000n });
    w.chain.transactions.set(signed.hash, { nonce, maxFee: null, block: null });
    return tx.hash;
  });
  const landed = await w.sender.send(add(w));
  assert.equal(landed.effect, 0);
  assert.equal(ours(w).length, 2);
  assert.equal(requests(w), 1);
});

test('a lost answer judged by a replica that lags decides nothing: one request', async () => {
  const w = world();
  w.chain.replicas[1].lag = 30;
  noReceipts(w);
  const landed = await w.sender.send(add(w));
  assert.equal(landed.effect, 0);
  assert.equal(ours(w).length, 1);
  assert.equal(requests(w), 1);
});

test('a revert is told with its reason: no request', async () => {
  const w = world();
  w.chain.sendHooks.push(() => {
    w.chain.model(TOKEN).state.allowances = {};
    return null;
  });
  await assert.rejects(w.sender.send(add(w)), (e) => {
    assert.ok(e instanceof SendReverted);
    assert.equal(e.reason, 'execution reverted: token transfer failed');
    assert.equal(e.transactionHash, ours(w)[0]);
    return true;
  });
  assert.equal(requests(w), 0);
});

test('an add whose estimate and call revert is refused and nothing is sent: no request', async () => {
  const w = world();
  w.chain.model(TOKEN).state.allowances = {};
  w.chain.mine();
  await assert.rejects(w.sender.send(add(w)), (e) => {
    assert.ok(e instanceof SendRefused);
    assert.equal(e.reason, 'execution reverted: token transfer failed');
    assert.equal(e.message, 'The request: the transaction was not taken (execution reverted: token transfer failed). Nothing was sent.');
    return true;
  });
  assert.deepEqual(w.chain.sent, []);
  assert.equal(requests(w), 0);
});

test('close during the wait ends it with ECError.CLOSED naming the transaction: no request', async () => {
  const w = world();
  w.chain.every = null;
  let ended = false;
  w.clock.waits.push((now) => { if (now >= 1120) ended = true; });
  w.sender.ended = () => ended;
  await assert.rejects(w.sender.send(add(w)), (e) => {
    assert.equal(e.code, ECError.CLOSED);
    assert.equal(e.transactionHash, ours(w)[0]);
    assert.equal(e.message, `The run has ended: nothing more is sent. Transaction ${ours(w)[0]} was handed over and may be mined.`);
    return true;
  });
  assert.equal(ours(w).length, 1);
  assert.equal(requests(w), 0);
});

test('a replica that answers every log query empty while the add is mined loses nothing: one request', async () => {
  const w = world();
  w.chain.replicas[1].emptyLogs = true;
  noReceipts(w);
  const landed = await w.sender.send(add(w));
  assert.equal(landed.effect, 0);
  assert.equal(ours(w).length, 1);
  assert.equal(requests(w), 1);
});

test('an estimate a replica behind reverts is made again and the add sent once: one request', async () => {
  const w = world();
  w.chain.model(TOKEN).state.allowances = {};
  w.chain.mine();
  w.chain.model(TOKEN).state.allowances[`${WALLET.toLowerCase()}|${POX.toLowerCase()}`] = 10n ** 21n;
  w.chain.mine();
  w.chain.replicas[1].lag = 1;
  let estimates = 0;
  w.chain.route = (method) => {
    if (method !== 'eth_estimateGas') return 0;
    estimates += 1;
    return estimates === 1 ? 1 : 0;
  };
  const estimateAt = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    if (method === 'eth_estimateGas' && index === 1) {
      const top = w.chain.top(w.chain.replicas[1]);
      return w.chain.callAt(params[0], top) && '0x186a0';
    }
    return estimateAt(method, params, index);
  };
  const landed = await w.sender.send(add(w));
  assert.ok(landed.receipt !== null);
  assert.ok(estimates >= 2);
  assert.equal(ours(w).length, 1);
  assert.equal(requests(w), 1);
});

// Answers `w`'s requests through `answered(method, params, index)` first: an
// error it throws is the node's answer; undefined goes on to the chain's.
const answering = (w, answered) => {
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    answered(method, params, index);
    return answer(method, params, index);
  };
};
const ADD_SELECTOR = pox.getFunction('addDORequestV2').selector;

test('an estimate, and the replay of an estimate that reverted, a replica answers header not found once are no revert: made again, one hand-over, one request', async () => {
  for (const first of [rpcError(-32000, 'header not found'), revertError('token transfer failed')]) {
    const w = world();
    let estimates = 0;
    let replays = 0;
    answering(w, (method, params) => {
      if (method === 'eth_estimateGas') {
        estimates += 1;
        if (estimates === 1) throw first;
      }
      if (method === 'eth_call' && String(params[0].data).startsWith(ADD_SELECTOR)) {
        replays += 1;
        if (replays === 1) throw rpcError(-32000, 'header not found');
      }
    });
    const landed = await w.sender.send(add(w));
    assert.ok(landed.receipt !== null, first.message);
    assert.ok(estimates >= 2, first.message);
    assert.equal(ours(w).length, 1, first.message);
    assert.equal(new Set(w.chain.sent).size, 1, first.message);
    assert.equal(requests(w), 1, first.message);
  }
});

test('a pending count that fails is read again every POLL_SECONDS outside the lock of the nonces: the send lands at the nonce of the third read, and another runner\'s send is not held meanwhile', async () => {
  const w = world();
  const otherKey = `0x${'12'.repeat(32)}`;
  const other = new ethers.Wallet(otherKey).address.toLowerCase();
  const token = w.chain.model(TOKEN);
  token.state.balances[other] = 10n ** 21n;
  token.state.allowances[`${other}|${POX.toLowerCase()}`] = 10n ** 21n;
  w.chain.mine();
  const counts = [];
  let failures = 0;
  answering(w, (method, params) => {
    if (method !== 'eth_getTransactionCount' || params[1] !== 'pending') return;
    const account = String(params[0]).toLowerCase();
    counts.push(account);
    if (account === WALLET.toLowerCase() && failures < 2) {
      failures += 1;
      throw rpcError(-32005, 'the node is out of its request quota');
    }
  });
  const second = new Sender({ provider: w.provider, signer: new ethers.Wallet(otherKey, w.provider), entry: w.entry, clock: w.clock });
  const [landed, otherLanded] = await Promise.all([w.sender.send(add(w)), second.send(add(w, OTHER_CID, second))]);
  const mine = counts.map((account, i) => [account, i]).filter(([account]) => account === WALLET.toLowerCase()).map(([, i]) => i);
  assert.equal(mine.length, 3);
  assert.ok(counts.indexOf(other) < mine[2], 'the other runner\'s count is read before the third read of the first');
  assert.equal(w.chain.transactions.get(landed.transactionHash).nonce, 0);
  assert.equal(w.chain.transactions.get(otherLanded.transactionHash).nonce, 0);
  assert.ok(w.clock.slept.includes(POLL_SECONDS));
  assert.equal(requests(w), 2);
});

test('a read of the head\'s base fee that fails once on an entry of EIP-1559 is made again: one request', async () => {
  const address = `0x${'b1'.repeat(20)}`;
  const w = world({ entry: networkEntry('POLYGON', 'TESTNET'), chainId: 80002, baseFee: 30n * 10n ** 9n, address, tokenAddress: `0x${'c1'.repeat(20)}` });
  let estimated = false;
  let failed = false;
  answering(w, (method) => {
    if (method === 'eth_estimateGas') estimated = true;
    if (method === 'eth_getBlockByNumber' && estimated && !failed) {
      failed = true;
      throw rpcError(-32005, 'the node is out of its request quota');
    }
  });
  const landed = await w.sender.send(add(w));
  assert.ok(failed);
  assert.ok(landed.receipt !== null);
  assert.equal(ours(w).length, 1);
  assert.equal(requests(w), 1);
});

test('close() while the pending count or the head\'s base fee fails ends the send with ECError.CLOSED: nothing sent', async () => {
  for (const failing of ['eth_getTransactionCount', 'eth_getBlockByNumber']) {
    const address = `0x${'b1'.repeat(20)}`;
    const w = world({ entry: networkEntry('POLYGON', 'TESTNET'), chainId: 80002, baseFee: 30n * 10n ** 9n, address, tokenAddress: `0x${'c1'.repeat(20)}` });
    let estimated = false;
    answering(w, (method, params) => {
      if (method === 'eth_estimateGas') estimated = true;
      if (estimated && method === failing && (failing !== 'eth_getTransactionCount' || params[1] === 'pending')) throw rpcError(-32005, 'the node is out of its request quota');
    });
    const end = w.clock.now() + 60;
    w.sender.ended = () => w.clock.now() >= end;
    await assert.rejects(w.sender.send(add(w)), (e) => e.code === ECError.CLOSED && e.message === 'The run has ended: nothing more is sent.', failing);
    assert.deepEqual(w.chain.sent, [], failing);
    assert.equal(requests(w), 0, failing);
  }
});

test('two runners of one process on one wallet take two nonces: two requests', async () => {
  const w = world();
  w.chain.every = null;
  for (const replica of w.chain.replicas) replica.hidesPool = true;
  const second = new Sender({ provider: w.provider, signer: new ethers.Wallet(KEY, w.provider), entry: w.entry, clock: w.clock });
  const first = await w.sender.open(add(w));
  const other = await second.open(add(w, OTHER_CID, second));
  try {
    assert.deepEqual([first.nonce, other.nonce], [0, 1]);
  } finally {
    w.sender.close(first);
    second.close(other);
  }
  w.chain.mine();
  assert.equal(requests(w), 2);
});

test('another process\'s transaction holding the nonce in the pool moves the add to the next: one request', async () => {
  const w = world();
  for (const replica of w.chain.replicas) replica.hidesPool = true;
  const approval = await new ethers.Wallet(KEY).signTransaction({ to: TOKEN, data: tokenIface.encodeFunctionData('approve', [NODE, 1]), nonce: 0, gasLimit: 60000, gasPrice: 2000000, chainId: 8995 });
  await w.provider.send('eth_sendRawTransaction', [approval]);
  const landed = await w.sender.send(add(w));
  assert.ok(landed.receipt !== null);
  assert.deepEqual(w.chain.refusals, ['replacement transaction underpriced']);
  assert.equal(w.chain.transactions.get(landed.transactionHash).nonce, 1);
  assert.equal(requests(w), 1);
});

// The first hand-over of the add is answered `text`; where `holds`, the node
// holds the transaction in its pool all the same, as a node that took these
// bytes before.
const firstAnswered = (w, text, holds) => {
  let first = true;
  w.chain.sendHooks.push((hash, handed, tx) => {
    if (!first) return null;
    first = false;
    if (holds) {
      w.chain.pool.set(hash, { sender: tx.from.toLowerCase(), nonce: tx.nonce, to: tx.to, data: tx.data, maxFee: null, gasPrice: tx.gasPrice });
      w.chain.transactions.set(hash, { nonce: tx.nonce, maxFee: null, block: null, to: tx.to, data: tx.data });
    }
    throw rpcError(-32000, text);
  });
};

test('a first hand-over the node answers rlp: unknown transaction type 7 is its refusal, told, and nothing is waited for: no request', async () => {
  const w = world();
  firstAnswered(w, 'rlp: unknown transaction type 7', false);
  const start = w.clock.now();
  await assert.rejects(w.sender.send(add(w)), (e) => e instanceof SendRefused && e.reason === 'rlp: unknown transaction type 7');
  assert.deepEqual(w.told, [HANDOVER_REFUSED('The request', 'rlp: unknown transaction type 7')]);
  assert.equal(w.told[0], 'The request: the node refused the transaction (rlp: unknown transaction type 7); nothing was sent.');
  assert.equal(w.chain.sent.length, 1);
  assert.equal(w.clock.now(), start);
  assert.equal(requests(w), 0);
});

test('a first hand-over answered that the transaction is known or its nonce used, while the add is mined, lands: one request', async () => {
  for (const text of ['known transaction: 0x6c1f5ad3c42bcb0da7fdcfd8e3c3a4dd9c3d7c4c1b5e7f7b5f5d2a1e0c9b8a76', 'nonce too low: next nonce 5, tx nonce 3', 'OldNonce', 'already known']) {
    const w = world();
    firstAnswered(w, text, true);
    const landed = await w.sender.send(add(w));
    assert.ok(landed.receipt !== null || landed.effect === 0, text);
    assert.equal(ours(w).length, 1, text);
    assert.deepEqual(w.told.filter((told) => told.includes('refused')), [], text);
    assert.equal(requests(w), 1, text);
  }
});

test('a phrase of the node\'s answers inside a longer word names nothing: the first hand-over is refused, no request', async () => {
  for (const text of ['xalready known', 'nonce too lowest', 'replacement transaction underpriced2']) {
    const w = world();
    firstAnswered(w, text, false);
    await assert.rejects(w.sender.send(add(w)), (e) => e instanceof SendRefused && e.reason === text, text);
    assert.deepEqual(w.told, [HANDOVER_REFUSED('The request', text)], text);
    assert.equal(w.chain.sent.length, 1, text);
    assert.equal(requests(w), 0, text);
  }
});

test('a base fee above the open send\'s fee signs it again at the same nonce: one request', async () => {
  const address = `0x${'b1'.repeat(20)}`;
  const w = world({ entry: networkEntry('POLYGON', 'TESTNET'), chainId: 80002, baseFee: 30n * 10n ** 9n, address, tokenAddress: `0x${'c1'.repeat(20)}` });
  let raised = false;
  w.chain.sendHooks.push(() => {
    if (!raised) {
      raised = true;
      w.chain.baseFee = 100n * 10n ** 9n;
    }
    return null;
  });
  const landed = await w.sender.send(add(w));
  const signed = ours(w);
  assert.equal(signed.length, 2);
  assert.deepEqual(new Set(signed.map((h) => w.chain.transactions.get(h).nonce)), new Set([0]));
  assert.equal(landed.transactionHash, signed[1]);
  assert.ok(w.chain.transactions.get(signed[1]).maxFee >= (100n * 10n ** 9n * 11n) / 10n + 32n * 10n ** 9n);
  assert.equal(requests(w), 1);
});

test('a send of a fee cap whose newest base fee is above the cap, or that reads none, is refused naming the figures before anything is signed, and one at or below it is signed at most at the cap: one request', async () => {
  const address = `0x${'b1'.repeat(20)}`;
  const w = world({ entry: networkEntry('POLYGON', 'TESTNET'), chainId: 80002, baseFee: 50n * 10n ** 9n, address, tokenAddress: `0x${'c1'.repeat(20)}` });
  const cap = 45n * 10n ** 9n;
  const start = w.clock.now();
  // The base fee falls below the cap 60 s on: a send that waited for it
  // would be signed then.
  w.clock.waits.push((now) => {
    if (now - start >= 60) w.chain.baseFee = 40n * 10n ** 9n;
  });
  await assert.rejects(w.sender.send({ ...add(w), feeCap: cap }), (e) => e instanceof SendRefused && e.reason === CAP_BELOW_BASE_FEE(50n * 10n ** 9n, cap));
  assert.equal(CAP_BELOW_BASE_FEE(50n * 10n ** 9n, cap), "the network's base fee of 50000000000 wei is above the order's cap of 45000000000 wei");
  assert.ok(w.clock.now() - start < POLL_SECONDS, 'the refusal waits for no base fee to fall');
  const answer = w.chain.answer.bind(w.chain);
  let failing = 0;
  w.chain.answer = (method, params, index) => {
    // The estimate reads the head once; the read of the base fee after it fails.
    if (method === 'eth_getBlockByNumber' && failing > 0 && (failing -= 1) === 0) throw rpcError(-32000, 'header not found');
    return answer(method, params, index);
  };
  w.chain.baseFee = 40n * 10n ** 9n;
  w.chain.mine();
  failing = 2;
  await assert.rejects(w.sender.send({ ...add(w), feeCap: cap }), (e) => e instanceof SendRefused && e.reason === CAP_NO_BASE_FEE(cap));
  assert.equal(CAP_NO_BASE_FEE(cap), "no base fee of the newest block was read to hold to the order's cap of 45000000000 wei");
  assert.deepEqual(w.chain.sent, []);
  await w.sender.send({ ...add(w), feeCap: cap });
  const signed = ours(w);
  assert.equal(signed.length, 1);
  assert.equal(w.chain.transactions.get(signed[0]).maxFee, cap);
  assert.equal(requests(w), 1);
});

test('a gas price above a send\'s fee cap is refused and nothing is sent: no request', async () => {
  const w = world();
  await assert.rejects(w.sender.send({ ...add(w), feeCap: 1n }), (e) => e instanceof SendRefused && e.reason.includes("above the order's cap of 1 wei"));
  assert.deepEqual(w.chain.sent, []);
  assert.equal(requests(w), 0);
});

test('a send that is not sent again ends lost with one transaction: no request', async () => {
  const w = world();
  receiptsLate(w, 10 ** 6);
  const other = new ethers.Wallet(KEY);
  let taken = false;
  w.chain.sendHooks.push((hash, handed, tx) => {
    if (taken) return null;
    taken = true;
    const nonce = w.chain.nonces.get(WALLET.toLowerCase()) || 0;
    const data = tokenIface.encodeFunctionData('approve', [NODE, 1]);
    const signed = ethers.Transaction.from({ to: TOKEN, data, nonce, gasLimit: 60000, gasPrice: 3000000, chainId: 8995 });
    signed.signature = other.signingKey.sign(signed.unsignedHash);
    w.chain.pool.set(signed.hash, { sender: WALLET.toLowerCase(), nonce, to: TOKEN, data, maxFee: null, gasPrice: 3000000n });
    w.chain.transactions.set(signed.hash, { nonce, maxFee: null, block: null });
    return tx.hash;
  });
  await assert.rejects(w.sender.send({ ...add(w), again: false }), (e) => e instanceof SendRefused && e.reason === `transaction ${ours(w)[0]} was lost: another transaction took its nonce, and it is not sent again`);
  assert.equal(ours(w).length, 1);
  assert.equal(requests(w), 0);
});

test('a fee above the ceiling is refused before anything is sent: no request', async () => {
  const address = `0x${'b1'.repeat(20)}`;
  const w = world({ entry: networkEntry('POLYGON', 'TESTNET'), chainId: 80002, baseFee: 1000n * 10n ** 9n, address, tokenAddress: `0x${'c1'.repeat(20)}` });
  await assert.rejects(w.sender.send(add(w)), (e) => e instanceof FeeCeilingError && /above the fee ceiling of 500 gwei \(the network's default\)/.test(e.message) && /setMaxFeePerGas\(gwei\)/.test(e.message));
  assert.deepEqual(w.chain.sent, []);
});

test('setMaxFeePerGas raises the fee ceiling of a runner\'s sends, in whole gwei, and a ceiling of another form is refused: one request', async () => {
  const address = `0x${'b1'.repeat(20)}`;
  const w = world({ entry: networkEntry('POLYGON', 'TESTNET'), chainId: 80002, baseFee: 1000n * 10n ** 9n, address, tokenAddress: `0x${'c1'.repeat(20)}` });
  const runner = new EthernityCloudRunner(TOKEN, { privateKey: KEY, provider: w.provider });
  runner.clock = w.clock;
  runner.entry = w.entry;
  await assert.rejects(runner.sender().send(add(w)), (e) => e instanceof FeeCeilingError && /fee ceiling of 500 gwei \(the network's default\)/.test(e.message));
  assert.deepEqual(w.chain.sent, []);
  for (const bad of [0, 1.5, '2000', -1]) assert.throws(() => runner.setMaxFeePerGas(bad), TypeError, String(bad));
  runner.setMaxFeePerGas(2000);
  assert.deepEqual(runner.sender().feeCeiling(), [2000n * 10n ** 9n, 'set with setMaxFeePerGas']);
  await runner.sender().send(add(w));
  assert.equal(requests(w), 1);
});

test('a hand-over no node received, a refused connection, a name that does not resolve or an HTTP 429, is refused after its tries: no request', async () => {
  for (const untaken of [
    () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8545'), { code: 'ECONNREFUSED' }),
    () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }),
    () => Object.assign(new Error('server response 429 Too Many Requests'), { code: 'SERVER_ERROR', response: { statusCode: 429 } })
  ]) {
    const w = world();
    w.chain.sendHooks.push(() => { throw untaken(); });
    await assert.rejects(w.sender.send(add(w)), (e) => e instanceof SendRefused && e.reason.startsWith('no node received it'));
    assert.equal(w.chain.sent.length, 5);
    assert.equal(w.chain.pool.size, 0);
    assert.equal(requests(w), 0);
  }
});

// ---- the block a send is decided at ----

// A sender of `w`'s wallet that keeps the blocks its sends are decided at in
// `blocks`, the newest of them its least().
const deciding = (w, blocks = []) => new Sender({
  provider: w.provider, signer: w.signer, entry: w.entry, told: (t) => w.told.push(t), clock: w.clock,
  decided: (block) => blocks.push(block), least: () => (blocks.length ? Math.max(...blocks) : null)
});

test('a send gives the block it is decided at: its receipt\'s, landed or reverted; its effect\'s without one; the head its call reverts at', async () => {
  // Landed, by its receipt.
  let w = world();
  let blocks = [];
  let landed = await deciding(w, blocks).send(add(w));
  assert.deepEqual(blocks, [Number(BigInt(landed.receipt.blockNumber))]);
  // Mined reverted.
  w = world();
  blocks = [];
  w.chain.sendHooks.push(() => {
    w.chain.model(TOKEN).state.allowances = {};
    return null;
  });
  const reverted = await deciding(w, blocks).send(add(w)).catch((e) => e);
  assert.ok(reverted instanceof SendReverted, reverted.message);
  assert.deepEqual(blocks, [w.chain.transactions.get(reverted.transactionHash).block]);
  // Landed by its effect, read eight blocks below the head.
  w = world();
  blocks = [];
  receiptsLate(w, 10 ** 6);
  const read = [];
  const send = add(w);
  const { effect } = send;
  send.effect = (block) => {
    read.push(block);
    return effect(block);
  };
  landed = await deciding(w, blocks).send(send);
  assert.equal(landed.receipt, null);
  assert.deepEqual(blocks, [read[read.length - 1]]);
  // Refused at the estimate.
  w = world();
  blocks = [];
  w.chain.model(TOKEN).state.allowances = {};
  w.chain.mine();
  const { head } = w.chain;
  await assert.rejects(deciding(w, blocks).send(add(w)), (e) => e instanceof SendRefused);
  assert.deepEqual(blocks, [head]);
});

test('a send not sent gives the block it is decided at, and is told apart from every other end (notSent): above the fee ceiling the newest block read for it, and answered with the node\'s error to its gas estimate the head read before that, the text told its estimateAnswered', async () => {
  // Above the ceiling: a block is made between the estimate and the read of
  // the base fee.
  let w = world();
  w.entry = { ...w.entry, eip1559: true, maxFeePerGasGwei: 10, priorityFeeGwei: 0 };
  w.chain.baseFee = 20n * 10n ** 9n;
  let blocks = [];
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    const given = answer(method, params, index);
    if (method === 'eth_estimateGas') w.chain.mine();
    return given;
  };
  const before = w.chain.head;
  const above = await deciding(w, blocks).send(add(w)).catch((e) => e);
  assert.ok(above instanceof FeeCeilingError, above.message);
  assert.deepEqual([blocks, w.chain.head], [[before + 1], before + 1]);
  // The node's error answer to the estimate.
  w = world();
  blocks = [];
  const { head } = w.chain;
  const answers = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    if (method === 'eth_estimateGas') throw rpcError(-32005, 'the node is out of its request quota');
    return answers(method, params, index);
  };
  const send = add(w);
  const answered = await deciding(w, blocks).send(send).catch((e) => e);
  assert.deepEqual(blocks, [head]);
  assert.equal(answered.estimateAnswered, ESTIMATE_ANSWERED(send.what, 'the node is out of its request quota'));
  assert.deepEqual(w.told, [answered.estimateAnswered]);
  assert.deepEqual([above, answered, new SendRefused('a', 'b'), new SendReverted('a', 'b', '0x'), new Error('a')].map(notSent), [true, true, false, false, false]);
  assert.deepEqual(w.chain.sent, []);
});

test('after a send is decided, an estimate a replica behind it reverts is no refusal, the nonce is not below the wallet\'s count at its block, and a revert\'s reason is read at a replica that holds it', async () => {
  const w = world();
  const blocks = [];
  const sender = deciding(w, blocks);
  const approve = (amount) => ({
    what: 'The approval',
    build: () => ({ to: TOKEN, data: tokenIface.encodeFunctionData('approve', [POX, amount]) }),
    effect: async () => true,
    again: false
  });
  // The reads after each send are a replica's a block behind it: the estimate
  // of the add on the state of no allowance, and the count of the wallet's
  // transactions before the approval.
  await sender.send(approve(0n));
  for (const behind of [1, 2, 4, 7]) {
    w.chain.behindSends(WALLET, behind);
    await sender.send(approve(10n ** 21n));
    const landed = await sender.send({ ...add(w), again: false });
    assert.ok(landed.receipt !== null, String(behind));
    await sender.send(approve(0n));
  }
  assert.deepEqual(w.told, []);
  assert.deepEqual(w.chain.refusals, [], 'no transaction is handed over at a nonce used');
  assert.equal(requests(w), 4);
  assert.deepEqual([...w.chain.sentNames()], ['approve', ...Array(4).fill(['approve', 'addDORequestV2', 'approve']).flat()]);
  // The reason of a revert, its replay asked of a replica behind first.
  await sender.send(approve(10n ** 21n));
  w.chain.sendHooks.push(() => {
    w.chain.model(TOKEN).state.allowances = {};
    return null;
  });
  w.chain.behindSends(WALLET, 2);
  await assert.rejects(sender.send(add(w)), (e) => e instanceof SendReverted && e.reason === 'execution reverted: token transfer failed');
});

// ---- the reads ----

test('a read at a block a replica does not hold is made again at that block', async () => {
  const w = world();
  w.chain.every = null;
  w.chain.mine(3);
  w.chain.replicas[1].lag = 2;
  const turns = [1, 1, 0];
  w.chain.route = () => turns.shift() ?? 0;
  w.chain.served.length = 0;
  w.clock.slept.length = 0;
  const reads = new ChainReads(w.provider, w.clock);
  assert.equal(Number(await reads.call(w.chain.head, w.contract, '_getDORequestsCount')), 0);
  assert.deepEqual(w.chain.served, [['eth_call', 1], ['eth_call', 1], ['eth_call', 0]]);
  assert.deepEqual(w.clock.slept, [2, 2]);
});

test('a read no replica holds throws NotHeld after its tries', async () => {
  const w = world();
  w.chain.every = null;
  w.chain.replicas[0].lag = 5;
  w.chain.replicas[1].lag = 5;
  w.chain.mine(6);
  w.clock.slept.length = 0;
  const reads = new ChainReads(w.provider, w.clock);
  await assert.rejects(reads.call(w.chain.head, w.contract, '_getDORequestsCount'), (e) => e instanceof NotHeld);
  assert.deepEqual(w.clock.slept, [2, 2, 2, 2]);
});

test('a head is not below the least block the reads are given: the newest block where it is at or past it, else that block, asked for again while the replica that answers does not hold it, then NotHeld', async () => {
  const w = world();
  w.chain.every = null;
  w.chain.mine(6);
  w.chain.replicas[1].lag = 2;
  const { head } = w.chain;
  let least = null;
  const reads = new ChainReads(w.provider, w.clock, () => false, () => least);
  // [the least block, the replicas that answer in their order (0 the head's,
  // 1 the one two blocks behind), the head answered, the pauses].
  for (const [given, turns, answered, slept] of [
    [null, [1], head - 2, []],
    [head - 2, [1], head - 2, []],
    [head - 1, [0], head, []],
    [head, [1, 0], head, []],
    [head, [1, 1, 1, 0], head, [2, 2]],
    [head, Array(6).fill(1), null, [2, 2, 2, 2]]
  ]) {
    least = given;
    const order = [...turns];
    w.chain.route = () => order.shift() ?? 0;
    w.clock.slept.length = 0;
    const name = `${given} ${turns}`;
    if (answered === null) await assert.rejects(reads.head(), (e) => e instanceof NotHeld, name);
    else assert.equal((await reads.head()).number, answered, name);
    assert.deepEqual(w.clock.slept, slept, name);
    assert.equal(order.length, 0, name);
  }
});

// A request of the wallet another program adds at the start of the next
// block, with `strings`, each a text or its bytes, logged in DORequestData.
const addedElsewhere = (w, strings) => w.chain.actions.push((ctx) => {
  const all = w.chain.model(w.address).state.requests;
  all.push({
    owner: WALLET.toLowerCase(), hours: 1, status: 0, escrow: 0n, taken: 0n, createdAt: ctx.timestamp, createdBlock: ctx.block, session: false,
    pinned: null, order: null, strings, arguments: []
  });
  ctx.emit(w.address, 'DORequestData', [all.length - 1, ...strings]);
});

const IMAGE = 'v3:QmImage:etny-pynithy-testnet-pox20:QmCompose:';
const STRINGS = [`${IMAGE}${CID}:`, `v4:QmCode:${'0'.repeat(64)}`, `v4::${'0'.repeat(64)}`, NODE];

test('each of a request\'s four strings is made a text on its own: one that is no UTF-8 is given with U+FFFD in it and the other three as they stand, and a byte order mark at the beginning of a string is kept', async () => {
  const w = world();
  w.chain.every = null;
  for (let i = 0; i < 4; i += 1) addedElsewhere(w, STRINGS.map((text, j) => (i === j ? noText(text.slice(0, 5), text.slice(5)) : text)));
  addedElsewhere(w, [`\uFEFF${STRINGS[0]}`, '\uFEFF', noText('\uFEFFv4:'), '']);
  w.chain.mine();
  const reads = new ChainReads(w.provider, w.clock);
  for (let i = 0; i < 4; i += 1) {
    const expected = STRINGS.map((text, j) => (i === j ? `${text.slice(0, 5)}\uFFFD${text.slice(5)}` : text));
    assert.deepEqual(await requestStrings(reads, w.contract, i, w.chain.head), expected, `string ${i + 1}`);
  }
  assert.deepEqual(await requestStrings(reads, w.contract, 4, w.chain.head), [`\uFEFF${STRINGS[0]}`, '\uFEFF', '\uFEFFv4:\uFFFD', '']);
  assert.deepEqual(w.clock.slept, [], 'each is read once');
});

test('a request\'s strings are those of its one log in the block its stamp names: the logs there of another request and of another contract are not read, and none or two of it throw NotHeld', async () => {
  const w = world();
  w.chain.every = null;
  const other = `0x${'77'.repeat(20)}`;
  w.chain.deploy(other, poxModel({ address: other, token: TOKEN }));
  w.chain.actions.push((ctx) => ctx.emit(other, 'DORequestData', [0, 'another contract', '', '', '']));
  addedElsewhere(w, STRINGS);
  addedElsewhere(w, ['another request', '', '', '']);
  w.chain.mine();
  const reads = new ChainReads(w.provider, w.clock);
  assert.deepEqual(await requestStrings(reads, w.contract, 0, w.chain.head), STRINGS);
  const [request] = w.chain.model(POX).state.requests;
  for (const logs of [0, 2]) {
    w.chain.actions.push((ctx) => {
      request.createdBlock = ctx.block;
      for (let i = 0; i < logs; i += 1) ctx.emit(POX, 'DORequestData', [0, ...STRINGS]);
    });
    w.chain.mine();
    const { head } = w.chain;
    await assert.rejects(requestStrings(reads, w.contract, 0, head), (e) => e instanceof NotHeld && e.message === `${logs} DORequestData logs of request 0 in block ${head}`);
  }
});

test('the effect of an add goes past a request of the same wallet whose image string is no UTF-8 text: the add lands as the request after it', async () => {
  const w = world();
  receiptsLate(w, 10 ** 6);
  // An add its effect has not landed by then lands by its receipt.
  const from = w.clock.now();
  w.clock.waits.push((now) => { if (now - from >= 600) w.chain.replicas[1].lag = 0; });
  const image = noText(IMAGE, `${CID.slice(1)}:`);
  addedElsewhere(w, [image, ...STRINGS.slice(1)]);
  const landed = await w.sender.send(add(w));
  assert.deepEqual([landed.receipt, landed.effect], [null, 1]);
  assert.equal(requests(w), 2);
  assert.equal(await requestOf(new ChainReads(w.provider, w.clock), w.contract, WALLET, OTHER_CID, 0, w.chain.head), false);
});

test('the highest count read stands', () => {
  const highest = new Highest();
  assert.deepEqual([3, 5, 4, 5, 6].map((v) => highest.keep(v)), [3, 5, 5, 5, 6]);
});

// ---- a wallet that signs and hands over itself ----

// A browser wallet over the stand-in chain: it signs with its own key at the
// pending count and hands the bytes over; `behaviour` decides what it
// answers: 'hash' (sendUncheckedTransaction's hash), 'refuse'
// (ACTION_REJECTED), 'error-hash' (an error carrying
// info.sendTransactionHash), 'nothing' (neither a hash nor a refusal, the
// transaction handed over or not as `hands`), 'replace' (the hash, then the
// customer replaces the transaction with another at its nonce).
const browserWallet = (behaviour, { hands = true } = {}) => (w) => ({
  asked: 0,
  async getAddress() { return WALLET; },
  async sendUncheckedTransaction(tx) {
    this.asked += 1;
    if (behaviour === 'refuse') throw Object.assign(new Error('user rejected action'), { code: 'ACTION_REJECTED' });
    const nonce = Number(BigInt(await w.provider.send('eth_getTransactionCount', [WALLET, 'pending'])));
    const key = new ethers.Wallet(KEY);
    const raw = await key.signTransaction({ to: tx.to, data: tx.data, nonce, gasLimit: tx.gasLimit, gasPrice: 2000000, chainId: w.chain.chainId });
    const hash = ethers.keccak256(raw);
    if (behaviour !== 'nothing' || hands) await w.provider.send('eth_sendRawTransaction', [raw]);
    if (behaviour === 'replace') {
      const held = w.chain.pool.get(hash);
      w.chain.pool.delete(hash);
      const other = `0x${'dd'.repeat(32)}`;
      w.chain.pool.set(other, { ...held, to: TOKEN, data: tokenIface.encodeFunctionData('approve', [NODE, 1]) });
      w.chain.transactions.set(other, { nonce, maxFee: null, block: null });
    }
    if (behaviour === 'error-hash') throw Object.assign(new Error('transaction not found'), { info: { sendTransactionHash: hash } });
    if (behaviour === 'nothing') throw new Error('the wallet closed its window');
    return hash;
  }
});

test('a browser wallet\'s refusal is no send: no request', async () => {
  const w = world({ signer: browserWallet('refuse') });
  await assert.rejects(w.sender.send(add(w)), (e) => e instanceof SendRefused && e.reason === 'the wallet refused it');
  assert.deepEqual(w.chain.sent, []);
  assert.equal(requests(w), 0);
});

test('a refusal of the wallet\'s user is told apart from every other: byWallet true and the wallet\'s error its cause, and false with no cause where the call reverts', async () => {
  const refused = world({ signer: browserWallet('refuse') });
  await assert.rejects(refused.sender.send(add(refused)), (e) => e.byWallet === true && e.cause.code === 'ACTION_REJECTED' && e.cause.message === 'user rejected action');
  const reverts = world({ signer: browserWallet('hash') });
  reverts.chain.model(POX).sends.addDORequestV2 = () => { throw new Revert('token transfer failed'); };
  await assert.rejects(reverts.sender.send(add(reverts)), (e) => e instanceof SendRefused && e.byWallet === false && e.cause === undefined);
});

test('a browser wallet\'s hash through sendUncheckedTransaction is followed to its receipt: one request', async () => {
  const w = world({ signer: browserWallet('hash') });
  const landed = await w.sender.send(add(w));
  assert.equal(landed.transactionHash, ours(w)[0]);
  assert.ok(landed.receipt !== null);
  assert.equal(w.signer.asked, 1);
  assert.equal(requests(w), 1);
});

test('an error of the wallet that carries info.sendTransactionHash is a hash: one request', async () => {
  const w = world({ signer: browserWallet('error-hash') });
  const landed = await w.sender.send(add(w));
  assert.equal(landed.transactionHash, ours(w)[0]);
  assert.equal(w.signer.asked, 1);
  assert.equal(requests(w), 1);
});

test('a wallet that gives neither a hash nor a refusal is followed by the effect alone: one request where the add is mined', async () => {
  const w = world({ signer: browserWallet('nothing') });
  const landed = await w.sender.send(add(w));
  assert.equal(landed.transactionHash, null);
  assert.equal(landed.effect, 0);
  assert.equal(w.signer.asked, 1);
  assert.equal(requests(w), 1);
});

test('a wallet that gives neither a hash nor a refusal and whose add is not mined ends the run after 120 s and the depth: no request', async () => {
  const w = world({ signer: browserWallet('nothing', { hands: false }) });
  const start = w.clock.now();
  await assert.rejects(w.sender.send(add(w)), (e) => {
    assert.equal(e.message, 'The request: the wallet gave neither a transaction hash nor a refusal, and nothing of it stands on chain after 120 s: look at the wallet\'s list of transactions and at listRequests() before another run.');
    return true;
  });
  assert.ok(w.clock.now() - start >= 120);
  assert.equal(w.signer.asked, 1);
  assert.equal(requests(w), 0);
});

test('a wallet whose provider never shows the transaction is followed by the receipt and the effect: one request', async () => {
  const w = world({ signer: browserWallet('hash') });
  w.chain.hiddenTransactions = true;
  noReceipts(w);
  const landed = await w.sender.send(add(w));
  assert.equal(landed.effect, 0);
  assert.equal(w.signer.asked, 1);
  assert.equal(requests(w), 1);
});

test('a lost send of a browser wallet is not sent again: the run ends, no request', async () => {
  const w = world({ signer: browserWallet('replace') });
  receiptsLate(w, 10 ** 6);
  await assert.rejects(w.sender.send(add(w)), /was replaced or cancelled in the wallet and is not sent again: look at the wallet's list of transactions and at listRequests\(\) before another run\./);
  assert.equal(w.signer.asked, 1);
  assert.equal(requests(w), 0);
});

test('close() of a runner ends its sends with ECError.CLOSED, and sends nothing after', async () => {
  const w = world();
  const runner = new EthernityCloudRunner(TOKEN, { privateKey: KEY, provider: w.provider });
  runner.clock = w.clock;
  const sender = runner.sender();
  runner.close();
  await assert.rejects(sender.send(add(w, CID, sender)), (e) => e.code === ECError.CLOSED && e.message === 'The run has ended: nothing more is sent.');
  assert.deepEqual(w.chain.sent, []);
});
