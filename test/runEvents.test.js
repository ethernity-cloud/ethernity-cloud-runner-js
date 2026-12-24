// A run's events, as a listener of the runner's (addEventListener) records
// them, over the stand-in chain with the release's contracts (flowWorld.js)
// whose node posts each order's result, and over a stand-in of the local test
// API: a run begins from ECStatus.DEFAULT and ECEvent.INIT, with the result,
// the task code and the typed view of the run before emptied, and a run of
// run() ends with one end event, the last, once its result is kept;
// runSession() and attachTask() begin as a run does and dispatch no end
// event. The log, its level and the storage stand across runs.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import EthernityCloudRunner, { MONEY_BACK } from '../runner.js';
import { ECEvent, ECLog, ECStatus } from '../enums.js';
import { sha256 } from '../crypto.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { SECURELOCK } from './helpers/runnerWorld.js';
import { CAT } from './helpers/kubo.js';
import { CODE, OPTIONS, RESOURCES, runOf, worldOrSkip } from './helpers/flowWorld.js';

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

const END_STATUSES = [ECStatus.SUCCESS, ECStatus.ERROR];

// The events `runner` dispatches from now on, each { type, message, status,
// progress, held }, held what the runner gives of its last result when the
// event fires (getResult()'s promise, getResultTaskCode(),
// getStructuredResult()).
const listen = (runner) => {
  const seen = [];
  for (const status of Object.values(ECStatus)) {
    runner.addEventListener(status, (event) => seen.push({
      type: event.type, ...event.detail, held: { result: runner.getResult(), code: runner.getResultTaskCode(), view: runner.getStructuredResult() }
    }));
  }
  return seen;
};

// A stand-in of the local test API answering each task `taskCode`,
// `taskCodeName` and `result`.
const localApi = (taskCode, taskCodeName, result) => {
  globalThis.fetch = async (url) => {
    const payload = url.endsWith('/v1/health') ? { backend: [] } : { task_code: taskCode, task_code_name: taskCodeName, result, checksum: sha256(result) };
    return { ok: true, json: async () => payload };
  };
};

test('two runs on one runner: every event of the second before its end is named ECStatus.DEFAULT, the first with ECEvent.INIT', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  assert.equal(await runOf(w), null);
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
  const seen = listen(w.runner);
  assert.equal(await runOf(w), null);
  const [last] = seen.slice(-1);
  const before = seen.slice(0, -1);
  assert.ok(before.length > 0);
  assert.ok(before.every((event) => event.type === ECStatus.DEFAULT), before.find((event) => event.type !== ECStatus.DEFAULT)?.message);
  assert.equal(before[0].progress, ECEvent.INIT);
  assert.equal(last.type, ECStatus.SUCCESS);
});

test('a run to task code 0 ends with one event named ECStatus.SUCCESS, the last, the result kept when it fires', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.result = { code: 0, text: 'the text' };
  const seen = listen(w.runner);
  assert.equal(await runOf(w), null);
  const ends = seen.filter((event) => END_STATUSES.includes(event.type));
  assert.equal(ends.length, 1);
  assert.equal(ends[0], seen[seen.length - 1]);
  assert.equal(ends[0].type, ECStatus.SUCCESS);
  assert.equal(ends[0].message, `Task completed successfully. ${MONEY_BACK}`);
  assert.equal(await ends[0].held.result, 'the text');
  assert.deepEqual(ends[0].held.code, { code: 0, name: 'SUCCESS' });
  assert.equal(ends[0].held.view.data, 'the text');
});

test('a run to task code 4 ends with one event named ECStatus.ERROR, whose message begins with getLastError()', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.result = { code: 4, text: 'BASE_EXCEPTION: boom' };
  const seen = listen(w.runner);
  assert.equal(await runOf(w), null);
  const ends = seen.filter((event) => END_STATUSES.includes(event.type));
  assert.equal(ends.length, 1);
  assert.equal(ends[0], seen[seen.length - 1]);
  assert.equal(ends[0].type, ECStatus.ERROR);
  assert.ok(ends[0].message.startsWith(w.runner.getLastError()));
  assert.equal(ends[0].message, `${w.runner.getLastError()} ${MONEY_BACK}`);
  assert.deepEqual(ends[0].held.code, { code: 4, name: 'BASE_EXCEPTION' });
  const log = w.runner.getLog();
  assert.ok(log.some((line) => line.startsWith('[ERROR] ') && line.endsWith(` ${w.runner.getLastError()}`)));
  assert.ok(log.some((line) => line.startsWith('[WARNING] ') && line.endsWith(` ${MONEY_BACK}`)));
});

test('a run that throws before its request ends with one event named ECStatus.ERROR', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const seen = listen(w.runner);
  const error = await runOf(w, { code: new Uint8Array([1]) });
  assert.ok(error instanceof TypeError);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].type, ECStatus.ERROR);
  assert.equal(seen[0].message, error.message);
});

test('LOCAL mode ends with one event at each of its two ends, and a second run begins from ECStatus.DEFAULT', async () => {
  const runner = new EthernityCloudRunner('LOCAL');
  const seen = listen(runner);
  localApi(0, 'SUCCESS', 'ok');
  await runner.run(null, 'demo', 'f()');
  assert.deepEqual(seen.map((event) => event.type), [ECStatus.DEFAULT, ECStatus.DEFAULT, ECStatus.SUCCESS]);
  assert.equal(seen[2].message, 'Task completed successfully (LOCAL mode).');
  seen.length = 0;
  localApi(4, 'BASE_EXCEPTION', 'BASE_EXCEPTION: boom');
  await runner.run(null, 'demo', 'f()');
  assert.deepEqual(seen.map((event) => event.type), [ECStatus.DEFAULT, ECStatus.DEFAULT, ECStatus.ERROR]);
  assert.equal(seen[0].progress, ECEvent.INIT);
  assert.equal(seen[0].held.code, null);
  assert.ok(!seen[2].message.includes(MONEY_BACK));
});

test('runSession after a run begins from ECStatus.DEFAULT and keeps no result', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  assert.equal(await runOf(w), null);
  // The session's order has no start yet: its handle reads no row.
  w.pox.views.sessionOf = () => [ethers.ZeroAddress, 0, 0, 0, 0, 0, 0, 0, 0, 0, ethers.ZeroHash, ethers.ZeroHash, ethers.ZeroAddress, ethers.ZeroAddress];
  const seen = listen(w.runner);
  await w.runner.runSession(RESOURCES, SECURELOCK, CODE, '', null, OPTIONS);
  assert.ok(seen.length > 0);
  assert.ok(seen.every((event) => event.type === ECStatus.DEFAULT));
  assert.equal(seen[0].progress, ECEvent.INIT);
  assert.equal(await w.runner.getResult(), null);
  assert.equal(w.runner.getResultTaskCode(), null);
  assert.equal(w.runner.getStructuredResult(), null);
});

test('a second run that throws before a result leaves no result of the first, and keeps its log, its log level and its storage', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  w.runner.setLogLevel(ECLog.DEBUG);
  const { storage } = w.runner;
  assert.equal(await runOf(w), null);
  assert.equal(await w.runner.getResult(), 'ok');
  const log = [...w.runner.getLog()];
  assert.ok(await runOf(w, { code: new Uint8Array([1]) }));
  assert.equal(await w.runner.getResult(), null);
  assert.equal(w.runner.getResultTaskCode(), null);
  assert.equal(w.runner.getStructuredResult(), null);
  assert.deepEqual(w.runner.getLog().slice(0, log.length), log);
  assert.ok(w.runner.getLog().length > log.length);
  assert.equal(w.runner.logLevel, ECLog.DEBUG);
  assert.equal(w.runner.storage, storage);
});

test('attachTask after a run begins from ECStatus.DEFAULT, dispatches no end event and keeps no result', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  assert.equal(await runOf(w), null);
  for (const [cid, content] of w.kubo.files()) w.kubo.serve(CAT, cid, content);
  const seen = listen(w.runner);
  const answer = await w.runner.attachTask(0);
  assert.equal(answer.resultValue, 'ok');
  assert.ok(seen.length > 0);
  assert.ok(seen.every((event) => event.type === ECStatus.DEFAULT));
  assert.equal(seen[0].progress, ECEvent.INIT);
  assert.equal(await w.runner.getResult(), null);
  assert.equal(w.runner.getResultTaskCode(), null);
  assert.equal(w.runner.getStructuredResult(), null);
});
