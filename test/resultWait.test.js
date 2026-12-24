// The wait for an order's result and its text, over the stand-in chain with
// the release's contracts (runnerWorld.js) whose node starts the order and
// posts its result (poxModels.startOrder, resultOrder), and a Kubo API of the
// caller's own with the gateways (kubo.js) for result.txt. The wait reads the
// order's status, its start and its result's block at one block; the stored
// result is the one OrderResult log of that block, held to
// orderResultDigest; result.txt is asked of the caller's API, the network's
// gateway and the public one in turn, its bytes held to the CID the stored
// result names, until two hours of chain time after the result.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { NAMED, POX, WALLET, runnerWorld } from './helpers/runnerWorld.js';
import { resultOrder, startOrder } from './helpers/poxModels.js';
import { API, CAT, Kubo } from './helpers/kubo.js';
import { resultString, signedStored, storedOf, taskKey } from './helpers/resultStandIn.js';
import { runOf, worldOrSkip } from './helpers/flowWorld.js';
import { ECLog, ECStatus } from '../enums.js';
import { ETHERNITY_GATEWAY, PUBLIC_GATEWAY, Storage, cidv1Raw, unixfsCid } from '../ipfs.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { configureHeldCache } from '../heldCache.js';
import { randomBytes, utf8Bytes } from '../suite2Crypto.js';
import { NO_RESULT_KEY, NO_RESULT_KEY_TEXT, NO_RESULT_TEXT, NOT_SERVED, RESULT_READ_SECONDS, STARTED } from '../runner.js';

const NODE = ethers.getAddress(`0x${'22'.repeat(20)}`);
const CHAIN = 8995;
const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');
// The keys of a request: its client challenge and its result key's seed.
const newKeys = () => ({ clientChallenge: ethers.hexlify(randomBytes(32)).slice(2), seed: randomBytes(32) });

let directory = '';
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'etny-result-'));
  configureHeldCache({ directory });
});
after(async () => {
  configureResultKeyStore();
  await rm(directory, { recursive: true, force: true });
});
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

// { w, record, keys }: order 0 of request 0 of the wallet, PROCESSING, and
// the record of its request on a runner of the caller's API (`kubo`, a new
// one where none is given), whose keys `keys` it holds in memory.
const orderOf = async (t, kubo = null) => {
  const w = runnerWorld();
  w.kubo = kubo || new Kubo().install(t);
  await w.runner.initializeStorage(API);
  const keys = newKeys();
  const now = w.chain.blocks[w.chain.head].timestamp;
  w.pox.state.requests.push({ owner: WALLET.toLowerCase(), hours: 1, status: 1, escrow: 10n ** 18n, taken: 0n, createdAt: now, createdBlock: 1, session: false, pinned: null, order: 0, strings: ['', '', '', ''], arguments: [] });
  w.pox.state.orders.push({ owner: WALLET.toLowerCase(), node: NODE, request: 0, status: 1, placedAt: now, approvedAt: now, startTimeout: 900, outcome: 0 });
  w.chain.mine();
  const record = {
    ...w.runner.newRecord({ secureLock: 'demo' }), chainId: BigInt(CHAIN), pox: POX, account: WALLET, contracts: NAMED, orderId: 0, doRequestId: 0,
    clientChallenge: keys.clientChallenge, seed: keys.seed, challenge: { line: null, cid: cidv1Raw(utf8Bytes('the challenge line')), digest: null }
  };
  return { w, record, keys };
};

// `action()` once the test's clock is `seconds` past its time now.
const at = (w, seconds, action) => {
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
const posts = async (w, keys, { stored = null, after: later = 30, ...settings } = {}) => {
  const made = stored === null ? await storedOf(keys, 0, CHAIN, POX, settings) : { stored, resultTxt: null, cid: null };
  const taskWallet = new ethers.Wallet(taskKey(keys.clientChallenge)).address;
  at(w, 10, () => w.chain.actions.push((ctx) => startOrder(w.pox, 0, taskWallet, ctx)));
  at(w, later, () => w.chain.actions.push((ctx) => resultOrder(w.pox, 0, made.stored, ctx)));
  return made;
};

test('the result is read from its log and its text from the caller\'s API', async (t) => {
  const { w, record, keys } = await orderOf(t);
  const { resultTxt, cid } = await posts(w, keys);
  w.kubo.serve(CAT, cid, resultTxt);
  const result = await w.runner.getResultFromOrder(record);
  assert.deepEqual([result.success, result.resultValue, result.result, result.resultTaskCodeInt, result.resultHash], [true, 'Hello, World!', 'Hello, World!', 0, cid]);
  assert.equal(result.resultReading, null);
  assert.equal(result.resultNote, null);
  assert.equal(result.resultTaskCode, 'SUCCESS');
  assert.deepEqual(w.kubo.asked, [`${CAT}?arg=${cid}`]);
  assert.equal(w.events.filter(([message, level]) => message.startsWith(STARTED) && level === ECLog.INFO).length, 1);
});

test('a log that is absent, doubled or of another digest is no answer and is read again', async (t) => {
  const kubo = new Kubo().install(t);
  for (const answer of ['none', 'doubled', 'another digest']) {
    const { w, record, keys } = await orderOf(t, kubo);
    const { stored, resultTxt, cid } = await posts(w, keys);
    w.kubo.serve(CAT, cid, resultTxt);
    let altered = 0;
    const logsOf = (found) => {
      if (found.length === 0 || altered >= 3) return found;
      altered += 1;
      if (answer === 'none') return [];
      if (answer === 'doubled') return [...found, ...found];
      return [{ ...found[0], data: ethers.AbiCoder.defaultAbiCoder().encode(['bytes'], [ethers.concat([stored, utf8Bytes('x')])]) }];
    };
    for (const replica of w.chain.replicas) replica.logsOf = logsOf;
    const result = await w.runner.getResultFromOrder(record);
    assert.equal(altered, 3, answer);
    assert.equal(result.resultValue, 'Hello, World!', answer);
    assert.equal(result.resultReading, null, answer);
  }
});

test('an endpoint that answers a page of its own is passed over for the next', async (t) => {
  const { w, record, keys } = await orderOf(t);
  const { resultTxt, cid } = await posts(w, keys);
  w.kubo.serve(CAT, cid, utf8Bytes('<html>the API\'s own page</html>'));
  w.kubo.serve(ETHERNITY_GATEWAY, cid, new Uint8Array(0), 404);
  w.kubo.serve(PUBLIC_GATEWAY, cid, resultTxt);
  const result = await w.runner.getResultFromOrder(record);
  assert.equal(result.resultValue, 'Hello, World!');
  assert.deepEqual(w.kubo.asked, [`${CAT}?arg=${cid}`, `${ETHERNITY_GATEWAY}/${cid}`, `${PUBLIC_GATEWAY}/${cid}`]);
});

test('the network\'s gateway is asked after the caller\'s API', async (t) => {
  const { w, record, keys } = await orderOf(t);
  const { resultTxt, cid } = await posts(w, keys);
  w.kubo.serve(ETHERNITY_GATEWAY, cid, resultTxt);
  assert.equal((await w.runner.getResultFromOrder(record)).resultValue, 'Hello, World!');
  assert.deepEqual(w.kubo.asked, [`${CAT}?arg=${cid}`, `${ETHERNITY_GATEWAY}/${cid}`]);
});

test('a text no endpoint serves is asked for two hours of chain time and the code given', async (t) => {
  const { w, record, keys } = await orderOf(t);
  await posts(w, keys);
  const result = await w.runner.getResultFromOrder(record);
  assert.ok(w.chain.blocks[w.chain.head].timestamp - w.pox.state.orders[0].resultAt >= RESULT_READ_SECONDS);
  assert.deepEqual([result.success, result.resultTaskCodeInt, result.resultValue], [true, 0, null]);
  assert.equal(result.resultNote, NOT_SERVED(0));
  assert.ok(w.kubo.asked.length >= 3 * (RESULT_READ_SECONDS / 5));
});

test('a text that does not open is told with its test and the code stands', async (t) => {
  const { w, record, keys } = await orderOf(t);
  const { resultTxt, cid } = await storedOf(newKeys(), 0, CHAIN, POX);
  const result = await resultString({ keys, orderId: 0, chainId: CHAIN, pox: POX, code: 0, textSha256: sha256Hex('Hello, World!'), cid });
  await posts(w, keys, { stored: await signedStored(result, taskKey(keys.clientChallenge), CHAIN, POX, 0, cid) });
  w.kubo.serve(CAT, cid, resultTxt);
  const read = await w.runner.getResultFromOrder(record);
  assert.equal(read.resultReading, null);
  assert.equal(read.resultTaskCodeInt, 0);
  assert.equal(read.resultValue, null);
  assert.equal(read.resultNote, 'its result.txt does not open (aead)');
});

test('a result that names no object is told by its code', async (t) => {
  const first = await orderOf(t);
  await posts(first.w, first.keys, { code: 32, text: NO_RESULT_KEY_TEXT, storedObject: false });
  const read = await first.w.runner.getResultFromOrder(first.record);
  assert.deepEqual([read.resultTaskCodeInt, read.resultValue, read.resultNote], [32, null, NO_RESULT_KEY]);
  assert.deepEqual(first.w.kubo.asked, []);
  const second = await orderOf(t, first.w.kubo);
  await posts(second.w, second.keys, { code: 1, text: 'ENCLAVE ERROR: lost', storedObject: false });
  const other = await second.w.runner.getResultFromOrder(second.record);
  assert.deepEqual([other.resultTaskCodeInt, other.resultNote], [1, NO_RESULT_TEXT]);
});

test('a result another wallet signed is refused and its text not read', async (t) => {
  const { w, record, keys } = await orderOf(t);
  const { resultTxt, cid } = await posts(w, keys, { key: `0x${'77'.repeat(32)}` });
  w.kubo.serve(CAT, cid, resultTxt);
  const read = await w.runner.getResultFromOrder(record);
  assert.deepEqual([read.resultReading, read.success, read.resultValue], ['signer', false, null]);
  assert.deepEqual(w.kubo.asked, []);
});

test('an envelope of code 0 is read bound to its order', async (t) => {
  const kubo = new Kubo().install(t);
  for (const [orderId, bound] of [[0, true], [9, false]]) {
    const { w, record, keys } = await orderOf(t, kubo);
    const text = `{"ecld":1,"type":"json","data":{"n":4},"esr":null,"order_id":${orderId},"challenge":"k7p2x9qv4m1zr8t3hw6n"}`;
    const { resultTxt, cid } = await posts(w, keys, { text });
    w.kubo.serve(CAT, cid, resultTxt);
    const { view } = await w.runner.orderResult(record);
    assert.deepEqual(view.data, bound ? { n: 4 } : text, String(orderId));
    assert.equal(view.isEnvelope, bound, String(orderId));
  }
});

test('an order canceled without a result is told by its outcome', async (t) => {
  const { w, record } = await orderOf(t);
  at(w, 30, () => Object.assign(w.pox.state.orders[0], { status: 3, outcome: 3 }));
  const read = await w.runner.getResultFromOrder(record);
  assert.deepEqual([read.ended, read.outcome, read.resultTaskCodeInt], ['it expired', 3, null]);
});

test('without the keys of the request nothing is read', async (t) => {
  const { w, record } = await orderOf(t);
  const served = w.chain.served.length;
  assert.equal(await w.runner.getResultFromOrder({ ...record, clientChallenge: null, seed: null, challenge: { line: null, cid: unixfsCid(utf8Bytes('another challenge')), digest: null } }), null);
  assert.equal(w.chain.served.length, served);
});

test('the keys of another process\'s request are the key ring\'s, found by its challenge\'s CID', async (t) => {
  const { w, record, keys } = await orderOf(t);
  const { resultTxt, cid } = await posts(w, keys);
  w.kubo.serve(CAT, cid, resultTxt);
  const challenge = unixfsCid(utf8Bytes('the request\'s challenge'));
  await (await w.runner.keyRing()).keep(challenge, keys);
  const read = await w.runner.getResultFromOrder({
    ...record, clientChallenge: null, seed: null, addHash: `0x${'a1'.repeat(32)}`, challenge: { line: null, cid: challenge, digest: null }
  });
  assert.equal(read.resultValue, 'Hello, World!');
  assert.equal(read.inputTransactionHash, `0x${'a1'.repeat(32)}`);
});

test('a run reads its order\'s result', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.result = { code: 0, text: 'hello' };
  assert.equal(await runOf(w), null);
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
  assert.equal(await w.runner.getResult(), 'hello');
  const cid = [...w.kubo.served.get(CAT).keys()][0];
  assert.equal(w.kubo.asked[0], `${CAT}?arg=${cid}`);
  assert.equal(w.runner.getStructuredResult().resultReading, null);
});

test('one round asks each endpoint once in its order and holds the bytes to the CID', async (t) => {
  const kubo = new Kubo().install(t);
  const body = utf8Bytes('the object');
  const cid = unixfsCid(body);
  const own = new Storage();
  own.initialize(API);
  assert.equal(await own.getFileContent(cid), null);
  assert.deepEqual(kubo.asked, [`${CAT}?arg=${cid}`, `${ETHERNITY_GATEWAY}/${cid}`, `${PUBLIC_GATEWAY}/${cid}`]);
  kubo.serve(PUBLIC_GATEWAY, cid, body);
  assert.deepEqual(await own.getFileContent(cid), body);
  assert.equal(await own.getFileContent(cid, ETHERNITY_GATEWAY, body.length - 1), null);
  kubo.asked.length = 0;
  const intake = new Storage();
  intake.initializeIntake('bloxberg_testnet', 'https://intake.invalid');
  assert.deepEqual(await intake.getFileContent(cid), body);
  assert.deepEqual(kubo.asked, [`${ETHERNITY_GATEWAY}/${cid}`, `${PUBLIC_GATEWAY}/${cid}`]);
});
