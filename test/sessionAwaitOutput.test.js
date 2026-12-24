// EthernityCloudSession.awaitOutput: the output answering one input's handle,
// by the row's ack, however many outputs for other inputs arrive around it; a
// row that answers no input (ack 0xffffffffffffffff) is given with ack -1
// and answers no handle; a time-out of the caller's, counted on the chain's
// time, answers null. The rows are output rows of version 2 tagged under the
// proof key of spec/session-rows.json suite2Session; the chain is the
// stand-in (test/helpers/sessionWorld.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import { NO_INPUT_ACK, sessionWorld } from './helpers/sessionWorld.js';
import { beBytes, concatBytes } from '../suite2Crypto.js';
import { outputTagMessage, proofKey, tag } from '../proofTags.js';

// A session of suite2Session's start whose chain gains, through `answer`, an
// ok row with no object answering input `ack` at the next position.
const sessionWith = async (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const w = await sessionWorld(t, { sr, keyPem });
  w.start();
  w.mine();
  const key = await proofKey(sr.suite2Session.challenge);
  const order = { chainId: sr.chainId, pox: sr.pox, orderId: sr.orderId, taskWallet: sr.session.taskWallet };
  let position = 0;
  const answer = async (ack) => {
    const fields = concatBytes(Uint8Array.of(0x02), beBytes(ack, 8), Uint8Array.of(0), beBytes(0, 4), Uint8Array.of(2), new Uint8Array(64), beBytes(1200 + position, 8));
    w.output(concatBytes(fields, await tag(key, outputTagMessage(order, position, fields))));
    position += 1;
  };
  return { w, session: w.session, answer, handle: (p) => ({ orderId: sr.orderId, position: p }) };
};

test('the answer to the input is returned, not an earlier input\'s late answer', async (t) => {
  const s = await sessionWith(t);
  if (!s) return;
  const { session, answer, handle } = s;
  await answer(7);
  await answer(8);
  await answer(9);
  const got = await session.awaitOutput(handle(9), 60);
  assert.equal(got.ack, 9);
  assert.equal(got.position, 2);
  assert.deepEqual(session.outputs.map((m) => m.ack), [7, 8, 9]);
});

test('an answer that arrived during an earlier wait is found without reading', async (t) => {
  const s = await sessionWith(t);
  if (!s) return;
  const { session, answer, handle } = s;
  await answer(1);
  await answer(2);
  await session.awaitOutput(handle(1), 60);
  session.read = async () => { throw new Error('read'); };
  assert.equal((await session.awaitOutput(handle(2), 60)).ack, 2);
});

test('no answer within the time-out of chain time is null; a row answering no input has ack -1', async (t) => {
  const s = await sessionWith(t);
  if (!s) return;
  const { w, session, answer, handle } = s;
  await answer(NO_INPUT_ACK);
  const from = w.clock.now();
  assert.equal(await session.awaitOutput(handle(0), 50), null);
  assert.ok(w.clock.now() - from >= 50, 'the time-out is the chain\'s');
  assert.deepEqual(session.outputs.map((m) => [m.ack, m.rowAck]), [[-1, NO_INPUT_ACK.toString()]]);
});

test('waitOutputs gives the new outputs once it holds the count asked, else what it holds at its time-out of chain time', async (t) => {
  const s = await sessionWith(t);
  if (!s) return;
  const { w, session, answer } = s;
  await answer(1);
  await answer(2);
  assert.deepEqual((await session.waitOutputs(2, 60)).map((m) => m.ack), [1, 2]);
  await answer(3);
  const from = w.clock.now();
  assert.deepEqual((await session.waitOutputs(2, 50)).map((m) => m.ack), [3]);
  assert.ok(w.clock.now() - from >= 50, 'the time-out is the chain\'s');
});

test('remainingSeconds is the chain\'s seconds to the order\'s end at the block of a read, and 0 past it', async (t) => {
  const s = await sessionWith(t);
  if (!s) return;
  const { w, session } = s;
  const left = await session.remainingSeconds();
  assert.equal(left, session.end - session.state.timestamp);
  assert.ok(left > 0 && left <= 3600, `${left}`);
  w.mine(session.end - w.clock.now() + 10);
  assert.equal(await session.remainingSeconds(), 0);
});

test('a handle is the order and the position of an input row', async (t) => {
  const s = await sessionWith(t);
  if (!s) return;
  const { session } = s;
  for (const bad of [0, null, { orderId: 8, position: 0 }, { orderId: 7, position: -1 }, { orderId: 7, position: 1.5 }]) {
    await assert.rejects(session.awaitOutput(bad, 10), TypeError, JSON.stringify(bad));
  }
});
