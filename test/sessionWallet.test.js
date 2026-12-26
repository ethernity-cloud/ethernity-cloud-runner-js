// The start of a suite-2 session and its output rows on EthernityCloudSession:
// the start of spec/session-rows.json suite2Session, verified under
// capability-record.json's trustedzone key and the order's proof key, and
// the rows of output-seal.json, each used once its tag verifies at its
// position; no reader tests a row's signature. A start that fails a test
// leaves every row unused and refuses inputs; a row that fails is not used.
// The chain is the stand-in (test/helpers/sessionWorld.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { sessionWorld, texts } from './helpers/sessionWorld.js';
import { hexToBytes, utf8Bytes } from '../suite2Crypto.js';
import { SessionError } from '../session.js';

const fixtures = (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const os = specOrSkip(t, 'output-seal.json');
  const cb = specOrSkip(t, 'challenge-blob.json');
  return { sr, os, keyPem: specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem, seed: hexToBytes(cb.vectors.resultKey.seed) };
};

test('the start of suite2Session is verified and the rows of output-seal.json are delivered with their ack, status, code and text', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, os, keyPem, seed } = f;
  const w = await sessionWorld(t, { sr, keyPem, seed });
  w.start();
  const rows = os.vectors.rows.filter((r) => r.position <= 4);
  for (const r of rows) {
    w.output(hexToBytes(r.row.row), r.row.signature);
    if (r.storedObject) w.serve(r.pointer.cid, utf8Bytes(r.storedObject));
  }
  w.mine();
  const got = await w.session.pollOutputs();
  assert.equal(w.session.start.taskWallet.toLowerCase(), sr.session.taskWallet);
  assert.deepEqual(
    got.map((m) => [m.position, m.ack, m.rowAck, m.status, m.code, m.data, m.cid, m.block]),
    rows.map((r) => [r.position, r.ack === '18446744073709551615' ? -1 : Number(r.ack), r.ack, r.status, r.code, r.plaintext ?? null, r.storedObject ? r.pointer.cid : null, r.block])
  );
  assert.equal(got.find((m) => m.position === 4).name, 'handler-not-defined');
  for (const m of got) {
    assert.ok(Object.hasOwn(m, 'why') && m.why === null, `output ${m.position}`);
    assert.equal(JSON.parse(JSON.stringify(m)).why, null, `output ${m.position}`);
  }
  assert.deepEqual(await w.session.pollOutputs(), [], 'a row is delivered once');
});

test('a start that fails a test of suite2Starts.refused leaves every row unused and refuses inputs', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, keyPem } = f;
  for (const c of sr.suite2Starts.refused) {
    const w = await sessionWorld(t, { sr, keyPem });
    w.start(c.attestation);
    for (const o of sr.suite2Session.outputs) w.output(hexToBytes(o.row), o.signature);
    w.mine();
    assert.deepEqual(await w.session.pollOutputs(), [], c.name);
    assert.equal(w.session.startRefusal, c.expected.why, c.name);
    await assert.rejects(w.session.sendInput('x'), (e) => e instanceof SessionError && e.message.includes(c.expected.why), c.name);
  }
});

test('a row that fails its tag is not used; a row that carries commits is used', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, os, keyPem, seed } = f;
  const commitsHash = specOrSkip(t, 'session-commits.json').saves.cases[0].rows[0].commitsHash;
  const w = await sessionWorld(t, { sr, keyPem, seed });
  w.start();
  // output-seal.json's rows of positions 0 to 2, then its late row at its
  // position 3, signed by the task wallet with the fold of the commits it
  // carries (session-rows.json signature.digestRule), which the OutputRow log
  // does not hold; then the same row at position 4, where its tag fails.
  const late = os.vectors.rows.find((r) => r.name === 'late');
  const row = hexToBytes(late.row.row);
  const digest = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
    ['string', 'uint256', 'address', 'uint256', 'uint256', 'bytes32', 'bytes32'],
    ['PoxSessions.output', sr.chainId, sr.pox, sr.orderId, late.position, ethers.keccak256(row), commitsHash]
  ));
  for (const filler of os.vectors.rows.filter((r) => r.position < late.position)) {
    w.output(hexToBytes(filler.row.row), filler.row.signature);
    if (filler.storedObject) w.serve(filler.pointer.cid, utf8Bytes(filler.storedObject));
  }
  w.output(row, await new ethers.Wallet(sr.session.taskWalletPrivateKey).signMessage(ethers.getBytes(digest)));
  w.output(row, late.row.signature);
  w.mine();
  const got = await w.session.pollOutputs();
  assert.deepEqual(got.map((m) => [m.position, m.ack, m.status, m.code]), [[0, 0, 'ok', 0], [1, 0, 'ok', 0], [2, 1, 'error', 50], [3, 2, 'late', 0]]);
  assert.match(texts(w), /output 4: the row fails its tag test/);
});

test('rows before the start are not read; the start is read once it lands', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { sr, os, keyPem, seed } = f;
  const w = await sessionWorld(t, { sr, keyPem, seed });
  assert.deepEqual(await w.session.pollOutputs(), []);
  assert.equal(w.session.start, null);
  w.start();
  const first = os.vectors.rows[0];
  w.output(hexToBytes(first.row.row), first.row.signature);
  w.serve(first.pointer.cid, utf8Bytes(first.storedObject));
  w.mine();
  const got = await w.session.pollOutputs();
  assert.deepEqual(got.map((m) => [m.position, m.ack, m.status, m.code, m.cid, m.data]), [[0, 0, 'ok', 0, first.pointer.cid, first.plaintext]]);
});
