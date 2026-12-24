// The wait for a node's order and what its lines say of the AVAILABLE
// offers, over the stand-in chain with the release's contracts (flowWorld.js)
// on which no node places an order: the PoX's reader (cheapestOffer) is
// asked, at one block, over the newest 1,024 DP requests in windows of 256,
// when the wait begins and at every tenth line after, for an offer that
// covers the request's resources within its ceiling, its ask holding the
// GFLOPS a node holds an offer to (requestTerms.needGflops, spec/matching.md
// section 4), and where none does, under no ceiling. A read that fails
// changes nothing of the wait; a request the runner did not add reads no
// offer.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { ECLog } from '../enums.js';
import { READER_ABI } from '../contract/abi/poxAbi.js';
import { DEFAULT_NEED_GFLOPS, needGflops, offerAsk } from '../requestTerms.js';
import { NO_OFFER, NO_OFFER_WITHIN, OFFERS_AT, OFFERS_EVERY, OFFERS_NEWEST, OFFERS_READ, OFFER_WINDOW } from '../runner.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { cidv1Raw } from '../ipfs.js';
import { imageString } from '../suitePrefix.js';
import { utf8Bytes } from '../suite2Crypto.js';
import { specBytes } from './helpers/litvmSpec.js';
import { NAMED, POX, WALLET } from './helpers/runnerWorld.js';
import { placeOrder, resultOrder, startOrder } from './helpers/poxModels.js';
import { CHAIN, NODE, at, newKeys, orderOf } from './helpers/orderWorld.js';
import { CAT } from './helpers/kubo.js';
import { storedOf, taskKey } from './helpers/resultStandIn.js';
import { RESOURCES, runOf, worldOrSkip } from './helpers/flowWorld.js';

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

// The request's ask on RESOURCES (flowWorld.js): cpu 1, memory 2 and
// enclave memory 2 (the image's records), storage 40, bandwidth 1, 2 EPC
// units (the image's), its need of 100 GFLOPS within a ceiling of 100. An
// offer that covers it, and one whose storage covers nothing.
const COVERING = [2, 2, 100, 10, 2, 2, 100];
const SHORT = [2, 2, 20, 10, 2, 2, 100];
const LINE = /^Request (\d+): no node has placed an order on it for (\d+) min\.(.*)$/;
const CHEAPEST = new ethers.Interface(READER_ABI).getFunction('cheapestOffer').selector;

// The reader's cheapestOffer calls of `w`'s chain, recorded in `w.offerReads`;
// each fails where `failing`.
const recordReads = (w, failing = false) => {
  w.offerReads = [];
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    if (method === 'eth_call' && String(params[0].to).toLowerCase() === NAMED.reader.toLowerCase() && String(params[0].data).startsWith(CHEAPEST)) {
      w.offerReads.push(params[0].data);
      if (failing) throw new Error('503 Service Unavailable');
    }
    return answer(method, params, index);
  };
};

// The lines of a run's wait of `minutes` for a node, beside the AVAILABLE
// `offers`, and the world; the run ends with its request cancelled.
const waited = async (t, { offers = [], resources = RESOURCES, minutes = 11, failing = false } = {}) => {
  const w = await worldOrSkip(t, { place: false });
  if (!w) return null;
  for (const resourcesOf of offers) w.pox.state.offers.push({ resources: resourcesOf, tip: 10n ** 15n, available: true });
  w.chain.mine();
  recordReads(w, failing);
  const error = await runOf(w, { resources, options: { v2: { maxPricePerCuHourWei: 5n * 10n ** 18n }, orderWaitSeconds: minutes * 60 } });
  assert.ok(error && error.message.includes('was cancelled'), error && error.message);
  const lines = w.events.map(([message]) => LINE.exec(message)).filter(Boolean);
  assert.ok(lines.length >= minutes - 1, `${lines.length}`);
  return { w, lines };
};

const blockOf = (note) => Number(/at block (\d+)/.exec(note)[1]);

test('the need is the stated figure, else a ceiling of 1 to 99, else 100', () => {
  const text = specBytes('matching.md');
  if (text !== null) {
    assert.ok(text.toString('utf8').split(/\s+/).join(' ').includes('`need = needStated` when it is not 0, else `ceil` when `0 < ceil < 100`, else 100'));
  }
  assert.equal(DEFAULT_NEED_GFLOPS, 100);
  for (const [required, ceiling, need] of [[250, 100, 250], [0, 100, 100], [0, 0, 100], [0, 80, 80], [0, 1, 1], [0, 99, 99], [0, 6400, 100], [30, 80, 30]]) {
    assert.equal(needGflops(required, ceiling), need, `${required}, ${ceiling}`);
  }
  const terms = { resources: { cpu: 1, memGB: 2, storageGB: 40, bandwidthMbps: 1, enclaveGiB: 2, epcUnits: 3, gflops: 0 }, maxGflops: 80 };
  assert.deepEqual(offerAsk(terms), [[1, 2, 40, 1, 2, 3, 80], 80]);
});

test('an offer above the ceiling is named with its GFLOPS', async (t) => {
  const got = await waited(t, { offers: [[...COVERING.slice(0, 6), 126]] });
  if (!got) return;
  const note = got.lines[0][3];
  assert.equal(note, NO_OFFER_WITHIN(OFFERS_AT(blockOf(note)), 100, 126));
  assert.equal(note, ` No AVAILABLE offer at block ${blockOf(note)} covers it within its ceiling of 100 GFLOPS; the cheapest AVAILABLE offer that covers its resources holds 126 GFLOPS.`);
});

test('resources no offer covers are told', async (t) => {
  const got = await waited(t, { offers: [SHORT, [...COVERING.slice(0, 6), 99]] });
  if (!got) return;
  const note = got.lines[0][3];
  assert.equal(note, NO_OFFER(OFFERS_AT(blockOf(note))));
  assert.equal(note, ` No AVAILABLE offer at block ${blockOf(note)} covers its resources.`);
});

test('a ceiling below 100 is the need, and an offer below it covers nothing', async (t) => {
  const got = await waited(t, { offers: [[...COVERING.slice(0, 6), 50]], resources: { ...RESOURCES, execution: { maxGflops: 80 } } });
  if (!got) return;
  const note = got.lines[0][3];
  assert.equal(note, NO_OFFER(OFFERS_AT(blockOf(note))));
});

test('where an offer covers the request the line is the wait\'s alone', async (t) => {
  const got = await waited(t, { offers: [SHORT, COVERING] });
  if (!got) return;
  assert.ok(got.lines.every((line) => line[3] === ''));
  assert.equal(got.lines[0][0], 'Request 0: no node has placed an order on it for 1 min.');
});

test('a read of the reader that fails changes nothing of the wait', async (t) => {
  const got = await waited(t, { offers: [[...COVERING.slice(0, 6), 126]], failing: true });
  if (!got) return;
  assert.ok(got.lines.every((line) => line[3] === ''));
  assert.equal(got.w.offerReads.length, 2);
  assert.ok(got.w.events.some(([message, level]) => message.startsWith('The offers of request 0 were not read (') && level === ECLog.DEBUG));
});

test('the offers are read when the wait begins and at every tenth line', async (t) => {
  const got = await waited(t, { offers: [SHORT], minutes: 21 });
  if (!got) return;
  assert.equal(OFFERS_EVERY, 10);
  const blocks = got.lines.map((line) => blockOf(line[3]));
  assert.equal(new Set(blocks.slice(0, OFFERS_EVERY - 1)).size, 1);
  assert.ok(blocks[OFFERS_EVERY - 1] > blocks[0]);
  assert.equal(new Set(blocks.slice(OFFERS_EVERY - 1, 2 * OFFERS_EVERY - 1)).size, 1);
  assert.ok(blocks[2 * OFFERS_EVERY - 1] > blocks[OFFERS_EVERY - 1]);
  // Each read: a call within the ceiling and one under none.
  assert.equal(got.w.offerReads.length, 2 * new Set(blocks).size);
  assert.equal(got.w.offerReads.length, 6);
});

test('only the newest offers are read, in windows, and the line says so', async (t) => {
  const got = await waited(t, { offers: [COVERING, ...Array(1099).fill(SHORT)], minutes: 2 });
  if (!got) return;
  const note = got.lines[0][3];
  assert.deepEqual([OFFERS_READ, OFFER_WINDOW], [1024, 256]);
  assert.equal(note, NO_OFFER(OFFERS_NEWEST(blockOf(note))));
  assert.ok(note.includes(`among the newest 1,024 offers at block ${blockOf(note)}`));
  assert.equal(got.w.offerReads.length, 2 * (OFFERS_READ / OFFER_WINDOW));
  const reader = new ethers.Interface(READER_ABI);
  const windows = got.w.offerReads.slice(0, OFFERS_READ / OFFER_WINDOW).map((data) => {
    const [from, count] = reader.decodeFunctionData('cheapestOffer', data);
    return [Number(from), Number(count)];
  });
  assert.deepEqual(windows, [[76, 256], [332, 256], [588, 256], [844, 256]]);
});

test('attachTask of a request AVAILABLE waits for a node and reads no offer', async (t) => {
  const { w } = await orderOf(t);
  const keys = newKeys();
  const challenge = utf8Bytes('the challenge line of a request to attach');
  const payload = utf8Bytes('the sealed payload of a request to attach');
  await (await w.runner.keyRing()).keep(cidv1Raw(challenge), keys);
  w.kubo.serve(CAT, cidv1Raw(challenge), challenge);
  w.kubo.serve(CAT, cidv1Raw(payload), payload);
  const strings = [imageString('QmSecurelockTree', 'tz', 'QmCompose', cidv1Raw(challenge)), `v4:${cidv1Raw(payload)}:${'a'.repeat(64)}`, `v4::${'b'.repeat(64)}`, ''];
  const requestId = w.pox.state.requests.length;
  w.chain.actions.push((ctx) => {
    w.pox.state.requests.push({
      owner: WALLET.toLowerCase(), hours: 1, status: 0, escrow: 10n ** 18n, taken: 0n, createdAt: ctx.timestamp, createdBlock: ctx.block,
      session: false, pinned: null, order: null, strings, arguments: []
    });
    ctx.emit(POX, 'DORequestData', [requestId, ...strings]);
  });
  w.pox.state.offers.push({ resources: SHORT, tip: 10n ** 15n, available: true });
  w.chain.mine();
  recordReads(w);
  const { stored, resultTxt, cid } = await storedOf(keys, 1, CHAIN, POX, { text: 'attached' });
  w.kubo.serve(CAT, cid, resultTxt);
  at(w, 130, () => w.chain.actions.push((ctx) => placeOrder(w.pox, requestId, NODE, ctx.timestamp)));
  let posted = false;
  w.clock.waits.push(() => {
    const order = w.pox.state.orders[1];
    if (!posted && order && order.status === 1) {
      posted = true;
      w.chain.actions.push((ctx) => {
        startOrder(w.pox, 1, new ethers.Wallet(taskKey(keys.clientChallenge)).address, ctx);
        resultOrder(w.pox, 1, stored, ctx);
      });
    }
  });
  const result = await w.runner.attachTask({ request: requestId });
  assert.equal(result.resultValue, 'attached');
  const lines = w.events.map(([message]) => LINE.exec(message)).filter(Boolean);
  assert.ok(lines.length >= 2, `${lines.length}`);
  assert.ok(lines.every((line) => line[3] === ''));
  assert.deepEqual(w.offerReads, []);
});
