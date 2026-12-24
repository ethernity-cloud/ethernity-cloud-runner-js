// The end of a run whose order its data owner terminated (task code 43, the
// row terminated), over the stand-in chain with the release's contracts
// (flowWorld.js) whose node posts the order's result: the run ends in ERROR
// with the sentence of a termination, the hours billed the reader's
// settlementOf answers where that read answers, and settlement(<n>); every
// other failing code keeps the sentence of a failure in the enclave.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { ECLog, ECStatus } from '../enums.js';
import { READER_ABI } from '../contract/abi/poxAbi.js';
import { TERMINATED_END, TERMINATED_HOURS } from '../runner.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { NAMED } from './helpers/runnerWorld.js';
import { runOf, worldOrSkip } from './helpers/flowWorld.js';

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

const TERMINATED_TEXT = 'TERMINATED: the order was terminated by its data owner.';
const SETTLEMENT_OF = new ethers.Interface(READER_ABI).getFunction('settlementOf').selector;

// A run whose node posts a result of `code` over `text`; the reader's
// settlementOf of order 0 bills 1 hour, and fails where `served` is false.
const ended = async (t, code, text, served = true) => {
  const w = await worldOrSkip(t);
  if (!w) return null;
  w.result = { code, text };
  w.reader.state.settlements[0] = [1, 10n ** 18n, 17n * 10n ** 16n, 0n, 0n, 0];
  w.chain.mine();
  if (!served) {
    const answer = w.chain.answer.bind(w.chain);
    w.chain.answer = (method, params, index) => {
      if (method === 'eth_call' && String(params[0].to).toLowerCase() === NAMED.reader.toLowerCase() && String(params[0].data).startsWith(SETTLEMENT_OF)) {
        throw new Error('503 Service Unavailable');
      }
      return answer(method, params, index);
    };
  }
  assert.equal(await runOf(w), null);
  return w;
};

test('a run whose order its data owner terminated ends with the sentence and the hours billed', async (t) => {
  const w = await ended(t, 43, TERMINATED_TEXT);
  if (!w) return;
  assert.equal(w.runner.getStatus(), ECStatus.ERROR);
  assert.equal(w.runner.getStructuredResult().report.row, 'terminated');
  const error = w.runner.getLastError();
  const block = Number(/at block (\d+) /.exec(error)[1]);
  assert.equal(error, TERMINATED_END(0, TERMINATED_HOURS(block, 1)));
  assert.equal(error, `Order 0 was terminated by its data owner: the hours it served are billed, at least one once it started; at block ${block} the reader's settlementOf answers hoursBilled 1. settlement(0) reads what the validators' verdict decides.`);
  assert.ok(!error.includes('failed in the enclave'));
  assert.ok(w.events.some(([message, level]) => message.startsWith(error) && level === ECLog.ERROR));
});

test('where the settlement is not read the sentence names no hours', async (t) => {
  const w = await ended(t, 43, TERMINATED_TEXT, false);
  if (!w) return;
  assert.equal(w.runner.getStatus(), ECStatus.ERROR);
  assert.equal(w.runner.getLastError(), TERMINATED_END(0, ''));
  assert.equal(w.runner.getLastError(), 'Order 0 was terminated by its data owner: the hours it served are billed, at least one once it started. settlement(0) reads what the validators\' verdict decides.');
  assert.ok(w.events.some(([message, level]) => message.startsWith('The settlement of order 0 was not read (') && level === ECLog.DEBUG));
});

test('another failing code keeps the sentence of a failure in the enclave', async (t) => {
  const w = await ended(t, 4, 'BASE_EXCEPTION: boom');
  if (!w) return;
  assert.equal(w.runner.getLastError(), 'The task failed in the enclave with BASE_EXCEPTION (4); the result holds its error report.');
});
