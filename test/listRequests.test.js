// listRequests: this wallet's requests of the last hours of chain time, read
// at one block, the head read first, and nothing sent. The ids come from the
// wallet's _addDORequestEV logs up to the network's reading depth below that
// block and, above it, from the requests counted there whose owner is the
// wallet; each entry gives the request's status and escrow, its order's id,
// status and outcome, whether it is a session's and whether the key store
// holds its keys. How it and every other read that does not wait end where no
// node holds the block of the runner's last send. Over the world of a task's
// request (flowWorld.js): requests added by runs of the wallet whose wait for
// a node ends at once, and requests the test adds for another wallet or for a
// session.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ethers } from 'ethers';
import EthernityCloudRunner, { LIST_REQUESTS_EXTRA_HOURS } from '../runner.js';
import { ECAddress } from '../enums.js';
import { ORDER_CANCELED, ORDER_OPEN, ORDER_PROCESSING, REQUEST_AVAILABLE, REQUEST_BOOKED, REQUEST_CANCELED } from '../requestTerms.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { AT_BLOCK_ATTEMPTS, AT_BLOCK_RETRY_SECONDS, NotHeld } from '../chainReads.js';
import { READ_ATTEMPTS, READ_RETRY_MS } from '../utils.js';
import { pointerCid } from '../ipfs.js';
import { noText } from './helpers/chainStandIn.js';
import { placeOrder } from './helpers/poxModels.js';
import { PARAMS, POX, SECURELOCK, WALLET } from './helpers/runnerWorld.js';
import { NODE, flowWorld, runOf } from './helpers/flowWorld.js';
import { specOrSkip } from './helpers/litvmSpec.js';

const OTHER = ethers.getAddress(`0x${'44'.repeat(20)}`);
const rawCid = (text) => pointerCid(2, createHash('sha256').update(text).digest());
// A checksum's place in the strings of a request the test adds, whose value
// nothing reads.
const FILLER = '1'.repeat(64);

beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));
after(() => configureResultKeyStore());

// The world, its runner's wait for a node ending at once: each run leaves
// its request open.
const listingWorld = async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return null;
  const w = await flowWorld(t, ks, { place: false });
  w.runner.waitForOrder = async () => {
    throw new Error('the wait ends here');
  };
  return w;
};

// A request of `owner` the test adds in the next block, mined, with
// `strings`, each a text or its bytes, and no escrow.
const addRequest = (w, owner = WALLET, strings = null) => {
  const given = strings || [`v3:QmImage:tz:QmCompose:${rawCid('other')}:`, `v4::${FILLER}`, `v4::${FILLER}`, ''];
  w.chain.actions.push((ctx) => {
    const { requests } = w.pox.state;
    const id = requests.length;
    requests.push({
      owner: owner.toLowerCase(), hours: 1, status: 0, escrow: 0n, taken: 0n, createdAt: ctx.timestamp, createdBlock: ctx.block,
      session: Buffer.from(given[2]).toString('latin1').startsWith('v4s:'), pinned: null, order: null, strings: given, arguments: []
    });
    ctx.emit(POX, '_addDORequestEV', [owner, id]);
    ctx.emit(POX, 'DORequestData', [id, ...given]);
  });
  w.chain.mine();
};

// A run of the wallet, which ends before a node takes its request.
const run = async (w) => {
  const error = await runOf(w);
  assert.ok(error && error.message.startsWith('the wait ends here'), error && error.message);
};

// Chain time moves on by `seconds` in one block, after which blocks are made
// every 5 s again.
const later = (w, seconds) => {
  w.clock.at += seconds;
  w.chain.lastAuto = w.clock.at;
  w.chain.mine();
};

// listRequests' answer, held to sending nothing and reading the chain.
const listed = async (w, options) => {
  const sent = [...w.chain.sent];
  const served = w.chain.served.length;
  const entries = await w.runner.listRequests(options);
  assert.deepEqual(w.chain.sent, sent, 'listRequests sends nothing');
  assert.ok(w.chain.served.length > served);
  return entries;
};

test('each request of the wallet is listed with its state', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  for (let i = 0; i < 3; i += 1) await run(w);
  w.chain.actions.push((ctx) => placeOrder(w.pox, 1, NODE, ctx.timestamp));
  w.chain.mine();
  assert.equal(await w.runner.cancelRequest(2), true);
  later(w, 60);
  const escrow = w.pox.state.requests[0].escrow;
  assert.deepEqual(await listed(w, { hours: 1 }), [
    { doRequestId: 0, status: REQUEST_AVAILABLE, escrowWei: escrow, orderId: null, orderStatus: null, outcome: null, session: false, keysHeld: true },
    { doRequestId: 1, status: REQUEST_BOOKED, escrowWei: escrow, orderId: 0, orderStatus: ORDER_OPEN, outcome: 0, session: false, keysHeld: true },
    { doRequestId: 2, status: REQUEST_CANCELED, escrowWei: 0n, orderId: null, orderStatus: null, outcome: null, session: false, keysHeld: true }
  ]);
});

test('a request a rejection freed keeps the rejected order', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  await run(w);
  w.chain.actions.push((ctx) => placeOrder(w.pox, 0, NODE, ctx.timestamp));
  w.chain.mine();
  // The node rejects its order once its start time-out has passed, and the
  // rejection credits it nothing.
  w.chain.sendAs(NODE, POX, 'rejectOrder', [0]);
  later(w, 900);
  later(w, 60);
  const [entry] = await listed(w, { hours: 1 });
  assert.deepEqual([entry.status, entry.orderId, entry.orderStatus, entry.outcome], [REQUEST_AVAILABLE, 0, ORDER_CANCELED, 4]);
});

test('a request its order\'s node ended by its rejection is listed as one its data owner cancelled after its own rejection', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  for (let i = 0; i < 2; i += 1) await run(w);
  for (const id of [0, 1]) w.chain.actions.push((ctx) => placeOrder(w.pox, id, NODE, ctx.timestamp));
  w.chain.mine();
  w.pox.state.nodeCredit = 3n * 10n ** 14n;
  w.chain.sendAs(NODE, POX, 'rejectOrder', [0]);
  w.chain.sendAs(WALLET, POX, 'rejectOrder', [1]);
  w.chain.sendAs(WALLET, POX, '_cancelDORequest', [1]);
  later(w, 900);
  later(w, 60);
  assert.ok(w.pox.state.ledger[NODE.toLowerCase()] > 0n);
  const alike = { status: REQUEST_CANCELED, escrowWei: 0n, orderStatus: ORDER_CANCELED, outcome: 4, session: false, keysHeld: true };
  assert.deepEqual(await listed(w, { hours: 1 }), [{ doRequestId: 0, orderId: 0, ...alike }, { doRequestId: 1, orderId: 1, ...alike }]);
});

test("another wallet's requests and the requests before the hours are not listed", async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  await run(w);
  later(w, 2 * 3600);
  addRequest(w, OTHER);
  await run(w);
  later(w, 60);
  assert.deepEqual((await listed(w, { hours: 1 })).map((e) => e.doRequestId), [2]);
  assert.deepEqual((await listed(w, { hours: 3 })).map((e) => e.doRequestId), [0, 2]);
});

test('the default hours are the longest order and a day', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  const hours = PARAMS[11] + LIST_REQUESTS_EXTRA_HOURS;
  assert.equal(hours, 168 + 24);
  await run(w);
  later(w, (hours - 1) * 3600);
  assert.deepEqual((await listed(w)).map((e) => e.doRequestId), [0]);
  later(w, 2 * 3600);
  assert.deepEqual(await listed(w), []);
});

test("a session's request is told, and one whose keys the store does not hold is told so", async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  addRequest(w, WALLET, [`v3:QmImage:tz:QmCompose:${rawCid('session')}:`, `v4::${FILLER}`, `v4s::${FILLER}`, '']);
  later(w, 60);
  const [entry] = await listed(w, { hours: 1 });
  assert.deepEqual([entry.session, entry.keysHeld], [true, false]);
});

test('a request one of whose strings is no UTF-8 text is listed among the others, whose entries stand', async (t) => {
  // [the string's place, its bytes, whether the request is a session's].
  for (const [i, string, session] of [
    [0, noText('v3:QmImage:tz:QmCompose:', ':'), false], [1, noText('v4::', FILLER.slice(1)), false], [2, noText('v4s::', FILLER.slice(1)), true]
  ]) {
    const w = await listingWorld(t);
    if (!w) return;
    await run(w);
    const strings = [`v3:QmImage:tz:QmCompose:${rawCid('other')}:`, `v4::${FILLER}`, `v4::${FILLER}`, ''];
    strings[i] = string;
    addRequest(w, WALLET, strings);
    await run(w);
    later(w, 60);
    const open = { status: REQUEST_AVAILABLE, orderId: null, orderStatus: null, outcome: null };
    const { escrow } = w.pox.state.requests[0];
    assert.deepEqual(await listed(w, { hours: 1 }), [
      { doRequestId: 0, escrowWei: escrow, ...open, session: false, keysHeld: true },
      { doRequestId: 1, escrowWei: 0n, ...open, session, keysHeld: false },
      { doRequestId: 2, escrowWei: escrow, ...open, session: false, keysHeld: true }
    ], `string ${i + 1}`);
  }
});

test('listSessions names every session whose order is PROCESSING, one whose payload string is no UTF-8 text among them', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  for (const payload of [`v4::${FILLER}`, noText('v4::', FILLER.slice(1)), `v4::${FILLER}`]) {
    addRequest(w, WALLET, [`v3:QmImage:tz:QmCompose:${rawCid('session')}:`, payload, `v4s::${FILLER}`, '']);
  }
  w.chain.actions.push((ctx) => {
    for (const id of [0, 1, 2]) Object.assign(w.pox.state.orders[placeOrder(w.pox, id, NODE, ctx.timestamp)], { status: ORDER_PROCESSING, approvedAt: ctx.timestamp });
  });
  w.chain.mine();
  later(w, 60);
  assert.deepEqual((await w.runner.listSessions({ hours: 1 })).map((e) => [e.doRequestId, e.orderId, e.session, e.keysHeld]), [0, 1, 2].map((id) => [id, id, true, false]));
});

test('the requests above the reading depth are found by calls where the scan answers none', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  await run(w);
  later(w, 60);
  w.chain.mine(10);
  // Both replicas answer every log query over more than one block empty, as
  // a replica behind does: a request added in the last blocks, above the
  // reading depth, is listed all the same.
  for (const replica of w.chain.replicas) replica.emptyRanges = true;
  addRequest(w);
  assert.deepEqual((await listed(w, { hours: 1 })).map((e) => e.doRequestId), [1]);
});

test('a block without the log its state names is read again', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  await run(w);
  later(w, 60);
  w.chain.mine(10);
  // The log queries go to the two replicas in turn: the scan to the second,
  // the read of the request's strings to the first, which answers it empty
  // until the wait before it is read again.
  let turn = 0;
  w.chain.route = (method) => (method === 'eth_getLogs' ? (turn++ % 2 === 0 ? 1 : 0) : 1);
  const [empty] = w.chain.replicas;
  empty.emptyLogs = true;
  w.clock.waits.push(() => { empty.emptyLogs = false; });
  assert.deepEqual((await listed(w, { hours: 1 })).map((e) => e.doRequestId), [0]);
});

test('a replica behind by less than the reading depth lists every request', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  for (let i = 0; i < 2; i += 1) await run(w);
  later(w, 60);
  w.chain.mine(10);
  w.chain.replicas[1].lag = 3;
  let turn = 0;
  w.chain.route = () => turn++ % 2;
  assert.deepEqual((await listed(w, { hours: 1 })).map((e) => e.doRequestId), [0, 1]);
});

test('a call that does not wait ends where no node holds the block of the runner\'s last send in the five tries of a read, 2 s apart: listRequests() and listSessions() with NotHeld, and so, making them three times, esrVersion(), esrNonce() and esrRead(), and quoteTask() with that error its cause; the same call made again answers once a node holds the block', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  await run(w);
  later(w, 60);
  assert.equal(await w.runner.cancelRequest(0), true);
  const tries = (AT_BLOCK_ATTEMPTS - 1) * AT_BLOCK_RETRY_SECONDS;
  assert.equal(tries, 8);
  const threeTimes = READ_ATTEMPTS * tries + ((READ_ATTEMPTS - 1) * READ_RETRY_MS) / 1000;
  assert.equal(READ_ATTEMPTS, 3);
  const state = { key: 'counter', enclaveAddress: NODE };
  // esrRead()'s task, which follows its read of the registry.
  w.runner.run = async () => { throw new Error('the task runs'); };
  const esrRead = () => w.runner.esrRead({ key: 'counter', enclaveWallet: NODE, secureLockEnclave: SECURELOCK });
  const calls = [
    ['listRequests', () => w.runner.listRequests({ hours: 1 }), tries, (e) => e],
    ['listSessions', () => w.runner.listSessions({ hours: 1 }), tries, (e) => e],
    ['esrVersion', () => w.runner.esrVersion(state), threeTimes, (e) => e],
    ['esrNonce', () => w.runner.esrNonce(state), threeTimes, (e) => e],
    ['esrRead', esrRead, threeTimes, (e) => e],
    ['quoteTask', () => w.runner.quoteTask(null, SECURELOCK, {}), threeTimes, (e) => e.cause]
  ];
  // Every node stands at the block before the cancel's.
  for (const replica of w.chain.replicas) replica.frozen = w.runner.decidedBlock - 1;
  for (const [name, call, seconds, notHeldOf] of calls) {
    const from = w.clock.now();
    const error = await call().catch((e) => e);
    assert.ok(error instanceof Error && notHeldOf(error) instanceof NotHeld, `${name}: ${error && error.message}`);
    assert.equal(w.clock.now() - from, seconds, name);
    if (name === 'quoteTask') assert.ok(error.message.startsWith(`The PoX ${POX} did not answer the reads of its version, its token and its suites (`), error.message);
  }
  for (const replica of w.chain.replicas) replica.frozen = null;
  assert.deepEqual((await w.runner.listRequests({ hours: 1 })).map((entry) => [entry.doRequestId, entry.status]), [[0, REQUEST_CANCELED]]);
  assert.deepEqual(await w.runner.listSessions({ hours: 1 }), []);
  assert.deepEqual(await w.runner.esrVersion(state), { wallet: NODE, version: 0, cid: null, committedBlock: 0 });
  assert.deepEqual(await w.runner.esrNonce(state), { wallet: NODE, nonce: 0 });
  await assert.rejects(esrRead(), /^Error: the task runs$/);
  assert.ok((await w.runner.quoteTask(null, SECURELOCK, {})).escrowWei > 0n);
  // The README names each of them among the calls that do not wait.
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const [, named] = /block yet, the read is made again\. (.*?) do not wait: /.exec(readme);
  assert.deepEqual([...named.matchAll(/`(\w+)\(\)`/g)].map(([, name]) => name).sort(), calls.map(([name]) => name).sort());
});

test('hours that are no whole number of 1 or more are refused before any read', async (t) => {
  const w = await listingWorld(t);
  if (!w) return;
  for (const hours of [0, -1, 1.5, true, '1']) {
    const served = w.chain.served.length;
    await assert.rejects(w.runner.listRequests({ hours }), { name: 'TypeError', message: /^hours is a whole number of 1 or more, not / });
    assert.equal(w.chain.served.length, served, String(hours));
  }
});

test('a runner on a network that holds no PoX is refused, and says how its contracts are given', async () => {
  const runner = new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { provider: { getNetwork: async () => ({ chainId: 80002n }) } });
  await assert.rejects(runner.listRequests(), /This release holds no PoX 2\.0 contract of .*?\. new EthernityCloudRunner\(networkAddress, \{ contracts: \{ pox, token \} \}\)/);
  await assert.rejects(runner.cancelRequest(0), /This release holds no PoX 2.0 contract of/);
});
