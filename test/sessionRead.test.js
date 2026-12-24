// Reading a suite-2 session on EthernityCloudSession: the rows of each
// direction walked back from the blocks sessionOf names, one query a block,
// taken only where their count and their fold are the state's; one read at
// a time; an answer matched by its input row's position and never by a seq
// (spec/session-rows.json suite2Outputs.answers); a row of status save gives
// no output; an answer that cannot come, by each reason. The chain is the
// stand-in (test/helpers/sessionWorld.js); time is its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { sessionWorld } from './helpers/sessionWorld.js';
import { beBytes, concatBytes, hexToBytes, utf8Bytes } from '../suite2Crypto.js';
import { outputTagMessage, proofKey, tag } from '../proofTags.js';
import { NO_INPUT_ACK, OUTPUT_STATUS } from '../sessionRows.js';
import { PROGRAM_ENDED_TEXT, ROWS_USED, SessionError } from '../session.js';

const STATUS = Object.fromEntries(Object.entries(OUTPUT_STATUS).map(([n, name]) => [name, Number(n)]));

// A started session of suite2Session's start, admitting `admitted` rows in
// each direction, with `row(position, { ack, status, code, sha256 })`, an
// output row with no object tagged at its position.
const started = async (t, settings = {}) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const w = await sessionWorld(t, { sr, keyPem, ...settings });
  w.start();
  w.mine();
  const key = await proofKey(sr.suite2Session.challenge);
  const order = { chainId: sr.chainId, pox: sr.pox, orderId: sr.orderId, taskWallet: sr.session.taskWallet };
  w.row = async (position, { ack, status = 'ok', code = 0, sha256 = new Uint8Array(32) }) => {
    const fields = concatBytes(Uint8Array.of(0x02), beBytes(ack, 8), Uint8Array.of(STATUS[status]), beBytes(code, 4), Uint8Array.of(2), new Uint8Array(32), sha256, beBytes(1200 + position, 8));
    return concatBytes(fields, await tag(key, outputTagMessage(order, position, fields)));
  };
  w.handle = (position) => ({ orderId: sr.orderId, position });
  w.sr = sr;
  return w;
};

test('the session\'s end is the chain\'s: its placement and its request\'s hours', async (t) => {
  const w = await started(t, { hours: 2 });
  if (!w) return;
  assert.equal(w.session.end, w.placedAt + 2 * 3600);
});

test('an answer is matched by its input row\'s position, never by seq: suite2Outputs.answers.vectors', async (t) => {
  const w = await started(t);
  if (!w) return;
  const v = w.sr.suite2Outputs.answers.vectors;
  for (const r of v.rows) w.input(hexToBytes(r.row));
  for (const o of v.outputs) w.output(await w.row(o.position, { ack: BigInt(o.ack), status: o.status, code: o.code }));
  w.mine();
  for (const m of v.matched) {
    const answer = await w.session.awaitOutput(m.handle, 60);
    assert.equal(answer.position, m.output, JSON.stringify(m.handle));
  }
  assert.deepEqual(v.bySeq.inputPositions.map((p) => v.rows[p].seq), [v.bySeq.seq, v.bySeq.seq]);
  const answers = await Promise.all(v.bySeq.inputPositions.map((p) => w.session.awaitOutput(w.handle(p), 60)));
  assert.deepEqual(answers.map((a) => a.position), v.bySeq.inputPositions, 'two inputs of one seq, two answers');
  assert.deepEqual(w.session.inputRows.map((r) => r.position), v.rows.map((r) => r.position));
});

test('a row whose ack is 0xffffffffffffffff is given with ack -1 and answers no input: answers.vectors.noInput', async (t) => {
  const w = await started(t);
  if (!w) return;
  const { noInput } = w.sr.suite2Outputs.answers.vectors;
  assert.equal(BigInt(noInput.ack), NO_INPUT_ACK);
  w.output(await w.row(0, { ack: NO_INPUT_ACK, status: 'error', code: 5 }));
  w.mine();
  const [given] = await w.session.pollOutputs();
  assert.deepEqual([given.ack, given.rowAck, given.name], [-1, noInput.ack, 'handler-not-defined']);
  assert.equal(await w.session.awaitOutput(w.handle(0), 20), null);
});

test('two rows in one block are read with one query of that block', async (t) => {
  const w = await started(t);
  if (!w) return;
  assert.deepEqual(await w.session.pollOutputs(), [], 'the start is read');
  w.output(await w.row(0, { ack: 0n }));
  w.output(await w.row(1, { ack: 1n }));
  w.mine();
  const before = w.chain.served.filter(([method]) => method === 'eth_getLogs').length;
  const got = await w.session.pollOutputs();
  assert.deepEqual(got.map((m) => [m.position, m.ack]), [[0, 0], [1, 1]]);
  assert.equal(w.chain.served.filter(([method]) => method === 'eth_getLogs').length - before, 1);
});

test('the rows are walked back by previousBlock, one query a block, and never read as a range', async (t) => {
  const w = await started(t);
  if (!w) return;
  assert.deepEqual(await w.session.pollOutputs(), [], 'the start is read');
  for (let p = 0; p < 3; p += 1) {
    w.output(await w.row(p, { ack: BigInt(p) }));
    w.mine();
  }
  const queries = [];
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    if (method === 'eth_getLogs') queries.push([params[0].fromBlock, params[0].toBlock]);
    return answer(method, params, index);
  };
  const got = await w.session.pollOutputs();
  assert.deepEqual(got.map((m) => m.position), [0, 1, 2]);
  assert.ok(queries.every(([from, to]) => from === to), 'each query names one block');
  assert.equal(queries.length, 3);
});

test('a replica that answers no log, one that holds a row back, and a count that falls lose no row', async (t) => {
  const w = await started(t);
  if (!w) return;
  w.output(await w.row(0, { ack: 0n }));
  w.output(await w.row(1, { ack: 1n }));
  w.mine();
  w.chain.route = (method) => (method === 'eth_getLogs' ? 1 : 0);
  w.chain.replicas[1].emptyLogs = true;
  assert.deepEqual(await w.session.pollOutputs(), [], 'a replica that answers no log');
  w.chain.replicas[1].emptyLogs = false;
  w.chain.replicas[1].logsOf = (logs) => logs.slice(1);
  assert.deepEqual(await w.session.pollOutputs(), [], 'a replica that holds the row of position 0 back');
  w.chain.replicas[1].logsOf = (logs) => logs.slice(0, 1);
  assert.deepEqual(await w.session.pollOutputs(), [], 'a replica that holds the row of position 1 back');
  w.chain.replicas[1].logsOf = null;
  assert.deepEqual((await w.session.pollOutputs()).map((m) => m.position), [0, 1]);
  w.output(await w.row(2, { ack: 2n }));
  w.mine();
  assert.deepEqual((await w.session.pollOutputs()).map((m) => m.position), [2]);
  const held = w.session.state;
  w.output(await w.row(3, { ack: 3n }));
  w.mine();
  w.chain.route = () => 1;
  w.chain.replicas[1].lag = 2;
  assert.deepEqual(await w.session.pollOutputs(), [], 'a replica behind answers a lower count');
  assert.equal(w.session.state, held, 'its state is passed over');
  assert.equal(w.session.outputRows.length, 3);
  w.chain.replicas[1].lag = 0;
  assert.deepEqual((await w.session.pollOutputs()).map((m) => m.position), [3]);
});

test('two polls at once each give what is new, and every position is given once', async (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  const os = specOrSkip(t, 'output-seal.json');
  if (!sr || !os) return;
  const seed = hexToBytes(specOrSkip(t, 'challenge-blob.json').vectors.resultKey.seed);
  const w = await started(t, { seed });
  const rows = os.vectors.rows.filter((r) => r.position <= 2);
  for (const r of rows) w.output(hexToBytes(r.row.row), r.row.signature);
  for (const r of rows.slice(1)) w.serve(r.pointer.cid, utf8Bytes(r.storedObject));
  w.mine();
  const delivered = [];
  const stop = w.session.onOutput((output) => delivered.push(output.position));
  const awaited = w.session.awaitOutput(w.handle(1), 600);
  const [a, b] = await Promise.all([w.session.pollOutputs(), w.session.pollOutputs()]);
  assert.deepEqual([...a, ...b], [], 'the object of position 0 is not served yet');
  w.serve(rows[0].pointer.cid, utf8Bytes(rows[0].storedObject));
  const answer = await awaited;
  assert.equal(answer.position, 2);
  for (let i = 0; i < 4 && delivered.length < 3; i += 1) await w.clock.sleep(5);
  stop();
  assert.deepEqual(delivered, [0, 1, 2]);
});

test('a row of status save between two answers gives no output and answers nothing', async (t) => {
  const w = await started(t);
  if (!w) return;
  w.output(await w.row(0, { ack: 0n }));
  w.output(await w.row(1, { ack: NO_INPUT_ACK, status: 'save', sha256: ethers.getBytes(ethers.id('the commits object')) }));
  w.output(await w.row(2, { ack: 1n }));
  w.mine();
  assert.deepEqual((await w.session.pollOutputs()).map((m) => [m.position, m.ack]), [[0, 0], [2, 1]]);
  assert.equal((await w.session.awaitOutput(w.handle(1), 60)).position, 2);
});

test('an answer that cannot come ends the wait by its reason, read at one block', async (t) => {
  const reasonOf = async (w, handle) => {
    try {
      await w.session.awaitOutput(handle, 600);
    } catch (error) {
      assert.ok(error instanceof SessionError, error.message);
      return [error.reason, error.code, error.message];
    }
    return null;
  };

  const used = await started(t, { admitted: 2 });
  if (!used) return;
  used.output(await used.row(0, { ack: 7n }));
  used.output(await used.row(1, { ack: 8n }));
  used.mine();
  const [reason, , text] = await reasonOf(used, used.handle(0));
  assert.equal(reason, 'rows-used');
  assert.ok(text.includes(ROWS_USED));

  const terminated = await started(t);
  terminated.output(await terminated.row(0, { ack: 7n }));
  terminated.terminate();
  terminated.mine();
  assert.equal((await reasonOf(terminated, terminated.handle(0)))[0], 'terminated');

  const closed = await started(t);
  closed.output(await closed.row(0, { ack: 7n }));
  closed.result(utf8Bytes('v3:the stored result'));
  closed.mine();
  assert.equal((await reasonOf(closed, closed.handle(0)))[0], 'closed');

  const ended = await started(t);
  ended.output(await ended.row(0, { ack: NO_INPUT_ACK, status: 'error', code: 4, sha256: ethers.getBytes(ethers.sha256(ethers.toUtf8Bytes(PROGRAM_ENDED_TEXT))) }));
  ended.mine();
  assert.deepEqual((await reasonOf(ended, ended.handle(0))).slice(0, 2), ['program-ended', 4]);
});
