// A plain task's output rows, read from its result's fields 10, 9 and 15 and
// held to its order's session, against pox-smart-contract-litvm spec/ at
// SPEC_COMMIT (result-fields.json v6.plainTaskRows and v6.limits.texts,
// agent-objects.json vectors.result.plain), over the stand-in chain with the
// release's contracts (runnerWorld.js) whose node starts order 0, lands its
// rows in the order's session and posts its result (orderWorld.js): the
// count, the head and the time on the result's object, a run's typed view
// and attachTask's answer; a cover other than the session's told; a field
// outside its form; a result that fails a test; the rows that keep a task
// from being sent again; and the four members on every answer.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { POX } from './helpers/runnerWorld.js';
import { plainRows } from './helpers/poxModels.js';
import { CAT } from './helpers/kubo.js';
import { storedOf } from './helpers/resultStandIn.js';
import { CHAIN, at, attachableOrder, newKeys, orderOf, posts } from './helpers/orderWorld.js';
import { PLAIN_STATUS, SESSION_STATUS_FIELD, statedRows } from '../storedResult.js';
import { foldHead } from '../sessionRows.js';
import { OUTPUT_COVER, SAVES_STAND } from '../runner.js';
import { ECLog, ECStatus } from '../enums.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';

// The rows a node lands, the start head they fold from, and the time field
// 15 states.
const ROWS = ['the first save\'s row', 'the second save\'s row'].map((text) => ethers.hexlify(ethers.toUtf8Bytes(text)));
const START = ethers.keccak256(ethers.toUtf8Bytes('the start head of a plain task'));
const LANDED = '1795464100';
const foldOf = (rows) => rows.reduce(foldHead, START).slice(2);

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

// The world of order 0, a plain task, whose node lands `rows` in its session
// 20 s into its run and posts the result of `settings` (posts; by default
// field 9 the fold of the rows, field 10 their count, field 15 LANDED).
const plainOf = async (t, rows, settings = {}) => {
  const o = await orderOf(t);
  const { resultTxt, cid } = await posts(o.w, o.keys, { head: foldOf(rows), outputs: String(rows.length), landedAt: LANDED, ...settings });
  if (cid) o.w.kubo.serve(CAT, cid, resultTxt);
  at(o.w, 20, () => o.w.chain.actions.push((ctx) => plainRows(o.w.pox, 0, START, rows, ctx)));
  return o;
};

// The texts of the world's covers told at WARNING.
const covers = (w) => w.events.filter(([message, level]) => message.startsWith('Order 0: the result counts') && level === ECLog.WARNING).map(([message]) => message);

test('a plain task\'s result with two rows gives their count, head and time on the result\'s object, a run\'s typed view and attachTask\'s answer', async (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  assert.ok(r.v6.plainTaskRows.includes('field 10 the count of the output rows the run staged, field 9 the start head of the run\'s start folded over them'));
  assert.ok(r.v6.plainTaskRows.includes('fields 7 and 8 64 zeros and 0, fields 18 and 19 0 and 0, field 11 0f'));
  const o = await plainOf(t, ROWS);
  const { answer, fields } = await o.w.runner.orderResult(o.record);
  assert.deepEqual([fields[7], fields[8], fields[9], fields[10], fields[11], fields[15], fields[18], fields[19]], ['0'.repeat(64), '0', foldOf(ROWS), '2', '0f', LANDED, '0', '0']);
  assert.deepEqual([answer.success, answer.resultReading], [true, null]);
  assert.deepEqual([answer.outputsCounted, answer.outputHead, answer.landedAt], [2, foldOf(ROWS), Number(LANDED)]);
  assert.deepEqual(covers(o.w), []);
  const run = await plainOf(t, ROWS);
  await run.w.runner.getOrderResult(run.record);
  const structured = run.w.runner.getStructuredResult();
  assert.equal(run.w.runner.getStatus(), ECStatus.SUCCESS);
  assert.deepEqual([structured.resultStates, structured.outputsCounted, structured.outputHead, structured.landedAt], [[], 2, foldOf(ROWS), Number(LANDED)]);
  const { w } = await orderOf(t);
  const keys = newKeys();
  const orderId = await attachableOrder(w, keys, (order) => storedOf(keys, order, CHAIN, POX, { head: foldOf(ROWS), outputs: '2', landedAt: LANDED }),
    (ctx, order) => plainRows(w.pox, order, START, ROWS, ctx));
  const attached = await w.runner.attachTask(orderId);
  assert.deepEqual([attached.outputsCounted, attached.outputHead, attached.landedAt], [2, foldOf(ROWS), Number(LANDED)]);
  assert.deepEqual(w.events.filter(([message]) => message.startsWith(`Order ${orderId}: the result counts`)), []);
});

test('a count or a head other than the session\'s is told once, and nothing else of the result changes', async (t) => {
  const counted = await plainOf(t, ROWS, { outputs: '3' });
  const answer = await counted.w.runner.getResultFromOrder(counted.record);
  assert.deepEqual([answer.success, answer.outputsCounted, answer.outputHead], [true, 3, foldOf(ROWS)]);
  assert.deepEqual(covers(counted.w), [OUTPUT_COVER(0, '3', foldOf(ROWS), 2, foldOf(ROWS))]);
  const headed = await plainOf(t, ROWS, { head: 'ab'.repeat(32) });
  const other = await headed.w.runner.getResultFromOrder(headed.record);
  assert.deepEqual([other.success, other.outputsCounted, other.outputHead], [true, 2, 'ab'.repeat(32)]);
  assert.deepEqual(covers(headed.w), [OUTPUT_COVER(0, '2', 'ab'.repeat(32), 2, foldOf(ROWS))]);
  assert.equal(OUTPUT_COVER(0, '3', 'f', 2, 'e'), 'Order 0: the result counts 3 output rows with the head f, and the order\'s session holds 2 with the head e: its node posted a cover other than the result\'s. Nothing else of the result changes.');
});

test('a session\'s result is held to its session as a plain task\'s is: a count other than the session\'s is told', async (t) => {
  const o = await plainOf(t, ROWS, { outputs: '3', status: '00' });
  const answer = await o.w.runner.getResultFromOrder(o.record);
  assert.deepEqual([answer.success, answer.outputsCounted], [true, 3]);
  assert.deepEqual(covers(o.w), [OUTPUT_COVER(0, '3', foldOf(ROWS), 2, foldOf(ROWS))]);
});

test('a field outside its form is null, and a count outside it is told', async (t) => {
  const fields = Array.from({ length: 22 }, () => '0');
  const rows = (changes) => statedRows(Object.assign([...fields], changes));
  assert.deepEqual(rows({ 9: 'a'.repeat(64), 10: '4294967295', 15: '18446744073709551615' }), { outputsCounted: 4294967295, outputHead: 'a'.repeat(64), landedAt: '18446744073709551615' });
  assert.deepEqual(rows({ 9: 'A'.repeat(64), 10: '4294967296', 15: '18446744073709551616' }), { outputsCounted: null, outputHead: null, landedAt: null });
  assert.deepEqual(rows({ 9: 'a'.repeat(63), 10: '01', 15: '' }), { outputsCounted: null, outputHead: null, landedAt: null });
  assert.deepEqual(rows({ 9: `0x${'a'.repeat(62)}`, 10: '-1', 15: '1e3' }), { outputsCounted: null, outputHead: null, landedAt: null });
  assert.deepEqual(statedRows(['v6t', '0']), { outputsCounted: null, outputHead: null, landedAt: null });
  const o = await plainOf(t, ROWS, { outputs: '02', landedAt: 'x' });
  const answer = await o.w.runner.getResultFromOrder(o.record);
  assert.deepEqual([answer.success, answer.outputsCounted, answer.outputHead, answer.landedAt], [true, null, foldOf(ROWS), null]);
  assert.deepEqual(covers(o.w), [OUTPUT_COVER(0, '02', foldOf(ROWS), 2, foldOf(ROWS))]);
});

test('a result that fails a test gives three nulls and is not held to the session', async (t) => {
  const o = await plainOf(t, ROWS, { outputs: '3', key: `0x${'77'.repeat(32)}` });
  const answer = await o.w.runner.getResultFromOrder(o.record);
  assert.equal(answer.resultReading, 'signer');
  assert.deepEqual([answer.resultStates, answer.outputsCounted, answer.outputHead, answer.landedAt], [[], null, null, null]);
  assert.deepEqual(covers(o.w), []);
});

test('a 39 over the limit of an answer on a plain order with rows is answerLate, and the task is not sent again; a 43 counts its row', async (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const { answerLate } = r.v6.limits.texts;
  const late = await plainOf(t, ROWS.slice(0, 1), { code: 39, text: answerLate.text, ownEnd: true });
  assert.equal(await late.w.runner.getOrderResult(late.record).then(() => null, (error) => error), null);
  const structured = late.w.runner.getStructuredResult();
  assert.deepEqual([structured.report.row, structured.report.sentAgain, structured.outputsCounted], ['answerLate', true, 1]);
  assert.ok(late.w.events.some(([message, level]) => message === SAVES_STAND && level === ECLog.WARNING));
  assert.equal(late.w.pox.state.requests.length, 1);
  const terminated = await plainOf(t, ROWS.slice(0, 1), { code: 43, text: '' });
  const answer = await terminated.w.runner.getResultFromOrder(terminated.record);
  assert.deepEqual([answer.resultTaskCodeInt, answer.report.row, answer.outputsCounted, answer.outputHead], [43, 'terminated', 1, foldOf(ROWS.slice(0, 1))]);
  assert.deepEqual(covers(terminated.w), []);
});

test('the plain result of agent-objects.json reads by position', (t) => {
  const a = specOrSkip(t, 'agent-objects.json');
  if (!a) return;
  const fields = a.vectors.result.plain.result.split(':');
  assert.equal(fields[SESSION_STATUS_FIELD], PLAIN_STATUS);
  assert.deepEqual(statedRows(fields), { outputsCounted: 0, outputHead: fields[9], landedAt: 0 });
  assert.match(fields[9], /^[0-9a-f]{64}$/);
});

test('every answer of the read carries the four members: an order canceled with no result gives [] and three nulls', async (t) => {
  const { w, record } = await orderOf(t);
  at(w, 30, () => Object.assign(w.pox.state.orders[0], { status: 3, outcome: 3 }));
  const answer = await w.runner.getResultFromOrder(record);
  assert.equal(answer.ended, 'it expired');
  assert.deepEqual([answer.resultStates, answer.outputsCounted, answer.outputHead, answer.landedAt], [[], null, null, null]);
  assert.deepEqual(Object.keys(answer).slice(-7), ['resultTold', 'resultStates', 'outputsCounted', 'outputHead', 'landedAt', 'ended', 'outcome']);
});
