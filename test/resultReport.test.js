// resultReport against pox-smart-contract-litvm spec/ at SPEC_COMMIT
// (verdict-word.json ends, result-fields.json v6.run.texts and
// v6.limits.texts): each row of the table, the rows paid on every class held
// to the codes of ends[0], 20 and 62 on both classes, field 20 of 0 under
// each kind of code, the texts of a 62, a 39 and a 47 and the input rows a
// text is held to (v6.membersChecks.rowBound), the readings of a stored
// result, and what an -unsafe network changes. Then the runner over
// the stand-in chain: an end whose row sends the task again is sent again
// only for an order its request serves no more and whose session holds no
// row, and a run whose second request the wallet does not cover ends with
// the first attempt's sentence.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { specOrSkip } from './helpers/litvmSpec.js';
import { at, orderOf, posts } from './helpers/orderWorld.js';
import { CAT } from './helpers/kubo.js';
import { resultOrder } from './helpers/poxModels.js';
import { TOKEN, WALLET } from './helpers/runnerWorld.js';
import { runOf, worldOrSkip } from './helpers/flowWorld.js';
import {
  ANSWER_LATE, ANSWER_UNREAD, BEFORE_PROGRAM_CODES, INPUT_LATE, INPUT_ROW_BOUND, INPUT_UNREAD, REFUNDED, ROWS, ROWS_BY_NAME, RUN_TEXTS,
  limitText, rowOf, told
} from '../resultReport.js';
import { CLASS_FIELDS, READ_TESTS, classFields } from '../storedResult.js';
import { utf8Bytes } from '../suite2Crypto.js';
import { ECLog, ECStatus } from '../enums.js';
import { LARGE_FILES_KEPT, RESENT_UNCOVERED, SAVES_STAND, STARTED_LATE, STARTED_NO_PROGRAM, TERMINATED_KEPT } from '../runner.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';

const RUN = 30001190n;
const CODES = [...new Set(ROWS.flatMap((r) => r.codes))].sort((a, b) => a - b);
const REFUND = 0x1n;
const BOUNDED = 0x40n;
const sha = (text) => createHash('sha256').update(text).digest('hex');
const row = (code, { slClass = 0, run = RUN, field2 = '', inputs = 0, reading = null, unsafe = false } = {}) => rowOf(reading, code, slClass, run, field2, inputs, unsafe);

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

test('each row rests on ends whose words say what it pays', (t) => {
  const vw = specOrSkip(t, 'verdict-word.json');
  if (!vw) return;
  const { ends } = vw;
  assert.equal(ends.length, 39);
  assert.equal(new Set(ROWS.map((r) => r.name)).size, ROWS.length);
  for (const r of ROWS) {
    const words = r.ends.filter((i) => ends[i].word !== null).map((i) => BigInt(ends[i].word));
    assert.ok(r.ends.every((i) => i >= 0 && i < ends.length && i !== 9), r.name);
    if (r.paid) {
      assert.ok(words.every((word) => (word & REFUND) === 0n), r.name);
    } else if (r.pays.startsWith(REFUNDED) && !['noRun', 'runForm'].includes(r.name)) {
      assert.ok(words.length && (words[0] & REFUND) !== 0n, r.name);
    } else if (r.pays.startsWith('billed')) {
      assert.ok(words.length && (words[0] & BOUNDED) !== 0n && (words[0] & REFUND) === 0n, r.name);
    }
  }
  assert.ok(ends[0].end.includes('under any other code the word is 0x1'));
  assert.ok(ends[9].end.includes('task code 37: no end'));
});

test('a result with no enclave transaction rests on the ends that refund one: after a start on a marked template, after a start that is no not-run fault, and with no start that is no never-started fault', (t) => {
  const vw = specOrSkip(t, 'verdict-word.json');
  if (!vw) return;
  const { ends } = vw;
  const named = [
    'not run after its start, on the chain', 'a result with no enclave transaction after a start that is no not-run fault',
    'a result with no enclave transaction and no start that is no never-started fault'
  ].map((words) => {
    const found = ends.map((end, index) => [end.end, index]).filter(([end]) => end.startsWith(words)).map(([, index]) => index);
    assert.equal(found.length, 1, words);
    return found[0];
  });
  assert.deepEqual(ROWS_BY_NAME.noTransaction.ends, named);
  // The two that lay no fault on the node are one word, the refund's alone.
  assert.deepEqual(named.slice(1).map((index) => BigInt(ends[index].word)), [REFUND, REFUND]);
  assert.equal(BigInt(ends[named[0]].word) & REFUND, REFUND);
});

test('the rows paid on every class are the codes of ends[0]', (t) => {
  const vw = specOrSkip(t, 'verdict-word.json');
  if (!vw) return;
  const listed = /\(codes ([^)]*)\)/.exec(vw.ends[0].end)[1];
  const codes = new Set();
  for (const part of listed.split(', ')) {
    const [low, high] = part.split(' to ').map(Number);
    for (let c = low; c <= (high ?? low); c += 1) codes.add(c);
  }
  const paid = [];
  for (let code = 0; code < 256; code += 1) {
    if ([0, 1].every((slClass) => (row(code, { slClass }) || ROWS_BY_NAME.ended).paid)) paid.push(code);
  }
  assert.deepEqual(paid, [...codes].sort((a, b) => a - b));
  assert.deepEqual(paid, [0, 1, 2, 3, 4, 5, 6, 7, 8, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 34, 35, 36, 38, 41, 42, 43, 60, 61]);
});

test('20 and 62 on both classes', () => {
  assert.deepEqual([row(20).name, row(20).paid, row(20).sentAgain], ['signatureCustom', true, false]);
  assert.deepEqual([row(20, { slClass: 1 }).name, row(20, { slClass: 1 }).paid, row(20, { slClass: 1 }).sentAgain], ['signatureDefault', false, false]);
  assert.deepEqual([row(62).name, row(62).paid, row(62).sentAgain], ['silentCustom', true, false]);
  assert.deepEqual([row(62, { slClass: 1 }).name, row(62, { slClass: 1 }).paid, row(62, { slClass: 1 }).sentAgain], ['silentDefault', false, false]);
  assert.equal(row(20, { slClass: null }).name, 'signatureCustom');
  assert.equal(row(33, { slClass: 1 }).name, 'timeoutDefault');
  for (const r of [row(62), row(62, { slClass: 1 })]) assert.ok(r.pays.includes('without the mark'));
});

test('the default class\'s 20 is not sent again, and its row names both readings: refunded on a marked template whose parameter set counts 20 among its default fault codes, paid on any other', (t) => {
  const vw = specOrSkip(t, 'verdict-word.json');
  if (!vw) return;
  const r = row(20, { slClass: 1 });
  assert.equal(r.sentAgain, false);
  assert.equal(r.pays, `${REFUNDED} on a template with the mark whose parameter set counts 20 among its default fault codes; paid on any other`);
  assert.ok(told(r, 7, 20, 'SIGNATURE_FAULT').includes('The task is not sent again.'));
  assert.ok(vw.tests.matching.reasons['4'].includes("on a marked template a default class's code of defaultFaultCodes (its 20"));
  assert.ok(vw.tests.matching.reasons['4'].endsWith('With no set in force no code charges'));
});

test('the class of a result is read where fields 15, 16 and 17 all stand in their form: the accepted and refused results of result-fields.json', (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  assert.deepEqual(CLASS_FIELDS.map(([field, bound]) => [field, String(bound)]), r.fields.filter((f) => [15, 16, 17].includes(f.index)).map((f) => [f.index, f.max]));
  assert.deepEqual(r.tests, ['empty', 'leadingZero', 'notDigit', 'aboveMax']);
  assert.equal(r.accepted.length, 14);
  assert.equal(r.refused.length, 31);
  for (const v of r.accepted) {
    const { landedAt, ranUntil, slClass } = v.expected;
    assert.deepEqual(classFields(v.result.split(':')), { landedAt, ranUntil, slClass }, v.name);
  }
  for (const v of r.refused) assert.deepEqual(classFields(v.result.split(':')), { field: v.field, why: v.why }, v.name);
});

test('a field 20 of 0 is no program started but under the ends before a program', () => {
  assert.deepEqual(BEFORE_PROGRAM_CODES, [6, 7, 32, 43, 47]);
  for (const code of CODES) {
    const r = row(code, { run: 0n });
    if (BEFORE_PROGRAM_CODES.includes(code)) {
      assert.equal(r, row(code), String(code));
    } else {
      assert.deepEqual([r.name, r.sentAgain, r.sentence], ['noRun', true, 'No program was started: refunded.'], String(code));
    }
    assert.equal(row(code, { run: 0n, unsafe: true }), row(code, { unsafe: true }), String(code));
  }
  assert.equal(row(0, { run: { invalid: { field: 20, why: 'absent' } } }).name, 'runForm');
  assert.equal(row(0, { run: { invalid: { field: 20, why: 'leadingZero' } } }).name, 'runForm');
});

test('a 62 over a text of a late start is refunded on both classes and not sent again', (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const { texts } = r.v6.run;
  assert.deepEqual(['noReady', 'noMark', 'late'].map((k) => texts[k].text), RUN_TEXTS);
  for (const name of ['noReady', 'noMark', 'late']) {
    assert.equal(sha(texts[name].text), texts[name].sha256);
    for (const slClass of [0, 1]) {
      const late = row(62, { slClass, field2: texts[name].sha256 });
      assert.deepEqual([late.name, late.paid, late.sentAgain], ['lateStart', false, false]);
      assert.equal(late.sentence, 'The program did not begin in time: refunded.');
    }
  }
  assert.equal(row(62, { slClass: 1, run: 0n, field2: texts.noMark.sha256 }).name, 'noRun');
});

test('a 39 and a 47 are read by the text of their limit', (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  const limits = r.v6.limits.texts;
  assert.equal(limits.answerLate.text, ANSWER_LATE);
  assert.equal(limits.answerUnread.text, ANSWER_UNREAD);
  assert.equal(limits.inputLate.form, INPUT_LATE);
  assert.equal(limits.inputUnread.form, INPUT_UNREAD);
  for (const v of limits.inputLate.vectors) {
    assert.equal(sha(INPUT_LATE.replace('<p>', String(v.position))), v.sha256);
    assert.equal(row(39, { field2: v.sha256, inputs: v.position + 1 }).name, 'inputLate');
    assert.equal(row(39, { field2: v.sha256, inputs: v.position }).name, 'relay');
  }
  for (const v of limits.inputUnread.vectors) assert.equal(row(47, { field2: v.sha256, inputs: v.position + 1 }).name, 'limitUnread');
  assert.equal(row(39, { field2: limits.answerLate.sha256 }).name, 'answerLate');
  assert.equal(row(47, { field2: limits.answerUnread.sha256 }).name, 'limitUnread');
  assert.equal(row(39, { field2: sha('SESSION_RELAY_FAULT: another text') }).name, 'relay');
  assert.equal(row(47, { field2: sha('CHAIN_UNAVAILABLE: another text') }).name, 'chain');
  for (const code of [39, 40, 44, 45, 46]) assert.ok(row(code).sentAgain && !row(code).paid, String(code));
  for (const code of [47, 59, 63]) assert.ok(!row(code).sentAgain && !row(code).paid, String(code));
});

test('an input is named among the first input rows the validators\' members read, whatever field 8 states, and no further', (t) => {
  const r = specOrSkip(t, 'result-fields.json');
  if (!r) return;
  assert.equal(INPUT_ROW_BOUND, r.v6.membersChecks.rowBound);
  assert.ok(r.v6.limits.textsRule.includes('at most v6.membersChecks.rowBound of them'));
  // Field 8 of 2^64 - 1 as the runner reads a plain decimal field.
  const highest = Number('18446744073709551615');
  const limits = r.v6.limits.texts;
  for (const [name, answer, form, code, named] of [
    ['inputLate', ANSWER_LATE, INPUT_LATE, 39, 'inputLate'], ['inputUnread', ANSWER_UNREAD, INPUT_UNREAD, 47, 'limitUnread']
  ]) {
    for (const v of limits[name].vectors) {
      for (const inputs of [v.position + 1, INPUT_ROW_BOUND, highest]) {
        assert.equal(limitText(v.sha256, [answer, form], inputs), 'input', `${name} ${v.position} under ${inputs}`);
        assert.equal(row(code, { field2: v.sha256, inputs }).name, named, `${name} ${v.position} under ${inputs}`);
      }
    }
    const beyond = sha(form.replace('<p>', String(INPUT_ROW_BOUND)));
    assert.equal(limitText(beyond, [answer, form], highest), null, name);
  }
  assert.equal(row(39, { field2: sha(INPUT_LATE.replace('<p>', String(INPUT_ROW_BOUND))), inputs: highest }).name, 'relay');
  assert.equal(row(47, { field2: sha(INPUT_UNREAD.replace('<p>', String(INPUT_ROW_BOUND))), inputs: highest }).name, 'chain');
});

test('a stored result that fails a test is refunded, and on an -unsafe network its waived tests are not sent again', () => {
  for (const reading of READ_TESTS) {
    const r = row(null, { reading });
    assert.equal(r.name, { notV3: 'noTransaction', noTransaction: 'noTransaction', fields: 'runForm', noCode: 'noCode' }[reading] || 'invalid', reading);
    assert.ok(!r.paid && r.sentAgain, reading);
    const unsafe = row(null, { reading, unsafe: true });
    if (['signer', 'form', 'tag', 'fields'].includes(reading)) assert.deepEqual([unsafe.name, unsafe.sentAgain], ['waived', false], reading);
    else assert.equal(unsafe, r, reading);
  }
});

test('each code of the table has its row and 37 none', () => {
  for (const code of CODES) {
    assert.notEqual(row(code), null, String(code));
    assert.notEqual(row(code, { slClass: 1 }), null, String(code));
  }
  assert.equal(row(37), null);
  assert.equal(row(37, { slClass: 1 }), null);
  assert.equal(told(null, 7, 37, 'UNKNOWN_37'), 'Order 7, task code 37 (UNKNOWN_37): this release holds no row of the code. The validators\' verdict decides what is paid: settlement(7) reads it (the PoX\'s verdictOf and the reader\'s settlementOf).');
});

test('what is told names the row and the verdict and never a refund in full, and says the task is sent again where the call sends it again alone', () => {
  for (const r of ROWS) {
    const text = told(r, 7, 40, 'CAS_ATTESTATION_FAULT', r.sentAgain);
    assert.ok(text.includes(r.sentence) && text.includes(r.liesWith) && text.includes('settlement(7) reads it'), r.name);
    assert.ok(!text.includes('refunded in full'), r.name);
    assert.equal(text.includes('sent again as a new request'), r.sentAgain, r.name);
    assert.ok(told(r, 7, 40, 'CAS_ATTESTATION_FAULT').includes('The task is not sent again.'), r.name);
    if (!r.paid && r.pays.startsWith('refunded')) assert.ok(text.includes("less the whole hours the order's rows on the chain prove"), r.name);
  }
  assert.ok(ROWS_BY_NAME.declared.sentence.endsWith('a request declares them as commits and newKeys.'));
});

// ---- the runner ----

// The world of order 0, whose node posts the result of `code` (settings of
// posts), its session's lastOutputAt `lastOutputAt`, on an -unsafe network
// where `unsafe`.
const ended = async (t, code, { lastOutputAt = 0, unsafe = false, ...settings } = {}) => {
  const o = await orderOf(t);
  const { resultTxt, cid } = await posts(o.w, o.keys, { code, ...settings });
  if (cid) o.w.kubo.serve(CAT, cid, resultTxt);
  o.w.pox.state.orders[0].lastOutputAt = lastOutputAt;
  if (unsafe) o.w.runner.isUnsafe = () => true;
  return o;
};

// The error getOrderResult ends with, null where it ends without one.
const resultOf = (o) => o.w.runner.getOrderResult(o.record).then(() => null, (error) => error);

test('a node\'s fault of an order whose session holds no row is kept to send the task again', async (t) => {
  const o = await ended(t, 40);
  const error = await resultOf(o);
  assert.equal(error.sendAgain, true);
  assert.ok(error.message.startsWith('Order 0, task code 40 (CAS_ATTESTATION_FAULT): '), error.message);
  assert.deepEqual([error.doRequestId, error.orderId], [0, 0]);
});

test('the result\'s object and a run\'s typed view are JSON\'s: JSON.stringify gives them whole', async (t) => {
  const o = await ended(t, 4, { text: 'BASE_EXCEPTION: boom', runBlock: '5' });
  const answer = await o.w.runner.getResultFromOrder(o.record);
  assert.deepEqual(JSON.parse(JSON.stringify(answer)), answer);
  const again = await ended(t, 4, { text: 'BASE_EXCEPTION: boom', runBlock: '5' });
  assert.equal(await resultOf(again), null);
  const structured = again.w.runner.getStructuredResult();
  assert.deepEqual(JSON.parse(JSON.stringify(structured)), structured);
  assert.deepEqual(Object.keys(structured), [
    'type', 'data', 'esr', 'raw', 'resultReading', 'resultNote', 'runBlock', 'runStartedAt', 'startRecordedAt', 'report', 'resultTold', 'resultStates',
    'outputsCounted', 'outputHead', 'landedAt'
  ]);
  const cancelled = await orderOf(t);
  cancelled.w.chain.actions.push(() => Object.assign(cancelled.w.pox.state.orders[0], { status: 3, outcome: 3 }));
  const endedAnswer = await cancelled.w.runner.getResultFromOrder(cancelled.record);
  assert.deepEqual(JSON.parse(JSON.stringify(endedAnswer)), endedAnswer);
});

test('a node\'s fault of an order whose session holds a row stands with its saves', async (t) => {
  const o = await ended(t, 40, { lastOutputAt: 1 });
  assert.equal(await resultOf(o), null);
  const structured = o.w.runner.getStructuredResult();
  assert.equal(structured.report.row, 'cas');
  assert.ok(o.w.events.some(([message, level]) => message === SAVES_STAND && level === ECLog.WARNING));
  assert.ok(structured.resultTold.includes('The task is not sent again.'), structured.resultTold);
  const attached = await ended(t, 40);
  const answer = await attached.w.runner.getResultFromOrder(attached.record);
  assert.ok(answer.resultTold.includes('The task is not sent again.'), 'a call that sends nothing again says so');
});

test('a stored result that fails fields is the enclave\'s result in no form the validators pay: its text is read and given, and so it is told', async (t) => {
  const o = await ended(t, 0, { text: 'the enclave\'s own text', fields: 20, unsafe: true });
  assert.equal(await resultOf(o), null);
  const structured = o.w.runner.getStructuredResult();
  assert.deepEqual([structured.resultReading, structured.report.row], ['fields', 'waived']);
  assert.equal(await o.w.runner.getResult(), 'the enclave\'s own text');
  assert.equal(o.w.runner.getLastError(), "The stored result of order 0 fails its test fields: it is the enclave's result of this order, in no form the validators pay.");
  assert.ok(o.w.events.some(([message]) => message === "The stored result of order 0 fails its test fields (storedResult.READ_TESTS): it is the enclave's result of this order, in no form the validators pay."));
  assert.ok(structured.resultTold.includes('the runner reads no text of a result whose signer, form or tag fails'), structured.resultTold);
});

test('a result another wallet signed is not sent again on an -unsafe network, and is sent again on another', async (t) => {
  const unsafe = await ended(t, 0, { unsafe: true, key: `0x${'77'.repeat(32)}` });
  assert.equal(await resultOf(unsafe), null);
  const structured = unsafe.w.runner.getStructuredResult();
  assert.deepEqual([structured.resultReading, structured.report.row], ['signer', 'waived']);
  assert.equal(unsafe.w.runner.getStatus(), ECStatus.ERROR);
  assert.equal(unsafe.w.runner.getLastError(), 'The stored result of order 0 fails its test signer: it is not the enclave\'s result of this order.');
  const other = await ended(t, 0, { key: `0x${'77'.repeat(32)}` });
  const error = await resultOf(other);
  assert.ok(error.sendAgain && error.message.includes("is not the enclave's result"), error.message);
});

test('a paid code stands and its run is told by its block', async (t) => {
  const o = await ended(t, 4, { text: 'BASE_EXCEPTION: boom', runBlock: '5' });
  assert.equal(await resultOf(o), null);
  const structured = o.w.runner.getStructuredResult();
  assert.equal(structured.report.row, 'program');
  assert.equal(structured.runBlock, 5);
  assert.equal(structured.runStartedAt, o.w.chain.blocks[5].timestamp);
  assert.equal(structured.startRecordedAt, o.w.pox.state.orders[0].startedAt);
  assert.equal(o.w.runner.getLastError(), 'The task failed in the enclave with BASE_EXCEPTION (4); the result holds its error report.');
  assert.equal(await o.w.runner.getResult(), 'BASE_EXCEPTION: boom');
  const none = await ended(t, 4, { runBlock: '0' });
  const error = await resultOf(none);
  assert.ok(none.w.events.some(([message]) => message === `Order 0: ${STARTED_NO_PROGRAM}`));
  assert.ok(error.sendAgain && error.message.startsWith('Order 0, task code 4 (BASE_EXCEPTION): No program was started: refunded.'), error.message);
});

test('a run whose block is past the allowance is told and its result stands', async (t) => {
  // The order starts some 10 s on, a block every 5 s: block 150 lies some
  // 730 s and 140 blocks after the start, past the allowance of 600 s and
  // 10 blocks of the parameter set in force at the approval.
  const o = await ended(t, 0, { runBlock: '150', after: 1200 });
  assert.deepEqual(o.w.runner.entry.runAllowance, { seconds: 600, blocks: 10 });
  assert.equal(await resultOf(o), null);
  const structured = o.w.runner.getStructuredResult();
  assert.equal(o.w.runner.getStatus(), ECStatus.SUCCESS);
  assert.equal(structured.runBlock, 150);
  assert.ok(structured.runStartedAt - structured.startRecordedAt > 600);
  assert.ok(o.w.events.some(([message]) => message === `Order 0: ${STARTED_LATE(structured.runStartedAt - structured.startRecordedAt)}`));
});

test('no task is sent again while its order is live, nor after its rejection', async (t) => {
  const live = await ended(t, 40);
  // The order reads PROCESSING at every block, its result posted.
  live.w.pox.views.getOrderStatus = () => 1;
  assert.equal(await resultOf(live), null);
  assert.equal(live.w.runner.getStructuredResult().report.row, 'cas');
  const rejected = await orderOf(t);
  rejected.w.chain.actions.push(() => Object.assign(rejected.w.pox.state.orders[0], { status: 3, outcome: 4 }));
  assert.equal(await resultOf(rejected), null);
  const structured = rejected.w.runner.getStructuredResult();
  assert.deepEqual([structured.ended, structured.outcome, structured.report], ['it was rejected', 4, null]);
  assert.equal(rejected.w.runner.getLastError(), 'Order 0 ended without a result: it was rejected.');
});

test('a delivery fault of files above the bound the validators check is not sent again', async (t) => {
  const o = await ended(t, 45, { text: '' });
  o.record.largeFiles = true;
  assert.equal(await resultOf(o), null);
  assert.equal(o.w.runner.getStructuredResult().report.row, 'delivery');
  assert.ok(o.w.events.some(([message]) => message === LARGE_FILES_KEPT));
});

test('a 45 or a 46 of files above the bound the validators check is not sent again whatever row its field 20 of 0 gives, nor an expiry of such an order with no start; one that started is', async (t) => {
  for (const code of [45, 46]) {
    const o = await ended(t, code, { text: '', runBlock: '0' });
    o.record.largeFiles = true;
    assert.equal(await resultOf(o), null, String(code));
    assert.equal(o.w.runner.getStructuredResult().report.row, 'noRun', String(code));
    assert.ok(o.w.events.some(([message, level]) => message === LARGE_FILES_KEPT && level === ECLog.WARNING), String(code));
  }
  assert.equal(LARGE_FILES_KEPT, "The order's files are above the bound the validators check, so a fault of their delivery and an order that never started are the requester's: the task is not sent again.");
  const unstarted = await orderOf(t);
  unstarted.record.largeFiles = true;
  assert.equal(await resultOf(unstarted), null);
  const structured = unstarted.w.runner.getStructuredResult();
  assert.deepEqual([structured.ended, structured.outcome, structured.report.row], ['it expired', 3, 'ended']);
  assert.ok(unstarted.w.events.some(([message]) => message === LARGE_FILES_KEPT));
  // An order that started and has no result is expired past its deadline,
  // its placement and an hour and an epoch on, and sent again.
  const started = await orderOf(t);
  started.record.largeFiles = true;
  const order = started.w.pox.state.orders[0];
  Object.assign(order, { startedAt: order.placedAt, startBlock: 1, taskWallet: WALLET, sessionStatus: 1 });
  started.w.chain.every = null;
  await started.w.clock.sleep(7200);
  started.w.chain.every = 5;
  started.w.chain.lastAuto = started.w.clock.now();
  started.w.chain.mine();
  const error = await resultOf(started);
  assert.ok(error && error.sendAgain, error && error.message);
  assert.ok(!started.w.events.some(([message]) => message === LARGE_FILES_KEPT));
});

test('a result of field 17 1 whose field 15 or 16 is outside its form has no class: its 20 is the custom class\'s, and a default class\'s 20 is kept and not sent again', async (t) => {
  for (const [settings, name] of [[{ landedAt: 'landed=0' }, 'signatureCustom'], [{ landedAt: '01' }, 'signatureCustom'], [{}, 'signatureDefault']]) {
    const o = await ended(t, 20, { text: 'an object did not open', slClass: '1', ...settings });
    assert.equal(await resultOf(o), null, name);
    const { report } = o.w.runner.getStructuredResult();
    assert.deepEqual([report.row, report.sentAgain], [name, false], JSON.stringify(settings));
    assert.equal(o.w.runner.getResultTaskCode().code, 20);
  }
});

// The node's own failure result of an order its data owner terminated
// before its start landed (agent-objects.json result.notPosted, case 4).
const TERMINATED_BEFORE_START = (order) => `Order ${order}: Task execution failed, its start was refused (order not live): the order was terminated before its start landed`;

test('an order its data owner terminated is not sent again, and the run tells the termination: the node\'s own failure result, and the expiry of an order with no start', async (t) => {
  for (const ending of ['result', 'expiry']) {
    const o = await orderOf(t);
    at(o.w, 10, () => o.w.chain.actions.push((ctx) => {
      o.w.pox.state.orders[0].terminatedAt = ctx.timestamp;
    }));
    if (ending === 'result') {
      at(o.w, 30, () => o.w.chain.actions.push((ctx) => resultOrder(o.w.pox, 0, utf8Bytes(TERMINATED_BEFORE_START(0)), ctx)));
    }
    assert.equal(await resultOf(o), null, ending);
    const structured = o.w.runner.getStructuredResult();
    const name = ending === 'result' ? 'noTransaction' : 'ended';
    assert.equal(structured.report.row, name, ending);
    assert.deepEqual(structured.report.ends, [...ROWS_BY_NAME[name].ends], ending);
    assert.equal(structured.report.sentAgain, true, ending);
    assert.ok(o.w.events.some(([message, level]) => message === TERMINATED_KEPT(0) && level === ECLog.WARNING), ending);
    assert.equal(TERMINATED_KEPT(0), 'Order 0 was terminated by its data owner: the task is not sent again.');
    assert.equal(o.w.runner.getStatus(), ECStatus.ERROR);
    assert.ok(o.w.runner.getLastError().startsWith('Order 0 was terminated by its data owner: the hours it served are billed, at least one once it started'), o.w.runner.getLastError());
  }
});

test('a task sent again whose wallet does not cover the second request ends with the first attempt\'s sentence', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const token = w.chain.model(TOKEN);
  token.sends.faucet = () => true;
  w.result = (orderId) => {
    token.state.balances[WALLET.toLowerCase()] = 0n;
    return orderId === 0 ? { code: 40, text: '' } : { code: 0, text: 'ok' };
  };
  const error = await runOf(w, { options: { v2: { maxPricePerCuHourWei: 5n * 10n ** 18n }, retryDelayMs: 0 } });
  assert.ok(error.message.startsWith('Order 0, task code 40 (CAS_ATTESTATION_FAULT): '), error.message);
  assert.ok(error.message.includes(` ${RESENT_UNCOVERED} (`), error.message);
  assert.equal(w.pox.state.requests.length, 1);
});
