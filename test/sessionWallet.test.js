// The start of a suite-2 session and its output rows on EthernityCloudSession:
// the start of spec/session-rows.json suite2Session, verified under
// capability-record.json's trustedzone key and the order's proof key, and its
// two output rows, each used once its tag verifies at its position and the
// task wallet signed its digest. A start that fails a test leaves every row
// unused and refuses inputs; a row that fails is not used. The chain is a
// stand-in (test/helpers/sessionChain.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { sessionChain, sessionOn } from './helpers/sessionChain.js';
import { hexToBytes } from '../suite2Crypto.js';
import { SessionError } from '../session.js';

const fixtures = (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  return { sr, keyPem: specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem };
};

const started = async (sr, keyPem, attestation = sr.suite2Session.start.attestation) => {
  const chain = sessionChain({ orderId: sr.orderId, pox: sr.pox, taskWallet: sr.session.taskWallet, attestation });
  chain.start();
  const { session, events } = await sessionOn(chain, { orderId: sr.orderId, pox: sr.pox, keyPem, challenge: sr.suite2Session.challenge });
  return { chain, session, events };
};

test('the start of suite2Session is verified and its output rows are delivered with their ack, status and code', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, keyPem } = f;
  const { chain, session } = await started(sr, keyPem);
  for (const o of sr.suite2Session.outputs) chain.output(hexToBytes(o.row), o.signature);
  const got = await session.pollOutputs();
  assert.equal(session.start.taskWallet, sr.session.taskWallet);
  assert.deepEqual(got.map((m) => [m.seq, m.ack, m.status, m.code]), sr.suite2Session.outputs.map((o) => [o.position, o.ack, o.status, o.code]));
  assert.deepEqual(await session.pollOutputs(), [], 'a row is delivered once');
});

test('a start that fails a test of suite2Starts.refused leaves every row unused and refuses inputs', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, keyPem } = f;
  for (const c of sr.suite2Starts.refused) {
    const { chain, session } = await started(sr, keyPem, c.attestation);
    for (const o of sr.suite2Session.outputs) chain.output(hexToBytes(o.row), o.signature);
    assert.deepEqual(await session.pollOutputs(), [], c.name);
    assert.equal(session.startRefusal, c.expected.why, c.name);
    await assert.rejects(session.sendInput('x'), (e) => e instanceof SessionError && e.message.includes(c.expected.why), c.name);
  }
});

test('an output row not signed by the task wallet, or failing its tag, is not used', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, keyPem } = f;
  const { chain, session, events } = await started(sr, keyPem);
  const [first, second] = sr.suite2Session.outputs;
  const other = new ethers.Wallet(ethers.id('another task wallet'));
  chain.output(hexToBytes(first.row), await other.signMessage(ethers.getBytes(first.digest)));
  chain.output(hexToBytes(first.row), second.signature);
  assert.deepEqual(await session.pollOutputs(), []);
  assert.match(events.join('\n'), /output 0: not signed by the task wallet/);
  assert.match(events.join('\n'), /output 1: the row fails its tag test/);
});

test('rows before the start are not read; the start is read once it lands', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, keyPem } = f;
  const chain = sessionChain({ orderId: sr.orderId, pox: sr.pox, taskWallet: sr.session.taskWallet, attestation: sr.suite2Session.start.attestation });
  const { session } = await sessionOn(chain, { orderId: sr.orderId, pox: sr.pox, keyPem, challenge: sr.suite2Session.challenge });
  assert.deepEqual(await session.pollOutputs(), []);
  assert.equal(session.start, null);
  chain.start();
  chain.output(hexToBytes(sr.suite2Session.outputs[0].row), sr.suite2Session.outputs[0].signature);
  assert.equal((await session.pollOutputs()).length, 1);
});
