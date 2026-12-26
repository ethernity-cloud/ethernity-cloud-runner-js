// A session's ends on EthernityCloudSession: close() writes the close row
// through the runner's sender, or terminates the order where no place is
// left for it, and says what the order is paid for; terminate() says what a
// termination pays and terminates the order; a program that ended before
// its session opened ends awaitOutput and terminates the order; the result
// is read with the keys of the session's request, and its summary holds the
// output rows the result counts, the inputs no output answers and whether
// field 9 is the fold of the session's rows. The chain is the stand-in
// (test/helpers/sessionWorld.js); the node's result is the trustedzone's
// stand-in (resultStandIn.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { NO_INPUT_ACK, sessionWorld, texts } from './helpers/sessionWorld.js';
import { storedOf } from './helpers/resultStandIn.js';
import { OPTIONS, RESOURCES, CODE, worldOrSkip } from './helpers/flowWorld.js';
import { SECURELOCK, parameterSet } from './helpers/runnerWorld.js';
import { hexToBytes } from '../suite2Crypto.js';
import { closeRow } from '../sessionRows.js';
import { CLOSED_PAID, COUNTED, ON_ITS_WAY, PROGRAM_ENDED_TEXT, SessionError, TERMINATE_PAYS } from '../session.js';
import { TERMINATED } from '../runner.js';

// The session summaries of the two securelocks: the JavaScript one's
// compact, the Python one's with json's default spacing.
const JS_SUMMARY = '{"session":"v1","reason":"CLOSED","seen":2,"processed":2,"emitted":2,"unprocessed":[]}';
const PY_SUMMARY = '{"session": "v1", "reason": "CLOSED", "seen": 2, "processed": 2, "emitted": 2, "unprocessed": []}';

const fold = (head, row) => ethers.keccak256(ethers.concat([head, ethers.keccak256(row)]));

test('runner-terms.json rules.close bills a session\'s spot order by a paying verdict without a bound to the latest of its close row, its last output row and its result', (t) => {
  const terms = specOrSkip(t, 'runner-terms.json');
  if (!terms) return;
  for (const clause of [
    'is billed by a paying verdict without a bound',
    'to the latest of the block time of that row, the time of the session\'s last output row and the time of the order\'s result',
    'in whole hours rounded up, one hour at least and the booked hours at most',
    'one that holds a result, no close row and no termination is billed the same to the time of its result',
    'and no hours where its session never started',
    'one that holds no result, no close row and no termination is billed its booked hours',
    'one its data owner terminates is billed to its termination, whatever close row it holds'
  ]) {
    assert.ok(terms.rules.close.includes(clause), clause);
  }
});

// A started session of the vectors' start, its trustedzone's key set
// key-set.json's; `w.posts(settings)` makes the node post the order's result
// (storedOf's `settings`, field 9 the fold of the session's output rows
// where `head` is not given, field 10 their count where `outputs` is not)
// once `when(order)` holds of the PoX's order.
const closing = async (t, settings = {}) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const ks = specOrSkip(t, 'key-set.json');
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const keySet = { publicKey: hexToBytes(ks.vectors.images.trustedzone.publicKey), keyVersion: 1 };
  const w = await sessionWorld(t, { sr, keyPem, keySet, ...settings });
  w.start();
  w.mine();
  w.sr = sr;
  w.inputRows = () => w.chain.blocks.flatMap((b) => b.logs)
    .map((log) => { try { return w.pox.iface.parseLog(log); } catch (e) { return null; } })
    .filter((parsed) => parsed && parsed.name === 'InputRow').map((parsed) => ethers.hexlify(parsed.args.row));
  w.order = () => w.pox.state.orders[sr.orderId];
  w.posts = ({ when = (o) => o.sessionStatus === 2, ...result } = {}) => {
    let posted = false;
    w.clock.waits.push(() => {
      if (posted || !when(w.order())) return;
      posted = true;
      const rows = w.order().session;
      const outputRows = w.chain.blocks.flatMap((b) => b.logs)
        .map((log) => { try { return w.pox.iface.parseLog(log); } catch (e) { return null; } })
        .filter((parsed) => parsed && parsed.name === 'OutputRow').map((parsed) => parsed.args.row);
      const head = outputRows.reduce(fold, sr.suite2Session.start.startHead).slice(2);
      storedOf({ clientChallenge: sr.suite2Session.challenge, seed: new Uint8Array(32) }, sr.orderId, sr.chainId, sr.pox, {
        head, outputs: String(rows.outputs), status: '00', ...result
      }).then(({ stored, resultTxt, cid }) => {
        if (cid !== null) w.serve(cid, resultTxt);
        w.result(stored);
      });
    });
  };
  return w;
};

test('a session of two exchanges and its close: the close row, the hours it is paid for, and the summary of its result', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  const read = [];
  const orderResult = w.runner.orderResult.bind(w.runner);
  w.runner.orderResult = (record) => { read.push(record); return orderResult(record); };
  const first = await w.session.sendInput('one');
  w.output(await w.row(0, { ack: 0n }));
  const second = await w.session.sendInput('two');
  w.output(await w.row(1, { ack: 1n }));
  assert.equal((await w.session.awaitOutput(first, 60)).position, 0);
  assert.equal((await w.session.awaitOutput(second, 60)).position, 1);
  w.posts({ text: JS_SUMMARY });
  const summary = await w.session.close();
  assert.equal(w.inputRows()[2], ethers.hexlify(closeRow(w.sr.orderId)));
  assert.match(texts(w), new RegExp(CLOSED_PAID(w.sr.orderId, 2).replace(/[()]/g, '\\$&')));
  assert.equal(summary.success, true);
  assert.equal(summary.result, JS_SUMMARY);
  assert.deepEqual([summary.outputsCounted, summary.unanswered, summary.foldMatches], [2, [], true]);
  assert.deepEqual([summary.resultStates, summary.outputHead, summary.landedAt], [[], w.order().session.outputHead.slice(2), 0]);
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), summary);
  assert.equal(read.length, 1);
  assert.equal(read[0].orderId, w.sr.orderId, 'the result is read with the session\'s own record');
  assert.equal(read[0].challenge.cid, w.record.challenge.cid);
});

test('the summary of either securelock is the result\'s text as it stands', async (t) => {
  const w = await closing(t);
  if (!w) return;
  w.posts({ text: PY_SUMMARY });
  const summary = await w.session.close();
  assert.equal(summary.result, PY_SUMMARY);
  assert.deepEqual(JSON.parse(summary.result), JSON.parse(JS_SUMMARY));
});

test('with less than an hour of the order left the close says nothing of its hours, and nothing is sent to a session closed', async (t) => {
  const w = await closing(t);
  if (!w) return;
  w.mine(w.session.end - 3000 - w.clock.now());
  assert.equal(await w.session.close(false), null);
  assert.doesNotMatch(texts(w), /Closed by its close row/);
  assert.equal(w.inputRows().length, 1);
  assert.equal(await w.session.close(false), null);
  assert.equal(w.inputRows().length, 1, 'no second close row');
  assert.match(texts(w), /takes no close row \(its status is 2\): nothing was sent/);
});

test('a session that uses its rows up is terminated by its close, and its result counts the answers that reached the chain', async (t) => {
  const w = await closing(t, { admitted: 2 });
  if (!w) return;
  const v = w.sr.suite2Outputs.answers.vectors;
  w.input(hexToBytes(v.rows[0].row));
  w.input(hexToBytes(v.rows[1].row));
  w.output(await w.row(0, { ack: 0n }));
  w.mine();
  w.posts({ when: (o) => Boolean(o.terminatedAt), code: 43, text: '' });
  const summary = await w.session.close();
  assert.equal(w.inputRows().length, 2, 'no close row');
  assert.ok(w.order().terminatedAt);
  assert.match(texts(w), /leave no place for the close row, and the order is terminated/);
  assert.ok(texts(w).includes(TERMINATED(w.sr.orderId)));
  assert.deepEqual([summary.resultTaskCodeInt, summary.outputsCounted], [43, 1]);
  assert.deepEqual(summary.unanswered, [{ orderId: w.sr.orderId, position: 1 }]);
  assert.ok(texts(w).includes(COUNTED(1)));
});

// The block time of the input row of position `position` of `w`'s order.
const landedAt = (w, position = 0) => {
  for (const block of w.chain.blocks) {
    for (const log of block.logs) {
      let parsed = null;
      try {
        parsed = w.pox.iface.parseLog(log);
      } catch (e) {
        parsed = null;
      }
      if (parsed && parsed.name === 'InputRow' && Number(parsed.args.position) === position) return block.timestamp;
    }
  }
  return null;
};

// terminate() of `w`'s session, the node posting the order's result once it
// is terminated: { summary, open, head }, open the lowest open input the
// handle read (_openInput) and head the time of the head it read it at.
const terminated = async (w) => {
  const openInput = w.session._openInput.bind(w.session);
  const seen = {};
  w.session._openInput = async () => {
    seen.open = await openInput();
    seen.head = w.session.state.timestamp;
    return seen.open;
  };
  w.posts({ when: (o) => Boolean(o.terminatedAt), code: 43, text: '' });
  seen.summary = await w.session.terminate();
  return seen;
};

// The seconds terminate() counts of an input that landed at `landed`: from
// the later of that time and the start's time plus `allowance`, to `head`, 0
// before it.
const onItsWay = (head, landed, startedAt, allowance) => Math.max(0, head - Math.max(landed, startedAt + allowance));

test('terminate() of a session with an input open says what it pays and how long the message has been on its way', async (t) => {
  for (const matching of [true, false]) {
    const w = await closing(t, { matching });
    if (!w) return;
    if (matching) {
      const set = w.chain.model(w.record.contracts.matching).state.sets[0];
      [set[34], set[35], set[36]] = [90, 3, 5];
      w.mine();
    }
    const handle = await w.session.sendInput('open');
    w.mine(20);
    const { summary, open, head } = await terminated(w);
    const all = texts(w);
    assert.ok(all.includes(TERMINATE_PAYS));
    const limit = matching ? 90 : w.runner.entry.inputLimit.seconds;
    const allowance = matching ? 5 : w.runner.entry.runAllowance.seconds;
    const seconds = onItsWay(head, landedAt(w), w.order().startedAt, allowance);
    assert.equal(open.seconds, seconds);
    assert.ok(all.includes(ON_ITS_WAY(0, seconds, limit)));
    assert.match(all, new RegExp(`Message 0 has been on its way for ${seconds} s\\. Cancelled after ${limit} s you pay up to the last answer alone; cancelled now, up to now\\.`));
    assert.ok(w.order().terminatedAt);
    assert.deepEqual(summary.unanswered, [handle]);
    assert.ok(all.includes(COUNTED(0)));
    assert.equal(ON_ITS_WAY(0, 25, limit), `Message 0 has been on its way for 25 s. Cancelled after ${limit} s you pay up to the last answer alone; cancelled now, up to now.`);
  }
});

test('terminate() counts an open message from its row\'s block where it landed after the start\'s time and the run\'s allowance, else from that time, and 0 before it', async (t) => {
  // The set's inputSeconds and allowanceSeconds are uint16s.
  for (const [extra, from] of [[null, 'row'], [50, 'allowance'], [60000, 'none']]) {
    const w = await closing(t);
    if (!w) return;
    const set = w.chain.model(w.record.contracts.matching).state.sets[0];
    [set[34], set[36]] = [60000, 1];
    w.mine();
    await w.session.sendInput('open');
    const landed = landedAt(w);
    const startedAt = w.order().startedAt;
    const allowance = extra === null ? 1 : landed - startedAt + extra;
    set[36] = allowance;
    w.mine(200);
    const { open, head } = await terminated(w);
    const seconds = onItsWay(head, landed, startedAt, allowance);
    assert.equal(open.seconds, seconds, from);
    if (from === 'row') assert.ok(seconds === head - landed && seconds > 0, from);
    if (from === 'allowance') assert.ok(seconds === head - startedAt - allowance && seconds > 0 && seconds < head - landed, from);
    if (from === 'none') assert.equal(seconds, 0, from);
    assert.ok(texts(w).includes(ON_ITS_WAY(0, seconds, 60000)), from);
  }
});

test('the allowance terminate() counts with is the parameter set\'s in force at the order\'s approval, and the entry\'s where none is', async (t) => {
  for (const inForce of [true, false]) {
    const w = await closing(t);
    if (!w) return;
    const set = parameterSet({ effectAt: inForce ? 0 : w.order().approvedAt + 1, allowance: [1, 0] });
    set[34] = 60000;
    w.chain.model(w.record.contracts.matching).state.sets = [set];
    w.runner.entry = { ...w.runner.entry, runAllowance: { seconds: 100000, blocks: 0 }, inputLimit: { seconds: 60000, blocks: 0 } };
    w.mine();
    await w.session.sendInput('open');
    w.mine(200);
    const { open, head } = await terminated(w);
    const landed = landedAt(w);
    assert.equal(open.seconds, onItsWay(head, landed, w.order().startedAt, inForce ? 1 : 100000));
    assert.equal(open.seconds, inForce ? head - landed : 0);
    assert.ok(texts(w).includes(ON_ITS_WAY(0, open.seconds, 60000)));
  }
});

test('a program that ended before its session opened ends awaitOutput and terminates the order, unless asked not to', async (t) => {
  for (const terminates of [true, false]) {
    const w = await closing(t);
    if (!w) return;
    w.session.setTerminateEnded(terminates);
    w.output(await w.row(0, { ack: NO_INPUT_ACK, status: 'error', code: 4, sha256: await w.digest(0, PROGRAM_ENDED_TEXT) }));
    w.mine();
    await assert.rejects(w.session.awaitOutput(w.handle(0), 60), (e) => e instanceof SessionError && e.reason === 'program-ended' && e.code === 4);
    assert.equal(Boolean(w.order().terminatedAt), terminates);
  }
});

test('a result whose field 9 is not the fold of its rows is told, and nothing else changes', async (t) => {
  const w = await closing(t);
  if (!w) return;
  w.output(await w.row(0, { ack: 7n }));
  w.mine();
  w.posts({ text: JS_SUMMARY, head: 'ab'.repeat(32) });
  const summary = await w.session.close();
  assert.equal(summary.foldMatches, false);
  assert.equal(summary.success, true);
  assert.equal(summary.outputsCounted, 1);
  assert.match(texts(w), new RegExp(`names the output head ${'ab'.repeat(32)} over 1 rows`));
});

test('runSession says what the session\'s order is paid for', async (t) => {
  const w = await worldOrSkip(t, { post: false });
  if (!w) return;
  const session = await w.runner.runSession(RESOURCES, SECURELOCK, CODE, '', null, { v2: { ...OPTIONS.v2, relaysPerHour: 4 } });
  assert.ok(w.events.some(([message]) => message === CLOSED_PAID(session.orderId, 1)));
});
