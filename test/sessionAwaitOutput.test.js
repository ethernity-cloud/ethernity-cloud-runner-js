// EthernityCloudSession.awaitOutput: the output answering one input, by the
// row's ack, however many outputs for other inputs arrive around it; a row
// that answers no input (ack 0xffffffffffffffff) is delivered with ack -1.
// The rows are output rows of version 2 tagged under the proof key of
// spec/session-rows.json suite2Session and signed by its task wallet; the
// chain is a stand-in (test/helpers/sessionChain.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { sessionChain, sessionOn } from './helpers/sessionChain.js';
import { beBytes, concatBytes } from '../suite2Crypto.js';
import { outputTagMessage, proofKey, tag } from '../proofTags.js';
import { NO_INPUT_ACK, outputDigest } from '../sessionRows.js';

// A session of suite2Session's start whose chain gains, through `answer`,
// an ok row answering input `ack` at the next position.
const sessionWith = async (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const chain = sessionChain({ orderId: sr.orderId, pox: sr.pox, taskWallet: sr.session.taskWallet, attestation: sr.suite2Session.start.attestation });
  chain.start();
  const { session } = await sessionOn(chain, { orderId: sr.orderId, pox: sr.pox, keyPem, challenge: sr.suite2Session.challenge });
  const key = await proofKey(sr.suite2Session.challenge);
  const wallet = new ethers.Wallet(sr.session.taskWalletPrivateKey);
  const order = { chainId: sr.chainId, pox: sr.pox, orderId: sr.orderId, taskWallet: sr.session.taskWallet };
  const answer = async (ack) => {
    const position = chain.state.outputPosition;
    const fields = concatBytes(Uint8Array.of(0x02), beBytes(ack, 8), Uint8Array.of(0), beBytes(0, 4), Uint8Array.of(2), new Uint8Array(64));
    const row = concatBytes(fields, await tag(key, outputTagMessage(order, position, fields)));
    chain.output(row, await wallet.signMessage(ethers.getBytes(outputDigest({ ...order, position, row }))));
  };
  return { session, answer };
};

test('the answer to the input is returned, not an earlier input\'s late answer', async (t) => {
  const s = await sessionWith(t);
  if (!s) return;
  const { session, answer } = s;
  await answer(7);
  await answer(8);
  await answer(9);
  const got = await session.awaitOutput(9, 1000, 10);
  assert.equal(got.ack, 9);
  assert.deepEqual(session.outputs.map((m) => m.ack), [7, 8, 9]);
});

test('an answer that arrived during an earlier wait is found without polling', async (t) => {
  const s = await sessionWith(t);
  if (!s) return;
  const { session, answer } = s;
  await answer(1);
  await answer(2);
  await session.awaitOutput(1, 1000, 10);
  session.pollOutputs = async () => { throw new Error('polled'); };
  assert.equal((await session.awaitOutput(2, 1000, 10)).ack, 2);
});

test('no answer within the timeout is null; a row answering no input has ack -1', async (t) => {
  const s = await sessionWith(t);
  if (!s) return;
  const { session, answer } = s;
  await answer(NO_INPUT_ACK);
  assert.equal(await session.awaitOutput(0, 50, 10), null);
  assert.deepEqual(session.outputs.map((m) => m.ack), [-1]);
});
