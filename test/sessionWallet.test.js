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

test('the start of suite2Session is verified and the rows of output-seal.json are delivered with their ack, status, code and text', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, keyPem } = f;
  const os = specOrSkip(t, 'output-seal.json');
  const cb = specOrSkip(t, 'challenge-blob.json');
  const chain = sessionChain({ orderId: sr.orderId, pox: sr.pox, taskWallet: sr.session.taskWallet, attestation: sr.suite2Session.start.attestation });
  chain.start();
  const { session } = await sessionOn(chain, { orderId: sr.orderId, pox: sr.pox, keyPem, challenge: sr.suite2Session.challenge, seed: hexToBytes(cb.vectors.resultKey.seed) });
  const rows = os.vectors.rows.filter((r) => r.position <= 4);
  for (const r of rows) {
    chain.output(hexToBytes(r.row.row), r.row.signature);
    if (r.storedObject) chain.objects[r.pointer.cid] = new TextEncoder().encode(r.storedObject);
  }
  const got = await session.pollOutputs();
  assert.equal(session.start.taskWallet, sr.session.taskWallet);
  assert.deepEqual(
    got.map((m) => [m.seq, m.ack, m.status, m.code, m.data, m.cid]),
    rows.map((r) => [r.position, r.ack === '18446744073709551615' ? -1 : Number(r.ack), r.status, r.code, r.plaintext ?? null, r.storedObject ? r.pointer.cid : null])
  );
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

test('a row that fails its tag is not used; a row that carries commits is used', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, keyPem } = f;
  const commitsHash = specOrSkip(t, 'session-commits.json').saves.cases[0].rows[0].commitsHash;
  const { chain, session, events } = await started(sr, keyPem);
  // suite2Session's row of position 1, an error row of code 50 with no
  // object, signed by the task wallet with the fold of the commits it carries
  // (session-rows.json signature.digestRule), which the OutputRow log does
  // not hold; then the same row at position 2, where its tag fails.
  const second = sr.suite2Session.outputs[1];
  const row = hexToBytes(second.row);
  const digest = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
    ['string', 'uint256', 'address', 'uint256', 'uint256', 'bytes32', 'bytes32'],
    ['PoxSessions.output', sr.chainId, sr.pox, sr.orderId, 1, ethers.keccak256(row), commitsHash]
  ));
  chain.state.outputPosition = 1;
  chain.output(row, await new ethers.Wallet(sr.session.taskWalletPrivateKey).signMessage(ethers.getBytes(digest)));
  chain.output(row, second.signature);
  const got = await session.pollOutputs();
  assert.deepEqual(got.map((m) => [m.seq, m.ack, m.status, m.code, m.name]), [[1, 1, 'error', 50, 'input-malformed']]);
  assert.match(events.join('\n'), /output 2: the row fails its tag test/);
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
  // suite2Session's row of position 1, an error row of code 50 with no object.
  chain.state.outputPosition = 1;
  chain.output(hexToBytes(sr.suite2Session.outputs[1].row), sr.suite2Session.outputs[1].signature);
  const got = await session.pollOutputs();
  assert.deepEqual(got.map((m) => [m.seq, m.ack, m.status, m.code, m.cid, m.data]), [[1, 1, 'error', 50, null, null]]);
});
