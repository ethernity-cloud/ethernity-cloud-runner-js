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
import { NO_INPUT_ACK, sessionWorld } from './helpers/sessionWorld.js';
import { sealOutput } from './helpers/resultStandIn.js';
import { cidPointer, unixfsCid } from '../ipfs.js';
import { hexToBytes, utf8Bytes } from '../suite2Crypto.js';
import { PROGRAM_ENDED_TEXT, ROWS_USED, SessionError } from '../session.js';
import { WAIT_ANSWERS } from '../runner.js';
import { ECError, ECLog } from '../enums.js';

// A started session of suite2Session's start, admitting `admitted` rows in
// each direction.
const started = async (t, settings = {}) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const w = await sessionWorld(t, { sr, keyPem, ...settings });
  w.start();
  w.mine();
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

test('a session output whose text begins with U+FEFF is given with it, as the row\'s digest covers it', async (t) => {
  const w = await started(t);
  if (!w) return;
  const text = '\ufeffan answer that begins with a byte order mark';
  const object = await sealOutput(utf8Bytes(text), w.record.seed, w.sr.orderId, 0, w.sr.chainId, w.sr.pox);
  const cid = unixfsCid(object);
  w.serve(cid, object);
  w.output(await w.row(0, { ack: NO_INPUT_ACK, sha256: await w.digest(0, text), digest: cidPointer(cid).digest }));
  w.mine();
  const [output] = await w.session.pollOutputs();
  assert.equal(output.why, null);
  assert.equal(output.data, text);
  assert.equal(output.data.codePointAt(0), 0xfeff);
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

test('the runner\'s close() ends a session\'s wait with ECError.CLOSED', async (t) => {
  const w = await started(t);
  if (!w) return;
  const at = w.clock.now() + 30;
  w.clock.waits.push((now) => { if (now >= at) w.runner.close(); });
  await assert.rejects(w.session.awaitOutput(w.handle(0), 600), (e) => e.code === ECError.CLOSED);
  assert.ok(w.clock.now() >= at);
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
  ended.output(await ended.row(0, { ack: NO_INPUT_ACK, status: 'error', code: 4, sha256: await ended.digest(0, PROGRAM_ENDED_TEXT) }));
  ended.mine();
  assert.deepEqual((await reasonOf(ended, ended.handle(0))).slice(0, 2), ['program-ended', 4]);
});

test('the notice of a program that ended before its session opened is told by the output row\'s digest of its text at the row\'s position (output-seal.json notices.programEnded)', async (t) => {
  const os = specOrSkip(t, 'output-seal.json');
  const w = await started(t);
  if (!os || !w) return;
  assert.equal(PROGRAM_ENDED_TEXT, os.notices.programEnded.text);
  for (const { position, digest } of os.notices.programEnded.vectors) {
    assert.equal(ethers.hexlify(await w.digest(position, PROGRAM_ENDED_TEXT)), digest, String(position));
  }
  const ended = await started(t);
  ended.output(await ended.row(0, { ack: NO_INPUT_ACK, status: 'error', code: 4, sha256: await ended.digest(0, PROGRAM_ENDED_TEXT) }));
  ended.mine();
  const [notice] = await ended.session.pollOutputs();
  assert.deepEqual([notice.position, notice.name, notice.code], [0, 'program-ended', 4]);
  await assert.rejects(ended.session.awaitOutput(ended.handle(0), 60), (e) => e instanceof SessionError && e.reason === 'program-ended' && e.code === 4);
  // The digest made for position 0 in a row at position 1, its tag made for
  // position 1, and the SHA-256 of the text: no notice, each named by its
  // code, and the wait for an answer goes on.
  for (const [position, sha256] of [[1, await w.digest(0, PROGRAM_ENDED_TEXT)], [0, ethers.getBytes(ethers.sha256(ethers.toUtf8Bytes(PROGRAM_ENDED_TEXT)))]]) {
    const other = await started(t);
    if (position === 1) other.output(await other.row(0, { ack: 7n }));
    other.output(await other.row(position, { ack: NO_INPUT_ACK, status: 'error', code: 4, sha256 }));
    other.mine();
    const given = await other.session.pollOutputs();
    assert.deepEqual([given[position].position, given[position].name], [position, 'BASE_EXCEPTION'], String(position));
    assert.equal(await other.session.awaitOutput(other.handle(0), 30), null, String(position));
  }
});

test('a handle\'s reads that fail for 70 s tell WAIT_FAILING once and WAIT_ANSWERS at the first read that answers; reads that fail for 55 s tell neither', async (t) => {
  for (const seconds of [70, 55]) {
    const w = await started(t);
    if (!w) return;
    const id = w.sr.orderId;
    const sessionOf = w.pox.iface.getFunction('sessionOf').selector;
    const from = w.clock.now();
    const answer = w.chain.answer.bind(w.chain);
    w.chain.answer = (method, params, index) => {
      if (method === 'eth_call' && String(params[0].data).startsWith(sessionOf) && w.clock.now() < from + seconds) throw new Error('503 Service Unavailable');
      return answer(method, params, index);
    };
    for (let reads = 0; reads < 20; reads += 1) {
      await w.session.read();
      await w.clock.sleep(5);
    }
    const lines = w.events.filter(([message]) => message.startsWith(`The reads of session ${id} `));
    if (seconds === 70) {
      assert.equal(lines.length, 2);
      assert.match(lines[0][0], new RegExp(`^The reads of session ${id} have failed for 60 s with none answering \\(.+\\); they are made again\\.$`));
      assert.equal(lines[0][1], ECLog.WARNING);
      assert.deepEqual(lines[1], [WAIT_ANSWERS(`session ${id}`, 70), ECLog.WARNING]);
    } else {
      assert.deepEqual(lines, []);
    }
    assert.ok(w.session.state.block > 0);
  }
});
