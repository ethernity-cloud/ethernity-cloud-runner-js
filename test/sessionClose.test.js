// A session's ends on EthernityCloudSession: close() writes the close row
// through the runner's sender, its effect the close row's time the PoX
// records, or terminates the order where no place is left for it, and tells
// what the order is billed (CLOSE_BILLS) and, while it waits, that it holds
// no result past the limit of a final result (CLOSE_AWAITS); terminate()
// says what a termination pays and terminates the order; a handle answers
// one summary, and its terminate() is not held behind a close() that waits;
// both answer the refund of an order a LIVE verdict ended while it ran;
// a program that ended before its session opened ends awaitOutput and
// terminates the order; the result is read with the keys of the session's
// request, and its summary holds the output rows the result counts, the
// inputs no output answers and whether field 9 is the fold of the session's
// rows. The chain is the stand-in (test/helpers/sessionWorld.js); the node's
// result is the trustedzone's stand-in (resultStandIn.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { NODE, NO_INPUT_ACK, sessionWorld, texts } from './helpers/sessionWorld.js';
import { at, judgedLive } from './helpers/orderWorld.js';
import { storedOf } from './helpers/resultStandIn.js';
import { OPTIONS, RESOURCES, CODE, worldOrSkip } from './helpers/flowWorld.js';
import { KEY, SECURELOCK, TOKEN, WALLET, parameterSet } from './helpers/runnerWorld.js';
import { rpcError } from './helpers/chainStandIn.js';
import { hexToBytes } from '../suite2Crypto.js';
import { closeRow } from '../sessionRows.js';
import {
  CLOSE_AWAITS, CLOSE_BILLS, CLOSE_SO_FAR, COUNTED, EthernityCloudSession, ON_ITS_WAY, PROGRAM_ENDED_TEXT, SessionError, TERMINATE_PAYS
} from '../session.js';
import { RequestError, TERMINATED } from '../runner.js';
import { SendRefused, SendReverted, Sender } from '../sends.js';
import { POX_ABI, READER_ABI } from '../contract/abi/poxAbi.js';
import { TOKEN_ABI } from '../contract/abi/tokenAbi.js';
import { ECLog } from '../enums.js';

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
  // The node's stored result of the order as the session stands, its object
  // served by the caller's API.
  w.stored = async (result = {}) => {
    const rows = w.order().session;
    const outputRows = w.chain.blocks.flatMap((b) => b.logs)
      .map((log) => { try { return w.pox.iface.parseLog(log); } catch (e) { return null; } })
      .filter((parsed) => parsed && parsed.name === 'OutputRow').map((parsed) => parsed.args.row);
    const head = outputRows.reduce(fold, sr.suite2Session.start.startHead).slice(2);
    const { stored, resultTxt, cid } = await storedOf({ clientChallenge: sr.suite2Session.challenge, seed: new Uint8Array(32) }, sr.orderId, sr.chainId, sr.pox, {
      head, outputs: String(rows.outputs), status: '00', ...result
    });
    if (cid !== null) w.serve(cid, resultTxt);
    return stored;
  };
  w.posts = ({ when = (o) => o.sessionStatus === 2, ...result } = {}) => {
    let posted = false;
    w.clock.waits.push(() => {
      if (posted || !when(w.order())) return;
      posted = true;
      w.stored(result).then((stored) => w.result(stored));
    });
  };
  // Once `when(order)` holds at a step of the test's clock, the clock and the
  // chain move on to `to()` in one block.
  w.jumps = (when, to) => {
    let jumped = false;
    w.clock.waits.push(() => {
      if (jumped || !when(w.order())) return;
      jumped = true;
      w.clock.at = to();
      w.chain.lastAuto = w.clock.at;
      w.chain.mine();
    });
  };
  return w;
};

const POX = new ethers.Interface(POX_ABI);
const GET_ORDER_STATUS = POX.getFunction('getOrderStatus').selector;
const ORDER_CLOSE_ROW_AT = POX.getFunction('orderCloseRowAt').selector;
const SETTLEMENT_OF = new ethers.Interface(READER_ABI).getFunction('settlementOf').selector;
const ZERO_TIME = ethers.AbiCoder.defaultAbiCoder().encode(['uint64'], [0]);

// Records in `w.ends` the blocks of the reads of the wait for the order's
// end (the PoX's getOrderStatus, which the wait reads at one block with the
// rest of its read); a call of orderCloseRowAt is answered by
// `closeRowAt(number, real)` and one of the reader's settlementOf by
// `settlement(number, real)` where given, `number` its block and `real()`
// the stand-in's answer.
const watch = (w, { closeRowAt = null, settlement = null } = {}) => {
  w.ends = [];
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    const real = () => answer(method, params, index);
    if (method !== 'eth_call' || !String(params[1]).startsWith('0x')) return real();
    const data = String(params[0].data);
    const number = Number(BigInt(params[1]));
    if (data.startsWith(GET_ORDER_STATUS)) w.ends.push(number);
    if (closeRowAt && data.startsWith(ORDER_CLOSE_ROW_AT)) return closeRowAt(number, real);
    if (settlement && data.startsWith(SETTLEMENT_OF)) return settlement(number, real);
    return real();
  };
};

// Fills the stand-in reader's settlementOf of `w`'s order, from its close
// row's landing to its result, with what the PoX's reader answers of it then:
// the hours from its placement to the later of the close row's time and the
// last output row's, rounded up, one at least and the booked `hours` at most
// (PoxReader.sol _billedHours, _hoursUp), outcome 0: now, and at each step
// of the test's clock.
const fillsReader = (w, hours) => {
  const fill = () => {
    const o = w.order();
    if (!o.closeRowAt || o.resultAt) return;
    const to = Math.max(o.closeRowAt, o.lastOutputAt || 0);
    w.reader.state.settlements[w.sr.orderId] = [Math.min(hours, Math.max(1, Math.ceil((to - o.placedAt) / 3600))), 0n, 0n, 0n, 0n, 0];
  };
  fill();
  w.clock.waits.push(fill);
};

// The hours the stand-in reader answers of `w`'s order.
const billed = (w) => w.reader.state.settlements[w.sr.orderId][0];

// The CLOSE_AWAITS lines of `w`'s order, [message, level] each.
const awaitsLines = (w) => w.events.filter(([message]) => message.startsWith(`Order ${w.sr.orderId} holds no result `));

// The first read of the wait (w.ends) whose block's time is at or past the
// close row's time plus `limit`: { block, seconds }, seconds that time less
// the close row's.
const firstPast = (w, limit) => {
  const at = w.order().closeRowAt;
  const block = w.ends.find((n) => w.chain.blocks[n].timestamp >= at + limit);
  return { block, seconds: w.chain.blocks[block].timestamp - at };
};

// The lines `w`'s runner told at WARNING after the line that the close row
// is on the chain and before what it tells of the order's result.
const warningsAfterClose = (w) => {
  const landed = w.events.findIndex(([message]) => message === `The close row of session ${w.sr.orderId} is on the chain.`);
  const result = w.events.findIndex(([message]) => message.startsWith(`Order ${w.sr.orderId}, task code `));
  return w.events.slice(landed + 1, result).filter(([, level]) => level === ECLog.WARNING);
};

// The sender of `w`'s runner through a wallet that signs and hands over
// itself (no key the program holds): 'refuse' refuses each send
// (ACTION_REJECTED); 'nothing' hands the bytes over after `before()` and
// answers neither a hash nor a refusal.
const walletOf = (w, behaviour, before = () => {}) => {
  const wallet = {
    async getAddress() { return WALLET; },
    async sendUncheckedTransaction(tx) {
      if (behaviour === 'refuse') throw Object.assign(new Error('user rejected action'), { code: 'ACTION_REJECTED' });
      const nonce = Number(BigInt(await w.provider.send('eth_getTransactionCount', [WALLET, 'pending'])));
      const raw = await new ethers.Wallet(KEY).signTransaction({ to: tx.to, data: tx.data, nonce, gasLimit: tx.gasLimit, gasPrice: 2000000, chainId: w.chain.chainId });
      before();
      await w.provider.send('eth_sendRawTransaction', [raw]);
      throw new Error('the wallet closed its window');
    }
  };
  w.runner.sender = () => new Sender({
    provider: w.provider, signer: wallet, entry: w.runner.entry, told: (text) => w.runner.dispatchECEvent(text, ECLog.WARNING), ended: () => w.runner.closed, clock: w.clock
  });
};

test('a session of two exchanges and its close: the close row, the bill told before it, and the summary of its result', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  const read = [];
  const orderResult = w.runner.orderResult.bind(w.runner);
  w.runner.orderResult = (record, watch) => { read.push(record); return orderResult(record, watch); };
  const first = await w.session.sendInput('one');
  w.output(await w.row(0, { ack: 0n }));
  const second = await w.session.sendInput('two');
  w.output(await w.row(1, { ack: 1n }));
  assert.equal((await w.session.awaitOutput(first, 60)).position, 0);
  assert.equal((await w.session.awaitOutput(second, 60)).position, 1);
  w.posts({ text: JS_SUMMARY });
  const summary = await w.session.close();
  assert.equal(w.inputRows()[2], ethers.hexlify(closeRow(w.sr.orderId)));
  const bills = w.events.findIndex(([message, level]) => message === CLOSE_BILLS(w.sr.orderId, 2) && level === ECLog.WARNING);
  const landed = w.events.findIndex(([message]) => message === `The close row of session ${w.sr.orderId} is on the chain.`);
  assert.ok(bills !== -1 && bills < landed, 'CLOSE_BILLS is told before the close row');
  assert.doesNotMatch(texts(w), /paid for its 2 hours/);
  assert.equal(summary.success, true);
  assert.equal(summary.result, JS_SUMMARY);
  assert.equal(summary.sessionStarted, true);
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

test('with less than an hour of the order left the close tells no bill, and nothing is sent to a session closed', async (t) => {
  const w = await closing(t);
  if (!w) return;
  w.mine(w.session.end - 3000 - w.clock.now());
  assert.equal(await w.session.close(false), null);
  assert.ok(!texts(w).includes(CLOSE_BILLS(w.sr.orderId, 1)));
  assert.equal(w.inputRows().length, 1);
  assert.equal(await w.session.close(false), null);
  assert.equal(w.inputRows().length, 1, 'no second close row');
  assert.match(texts(w), /takes no close row \(its status is 2\): nothing was sent/);
});

test('close() and terminate() called again right after their send send nothing more and tell the bill and what a termination pays once, the reads after it a replica\'s a block behind it or failing', async (t) => {
  for (const behind of [1, 3, 6]) {
    const w = await closing(t, { hours: 2 });
    if (!w) return;
    w.chain.behindSends(WALLET, behind);
    assert.equal(await w.session.close(false), null);
    assert.equal(await w.session.close(false), null);
    assert.deepEqual(w.chain.sentNames(), ['addInput'], String(behind));
    assert.equal(w.events.filter(([message]) => message === CLOSE_BILLS(w.sr.orderId, 2)).length, 1, String(behind));
    assert.equal(w.order().sessionStatus, 2);
    assert.equal(await w.session.terminate(false), null);
    assert.equal(await w.session.isRunning(), false, String(behind));
    assert.equal(await w.session.terminate(false), null);
    assert.deepEqual(w.chain.sentNames(), ['addInput', 'terminateOrder'], String(behind));
    assert.equal(w.events.filter(([message]) => message === TERMINATE_PAYS).length, 1, String(behind));
    assert.ok(!w.events.some(([message]) => message.includes('was refused')), String(behind));
  }
  // The read of the session's state made for the second terminate() fails:
  // the state held is older than the termination and decides nothing.
  const w = await closing(t);
  await w.session.terminate(false);
  assert.equal(w.session.state.terminatedAt, 0);
  const { selector } = w.pox.iface.getFunction('sessionOf');
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    if (method === 'eth_call' && String(params[0].data).startsWith(selector)) throw rpcError(-32005, 'the node is out of its request quota');
    return answer(method, params, index);
  };
  assert.equal(await w.session.terminate(false), null);
  assert.equal(w.events.filter(([message]) => message === TERMINATE_PAYS).length, 1);
  assert.deepEqual(w.chain.sentNames(), ['terminateOrder']);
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
  assert.deepEqual([summary.resultTaskCodeInt, summary.outputsCounted, summary.sessionStarted], [43, 1, true]);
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
    const allowance = matching ? 5 : w.runner.entry.runAllowance.seconds;
    const seconds = onItsWay(head, landedAt(w), w.order().startedAt, allowance);
    assert.equal(open.seconds, seconds);
    const limit = matching ? { seconds: 90, blocks: 3 } : w.runner.entry.inputLimit;
    assert.ok(open.blocks < limit.blocks, `${open.blocks} blocks`);
    assert.ok(all.includes(ON_ITS_WAY(0, seconds, open.blocks, limit)));
    assert.match(all, new RegExp(`Message 0 has been on its way for ${seconds} s and ${open.blocks} blocks\\. Cancelled after ${limit.seconds} s and ${limit.blocks} blocks you pay up to the last answer alone; cancelled now, up to now\\.`));
    assert.ok(w.order().terminatedAt);
    assert.deepEqual(summary.unanswered, [handle]);
    assert.ok(all.includes(COUNTED(0)));
    assert.equal(ON_ITS_WAY(0, 25, 2, limit), `Message 0 has been on its way for 25 s and 2 blocks. Cancelled after ${limit.seconds} s and ${limit.blocks} blocks you pay up to the last answer alone; cancelled now, up to now.`);
    assert.equal(ON_ITS_WAY(0, 25, 2, { seconds: 90, blocks: 0 }), 'Message 0 has been on its way for 25 s and 2 blocks. Cancelled after 90 s you pay up to the last answer alone; cancelled now, up to now.');
  }
});

// The limits at a termination of the tests of when terminate() tells
// ON_ITS_WAY: 600 s and 6 blocks, and 600 s with a count of blocks of 0.
const LIMIT = { seconds: 600, blocks: 6 };
const NO_BLOCKS = { seconds: 600, blocks: 0 };

// The block of the first input row of `w`'s order.
const inputRowBlock = (w) => w.chain.blocks.findIndex((block) => block.logs.some((log) => {
  try { return w.pox.iface.parseLog(log).name === 'InputRow'; } catch (e) { return false; }
}));

// terminate() of a session whose one input is open, `limit` ({ seconds,
// blocks }) its limit at a termination and its run's allowance 1 s, at a head
// `blocks` blocks past the input row's block and `seconds` past the time its
// count starts from (the later of the row's block time and the start's time
// plus the allowance), the figures the handle read held to those: whether
// ON_ITS_WAY was told with them and the limit, after TERMINATE_PAYS, and no
// other line of a message on its way; null where the specification is not
// held.
const tellsOnItsWay = async (t, limit, seconds, blocks) => {
  const w = await closing(t);
  if (!w) return null;
  const set = w.chain.model(w.record.contracts.matching).state.sets[0];
  [set[34], set[35], set[36]] = [limit.seconds, limit.blocks, 1];
  w.mine();
  await w.session.sendInput('open');
  const row = inputRowBlock(w);
  const from = Math.max(w.chain.blocks[row].timestamp, w.order().startedAt + 1);
  assert.ok(w.chain.head < row + blocks && w.clock.at <= from + seconds, `head ${w.chain.head} at ${w.clock.at}, input row ${row} counted from ${from}`);
  while (w.chain.head < row + blocks - 1) w.mine();
  w.mine(from + seconds - w.clock.at);
  const { open } = await terminated(w);
  assert.deepEqual([open.seconds, open.blocks, open.limit], [seconds, blocks, limit]);
  const all = texts(w);
  assert.ok(all.includes(TERMINATE_PAYS));
  const told = all.includes(ON_ITS_WAY(0, seconds, blocks, limit));
  assert.equal(/has been on its way/.test(all), told);
  return told;
};

// Whether terminate() tells ON_ITS_WAY under `limit` is `told` at each
// [seconds, blocks] of `cases` (tellsOnItsWay).
const tellsAt = async (t, limit, cases, told) => {
  for (const [seconds, blocks] of cases) {
    const answer = await tellsOnItsWay(t, limit, seconds, blocks);
    if (answer === null) return;
    assert.equal(answer, told, `${seconds} s and ${blocks} blocks, the limit ${limit.seconds} s and ${limit.blocks} blocks`);
  }
};

test('terminate() tells how long a message has been on its way where its seconds and its blocks are both below its limit\'s at a termination: the message is not late', async (t) => {
  await tellsAt(t, LIMIT, [[300, 3], [599, 5]], true);
});

test('terminate() tells how long a message has been on its way where its seconds are above its limit\'s and its blocks at or below the limit\'s count: the message is not late', async (t) => {
  await tellsAt(t, LIMIT, [[601, 3], [900, 6]], true);
});

test('terminate() tells how long a message has been on its way where its blocks are above its limit\'s count and its seconds below the limit\'s: the message is not late', async (t) => {
  await tellsAt(t, LIMIT, [[300, 7], [599, 12]], true);
});

test('terminate() tells nothing of a message on its way whose seconds and blocks are both above its limit\'s: the message is late', async (t) => {
  await tellsAt(t, LIMIT, [[601, 7], [900, 12]], false);
});

test('terminate() tells how long a message has been on its way whose seconds are equal to its limit\'s and whose blocks are above the limit\'s count: seconds at the limit are not above it, and the message is not late', async (t) => {
  await tellsAt(t, LIMIT, [[600, 7], [600, 12]], true);
});

test('terminate() tells how long a message has been on its way under a limit whose count of blocks is 0 where its seconds are equal to the limit\'s: the message is not late', async (t) => {
  await tellsAt(t, NO_BLOCKS, [[600, 3], [600, 12]], true);
});

test('terminate() tells nothing of a message on its way under a limit whose count of blocks is 0 where its seconds are above the limit\'s: the message is late whatever its blocks', async (t) => {
  await tellsAt(t, NO_BLOCKS, [[601, 3], [900, 12]], false);
});

test('the summary of a closed session is made from a read at or above the head its order\'s end was read at: rows read before it do not stand', async (t) => {
  const w = await closing(t);
  if (!w) return;
  const handle = await w.session.sendInput('question');
  // Once the close row lands the node answers the input, then posts the
  // result over that row.
  let answered = false;
  w.clock.waits.push(() => {
    if (answered || w.order().sessionStatus !== 2) return;
    answered = true;
    w.row(0, { ack: BigInt(handle.position) }).then((row) => w.output(row));
  });
  w.posts({ when: (o) => o.session.outputs === 1 });
  // Once the order's end is read, the handle's reads are answered for 30 s by
  // a replica that holds no block past the one before the answer's.
  const orderResult = w.runner.orderResult.bind(w.runner);
  w.runner.orderResult = async (record, watch) => {
    const read = await orderResult(record, watch);
    const answerBlock = w.chain.blocks.findIndex((block) => block.logs.some((log) => {
      try { return w.pox.iface.parseLog(log).name === 'OutputRow'; } catch (e) { return false; }
    }));
    w.chain.replicas[1].frozen = answerBlock - 1;
    w.chain.route = () => 1;
    at(w, 30, () => { w.chain.route = () => 0; });
    return read;
  };
  const summary = await w.session.close();
  assert.deepEqual(summary.unanswered, []);
  assert.equal(summary.outputsCounted, 1);
  assert.equal(summary.foldMatches, true);
  assert.ok(!texts(w).includes('rows fold to'));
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
    assert.ok(texts(w).includes(ON_ITS_WAY(0, seconds, open.blocks, { seconds: 60000, blocks: 0 })), from);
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
    assert.ok(texts(w).includes(ON_ITS_WAY(0, open.seconds, open.blocks, { seconds: 60000, blocks: 0 })));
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

test('runSession tells the bill of the session\'s order at WARNING once its handle is made, after the line that the order is processing', async (t) => {
  const w = await worldOrSkip(t, { post: false });
  if (!w) return;
  const session = await w.runner.runSession(RESOURCES, SECURELOCK, CODE, '', null, { v2: { ...OPTIONS.v2, relaysPerHour: 4 } });
  const processing = w.events.findIndex(([message]) => message === `Session order ${session.orderId} is processing`);
  const bills = w.events.filter(([message]) => message === CLOSE_BILLS(session.orderId, 1));
  assert.deepEqual(bills, [[CLOSE_BILLS(session.orderId, 1), ECLog.WARNING]]);
  assert.ok(processing !== -1 && processing < w.events.findIndex(([message]) => message === CLOSE_BILLS(session.orderId, 1)));
});

test('CLOSE_BILLS, CLOSE_AWAITS and CLOSE_SO_FAR are the texts of a session\'s bill', () => {
  assert.equal(CLOSE_BILLS(7, 2), 'A paying verdict without a bound bills order 7: closed by its close row and not terminated, from its placement to the latest of that row, its session\'s last output row and its result, in whole hours rounded up, one at least and its 2 booked hours at most; with a result, no close row and no termination, the same to the time of its result, and no hours where its session never started; with no result, no close row and no termination, its 2 booked hours; terminated, to its termination, whatever close row it holds; and it refunds the rest of the escrow. terminate() ends the bill at the termination, and so does terminateOrder(7).');
  assert.equal(CLOSE_AWAITS(7, 700, 2, ''), 'Order 7 holds no result 700 s after its close row. A paying verdict without a bound bills it to the latest of that row, its session\'s last output row and its result, its 2 booked hours at most. terminate() ends the bill at the termination, and so does terminateOrder(7).');
  assert.equal(CLOSE_AWAITS(7, 700, 2, CLOSE_SO_FAR(12, 1)), 'Order 7 holds no result 700 s after its close row. A paying verdict without a bound bills it to the latest of that row, its session\'s last output row and its result, its 2 booked hours at most; at block 12 the reader\'s settlementOf answers hoursBilled 1, the hours to the later of the two rows, which each output row that lands and then the result move. terminate() ends the bill at the termination, and so does terminateOrder(7).');
});

test('close() of a session whose inputs a close row closed tells no bill and sends nothing', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  w.input(closeRow(w.sr.orderId));
  w.mine();
  assert.equal(await w.session.close(false), null);
  assert.equal(w.inputRows().length, 1);
  assert.ok(!texts(w).includes(CLOSE_BILLS(w.sr.orderId, 2)));
  assert.match(texts(w), /takes no close row \(its status is 2\): nothing was sent/);
});

test('a close whose node posts its result 100 s after the close row tells no CLOSE_AWAITS', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  fillsReader(w, 2);
  w.posts({ text: JS_SUMMARY, when: (o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 100 });
  const summary = await w.session.close();
  assert.equal(summary.success, true);
  assert.deepEqual(awaitsLines(w), []);
});

test('a close whose node posts no result tells CLOSE_AWAITS once, at the first read at or past the limit, with its seconds and the hours the reader answers; none at a second close(); the summary once the result lands', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  watch(w);
  fillsReader(w, 2);
  let second = null;
  w.clock.waits.push(() => {
    if (second === null && awaitsLines(w).length === 1) second = w.session.close();
  });
  w.jumps((o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 30, () => w.order().closeRowAt + 540);
  w.posts({ text: JS_SUMMARY, when: (o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 900 });
  const summary = await w.session.close();
  assert.ok(second !== null, 'a second close() waits');
  assert.equal(await second, summary);
  const { block, seconds } = firstPast(w, 600);
  assert.equal(billed(w), 1);
  assert.deepEqual(awaitsLines(w), [[CLOSE_AWAITS(w.sr.orderId, seconds, 2, CLOSE_SO_FAR(block, 1)), ECLog.WARNING]]);
  assert.ok(seconds >= 600 && seconds < 610);
  assert.equal(summary.success, true);
  assert.equal(w.inputRows().length, 1, 'the second close() sends no close row');
});

test('the limit of CLOSE_AWAITS is limitSeconds of the parameter set in force at the approval, and the seconds of the entry\'s run allowance where none is', async (t) => {
  for (const inForce of [true, false]) {
    const w = await closing(t, { hours: 2 });
    if (!w) return;
    w.chain.model(w.record.contracts.matching).state.sets = [parameterSet({ effectAt: inForce ? 0 : w.order().approvedAt + 1, limit: 200 })];
    w.runner.entry = { ...w.runner.entry, runAllowance: { seconds: 300, blocks: 0 } };
    w.mine();
    watch(w);
    fillsReader(w, 2);
    const limit = inForce ? 200 : 300;
    w.jumps((o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 30, () => w.order().closeRowAt + limit - 60);
    w.posts({ text: JS_SUMMARY, when: (o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 500 });
    await w.session.close();
    const { block, seconds } = firstPast(w, limit);
    assert.deepEqual(awaitsLines(w), [[CLOSE_AWAITS(w.sr.orderId, seconds, 2, CLOSE_SO_FAR(block, billed(w))), ECLog.WARNING]], String(inForce));
    assert.ok(seconds >= limit && seconds < limit + 10, String(inForce));
  }
});

test('a reader whose settlementOf fails, or answers hoursBilled 0, gives CLOSE_AWAITS without the hours, the read told at DEBUG', async (t) => {
  for (const fails of [true, false]) {
    const w = await closing(t, { hours: 2 });
    if (!w) return;
    watch(w, { settlement: fails ? () => { throw new Error('503 Service Unavailable'); } : null });
    w.jumps((o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 30, () => w.order().closeRowAt + 540);
    w.posts({ text: JS_SUMMARY, when: (o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 700 });
    await w.session.close();
    const { block, seconds } = firstPast(w, 600);
    assert.deepEqual(awaitsLines(w), [[CLOSE_AWAITS(w.sr.orderId, seconds, 2, ''), ECLog.WARNING]], String(fails));
    const debug = w.events.filter(([message, level]) => level === ECLog.DEBUG && message.startsWith(`The settlement of order ${w.sr.orderId} was not read (`));
    assert.equal(debug.length, 1, String(fails));
    if (!fails) assert.equal(debug[0][0], `The settlement of order ${w.sr.orderId} was not read (the reader answers hoursBilled 0 and outcome 0 at block ${block})`);
  }
});

test('a close row whose limit passes with less than 3,600 s of the order left tells no CLOSE_AWAITS, in the order\'s last hour or after its end', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  w.mine(w.session.end - 3900 - w.clock.now());
  fillsReader(w, 2);
  watch(w);
  w.jumps((o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 900, () => w.session.end + 20);
  w.posts({ text: JS_SUMMARY, when: () => w.clock.now() >= w.session.end + 100 });
  const summary = await w.session.close();
  assert.ok(texts(w).includes(CLOSE_BILLS(w.sr.orderId, 2)));
  assert.ok(w.order().resultAt > w.session.end);
  const times = w.ends.map((n) => w.chain.blocks[n].timestamp);
  assert.ok(times.some((at) => at >= w.order().closeRowAt + 600 && at < w.session.end), 'reads past the limit in the order\'s last hour');
  assert.ok(times.some((at) => at >= w.session.end), 'reads after the order\'s end');
  assert.deepEqual(awaitsLines(w), []);
  assert.equal(summary.success, true);
});

test('a handle made of a session whose close row landed more than the limit before tells CLOSE_AWAITS at the first read of its close()\'s wait, and sends nothing', async (t) => {
  const w = await closing(t, { hours: 2, create: false });
  if (!w) return;
  w.input(closeRow(w.sr.orderId));
  w.mine();
  fillsReader(w, 2);
  w.mine(700);
  const session = await EthernityCloudSession.create(w.runner, w.record);
  watch(w);
  w.posts({ text: JS_SUMMARY, when: (o) => w.clock.now() >= o.closeRowAt + 800 });
  await session.close();
  const [first] = w.ends;
  assert.deepEqual(awaitsLines(w), [[CLOSE_AWAITS(w.sr.orderId, w.chain.blocks[first].timestamp - w.order().closeRowAt, 2, CLOSE_SO_FAR(first, billed(w))), ECLog.WARNING]]);
  assert.equal(w.inputRows().length, 1);
  assert.match(texts(w), /takes no close row \(its status is 2\): nothing was sent/);
});

test('a termination while close() waits past the limit lands, both calls answer the one summary of task code 43, no CLOSE_AWAITS follows, and a close() after it sends nothing', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  fillsReader(w, 2);
  let terminating = null;
  w.clock.waits.push(() => {
    if (terminating === null && awaitsLines(w).length === 1) terminating = w.session.terminate();
  });
  w.posts({ when: (o) => Boolean(o.terminatedAt), code: 43, text: '' });
  const summary = await w.session.close();
  assert.ok(terminating !== null, 'terminate() was called while close() waited');
  assert.equal(await terminating, summary);
  assert.equal(summary.resultTaskCodeInt, 43);
  assert.ok(w.order().terminatedAt);
  const told = w.events.findIndex(([message]) => message.startsWith(`Order ${w.sr.orderId} holds no result `));
  assert.ok(told !== -1 && told < w.events.findIndex(([message]) => message === TERMINATED(w.sr.orderId)));
  assert.equal(awaitsLines(w).length, 1);
  const sent = w.chain.sentNames();
  assert.equal(await w.session.close(), summary);
  assert.equal(await w.session.close(false), null);
  assert.equal(await w.session.terminate(), summary);
  assert.deepEqual(w.chain.sentNames(), sent, 'nothing is sent once the summary is answered');
});

test('a close() that terminates the order for want of a row tells no CLOSE_AWAITS', async (t) => {
  const w = await closing(t, { hours: 2, admitted: 2 });
  if (!w) return;
  const v = w.sr.suite2Outputs.answers.vectors;
  w.input(hexToBytes(v.rows[0].row));
  w.input(hexToBytes(v.rows[1].row));
  w.mine();
  w.posts({ when: (o) => o.terminatedAt && w.clock.now() >= o.terminatedAt + 700, code: 43, text: '' });
  const summary = await w.session.close();
  assert.equal(summary.resultTaskCodeInt, 43);
  assert.match(texts(w), /leave no place for the close row, and the order is terminated/);
  assert.deepEqual(awaitsLines(w), []);
});

test('orderCloseRowAt that answers 0 at a block of status 2, or fails, decides nothing: each read told at DEBUG, nothing at WARNING, CLOSE_AWAITS at the first read at which it answers', async (t) => {
  for (const fault of ['zero', 'fail']) {
    const w = await closing(t, { hours: 2 });
    if (!w) return;
    fillsReader(w, 2);
    const at = () => w.order().closeRowAt;
    let past = false;
    let answered = null;
    watch(w, {
      closeRowAt: (number, real) => {
        const due = Boolean(at()) && w.chain.blocks[number].timestamp >= at() + 600;
        if (due && past) {
          if (answered === null) answered = number;
          return real();
        }
        if (due) past = true;
        if (fault === 'fail') throw new Error('503 Service Unavailable');
        return ZERO_TIME;
      }
    });
    w.jumps((o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 30, () => w.order().closeRowAt + 540);
    w.posts({ text: JS_SUMMARY, when: (o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 900 });
    await w.session.close();
    assert.ok(answered !== null, fault);
    const seconds = w.chain.blocks[answered].timestamp - at();
    assert.ok(seconds > 600, fault);
    assert.deepEqual(warningsAfterClose(w), [[CLOSE_AWAITS(w.sr.orderId, seconds, 2, CLOSE_SO_FAR(answered, billed(w))), ECLog.WARNING]], fault);
    const before = w.ends.slice(0, w.ends.indexOf(answered));
    const failed = w.events.filter(([message, level]) => level === ECLog.DEBUG && message.startsWith(`Session ${w.sr.orderId}: a read failed (`)).map(([message]) => message);
    assert.equal(failed.length, before.length, fault);
    if (fault === 'zero') assert.deepEqual(failed, before.map((n) => `Session ${w.sr.orderId}: a read failed (orderCloseRowAt answers 0 at block ${n}); it is made again`));
  }
});

test('orderCloseRowAt that answers 0 at every read for more than 60 s tells nothing at WARNING, and the summary is answered once the result lands', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  watch(w, { closeRowAt: () => ZERO_TIME });
  w.jumps((o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 100, () => w.order().closeRowAt + 540);
  w.posts({ text: JS_SUMMARY, when: (o) => o.closeRowAt && w.clock.now() >= o.closeRowAt + 700 });
  const summary = await w.session.close();
  assert.ok(w.order().resultAt - w.order().closeRowAt >= 700);
  assert.deepEqual(warningsAfterClose(w), []);
  assert.ok(w.events.filter(([message, level]) => level === ECLog.DEBUG && message.includes('orderCloseRowAt answers 0 at block')).length > 12);
  assert.equal(summary.success, true);
});

test('a close row whose nonce another transaction of the wallet takes while the node\'s result closes the session is lost by its effect; the row sent again is refused, and close() tells the refusal and answers the summary', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  const stored = await w.stored({ text: JS_SUMMARY });
  let taken = false;
  w.chain.sendHooks.push((hash, handed, tx) => {
    if (taken) return null;
    taken = true;
    const nonce = w.chain.nonces.get(WALLET.toLowerCase()) || 0;
    const data = new ethers.Interface(TOKEN_ABI).encodeFunctionData('approve', [NODE, 1]);
    const other = ethers.id('another transaction of the wallet');
    w.chain.pool.set(other, { sender: WALLET.toLowerCase(), nonce, to: TOKEN, data, maxFee: null, gasPrice: 3000000n });
    w.chain.transactions.set(other, { nonce, maxFee: null, block: null, to: TOKEN, data });
    w.result(stored);
    return tx.hash;
  });
  const summary = await w.session.close();
  assert.ok(taken);
  const id = w.sr.orderId;
  const refused = w.events.filter(([message, level]) => level === ECLog.WARNING && message.startsWith(`The close row of session ${id}: the transaction was not taken (`));
  assert.equal(refused.length, 1);
  assert.ok(refused[0][0].includes('session not running'));
  assert.ok(!texts(w).includes(`The close row of session ${id} is on the chain.`));
  assert.ok(!texts(w).includes('takes no close row'));
  assert.equal(w.order().closeRowAt || 0, 0);
  assert.equal(w.order().sessionStatus, 3);
  assert.equal(summary.success, true);
});

test('a close row refused "session not running", the node\'s result landed after the handle\'s read: close() tells the refusal, sends nothing more and answers the summary; refused at status 1 it ends close()', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  const stored = await w.stored({ text: JS_SUMMARY });
  const ready = w.session._ready.bind(w.session);
  let reads = 0;
  w.session._ready = async () => {
    const state = await ready();
    reads += 1;
    if (reads === 1) {
      w.result(stored);
      w.mine();
    }
    return state;
  };
  const summary = await w.session.close();
  const id = w.sr.orderId;
  const refused = w.events.filter(([message, level]) => level === ECLog.WARNING && message.startsWith(`The close row of session ${id}: the transaction was not taken (`));
  assert.equal(refused.length, 1);
  assert.ok(refused[0][0].includes('session not running'));
  assert.ok(!w.chain.sentNames().includes('addInput'));
  assert.equal(reads, 2, 'the session is read again after the refusal');
  assert.equal(summary.success, true);

  const open = await closing(t, { hours: 2 });
  walletOf(open, 'refuse');
  await assert.rejects(open.session.close(), (e) => e instanceof SendRefused && e.reason === 'the wallet refused it');
  assert.equal(open.order().sessionStatus, 1);
  assert.equal(open.inputRows().length, 0);
});

test('close() without a wait returns once the close row landed and tells no CLOSE_AWAITS', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  assert.equal(await w.session.close(false), null);
  assert.ok(w.order().closeRowAt);
  assert.deepEqual(w.inputRows(), [ethers.hexlify(closeRow(w.sr.orderId))]);
  assert.ok(texts(w).includes(`The close row of session ${w.sr.orderId} is on the chain.`));
  await w.clock.sleep(700);
  assert.deepEqual(awaitsLines(w), []);
});

test('a session whose node posts its result with no close row: close() sends nothing, tells the line of status 3 and no CLOSE_AWAITS, and answers the summary', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  w.result(await w.stored({ text: JS_SUMMARY }));
  w.mine();
  const summary = await w.session.close();
  assert.match(texts(w), /takes no close row \(its status is 3\): nothing was sent/);
  assert.deepEqual(w.inputRows(), []);
  assert.deepEqual(awaitsLines(w), []);
  assert.equal(summary.success, true);
});

test('a close row through a wallet that gives neither a hash nor a refusal, the node\'s result closing the session meanwhile: no landing is taken, and close() ends with the sender\'s error', async (t) => {
  const w = await closing(t, { hours: 2 });
  if (!w) return;
  const stored = await w.stored({ text: JS_SUMMARY });
  walletOf(w, 'nothing', () => w.result(stored));
  const id = w.sr.orderId;
  await assert.rejects(w.session.close(), (e) => !(e instanceof SendRefused) && !(e instanceof SendReverted)
    && e.message.startsWith(`The close row of session ${id}: the wallet gave neither a transaction hash nor a refusal, and nothing of it stands on chain`));
  assert.ok(!texts(w).includes(`The close row of session ${id} is on the chain.`));
  assert.equal(w.order().sessionStatus, 3);
  assert.equal(w.order().closeRowAt || 0, 0);
});

test('a close() whose read of the result ends with an error throws it, and a second close() reads again and answers the summary', async (t) => {
  const w = await closing(t);
  if (!w) return;
  w.pricing.state.params = [...w.pricing.state.params];
  w.pricing.state.params[10] = 60;
  w.runner.setExpireOrders(false);
  w.mine();
  w.jumps((o) => o.closeRowAt, () => w.session.end + 30);
  await assert.rejects(w.session.close(), (e) => e instanceof RequestError && e.message.includes('the setting expireOrders is off'));
  w.result(await w.stored({ text: JS_SUMMARY }));
  w.mine();
  const summary = await w.session.close();
  assert.equal(summary.success, true);
  assert.equal(w.inputRows().length, 1, 'the second close() sends no close row');
});

// ---- an order a LIVE verdict ended ----

// The LIVE verdict on `w`'s order (orderWorld.judgedLive) `after` seconds of
// the test's clock once `when(order)` holds of the PoX's order.
const judgedOnce = (w, when, after = 60) => {
  let due = null;
  w.clock.waits.push((now) => {
    if (due === null && when(w.order())) due = now + after;
    if (due === null || now < due) return;
    due = Infinity;
    judgedLive(w, w.sr.orderId);
  });
};

// What the summary `summary` of `w`'s order holds of a LIVE verdict on it:
// the refund's outcome, no result, the input `open` with no answer.
const refundedLive = (w, summary, open) => {
  const o = w.order();
  assert.deepEqual([o.status, o.outcome, o.sessionStatus, o.resultAt || 0], [3, 2, 3, 0]);
  assert.equal(w.chain.blocks[o.resultBlock].timestamp, w.pox.state.verdicts[w.sr.orderId][1]);
  assert.deepEqual([summary.ended, summary.outcome, summary.success], ['the validators refunded the order while it ran', 2, false]);
  assert.deepEqual([summary.report.row, summary.resultHash, summary.resultTaskCodeInt, summary.outputsCounted], ['ended', '', null, null]);
  assert.deepEqual([summary.unanswered, summary.foldMatches, summary.sessionStarted], [[open], null, true]);
  assert.ok(w.clock.now() - w.pox.state.verdicts[w.sr.orderId][1] <= 10);
  assert.ok(!texts(w).includes('OrderResult logs of order'));
};

test('close() that waits ends with the refund of an order a LIVE verdict ended after its close row, and so does the handle\'s terminate() then, which sends nothing', async (t) => {
  const w = await closing(t);
  if (!w) return;
  const open = await w.session.sendInput('open');
  judgedOnce(w, (o) => o.closeRowAt);
  const summary = await w.session.close();
  refundedLive(w, summary, open);
  assert.equal(await w.session.terminate(), summary);
  assert.deepEqual(w.chain.sentNames(), ['addInput', 'addInput']);
});

test('terminate() that waits ends with the refund of an order a LIVE verdict ended after its termination', async (t) => {
  const w = await closing(t);
  if (!w) return;
  const open = await w.session.sendInput('open');
  judgedOnce(w, (o) => o.terminatedAt);
  const summary = await w.session.terminate();
  assert.ok(w.order().terminatedAt);
  refundedLive(w, summary, open);
  assert.deepEqual(w.chain.sentNames(), ['addInput', 'terminateOrder']);
});

// ---- a session's ends that never started, and what terminate() tells ----

// The world of a session whose order is PROCESSING and whose node never
// starts it, its start time-out 60 s, and the handle made of it.
const unstarted = async (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const w = await sessionWorld(t, { sr, keyPem, create: false });
  w.pox.state.orders[sr.orderId].startTimeout = 60;
  w.mine();
  w.sr = sr;
  w.session = await EthernityCloudSession.create(w.runner, w.record);
  return w;
};

test('terminate() of a session whose order never starts returns once the order has ended: sessionStarted false, unanswered [] and foldMatches null', async (t) => {
  const w = await unstarted(t);
  if (!w) return;
  const summary = await w.session.terminate();
  const o = w.pox.state.orders[w.sr.orderId];
  assert.ok(o.terminatedAt);
  assert.deepEqual([o.status, o.outcome, o.sessionStatus || 0], [3, 3, 0]);
  assert.deepEqual([summary.sessionStarted, summary.unanswered, summary.foldMatches], [false, [], null]);
  assert.deepEqual([summary.ended, summary.outcome], ['it expired', 3]);
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), summary);
});

test('the stand-in\'s session of an order terminated, expired or given a result before any start reads status 0', async (t) => {
  for (const end of ['terminated', 'expired', 'result']) {
    const w = await unstarted(t);
    if (!w) return;
    const id = w.sr.orderId;
    if (end === 'terminated') w.terminate();
    if (end === 'expired') {
      w.mine(120);
      w.chain.actions.push((ctx) => w.pox.sends.expire(w.pox.state, [BigInt(id)], {
        from: WALLET.toLowerCase(), gasPrice: null, timestamp: ctx.timestamp, block: ctx.block, model: (address) => w.chain.model(address),
        emit: (event, values) => ctx.emit(w.pox.address, event, values)
      }));
    }
    if (end === 'result') w.result(new TextEncoder().encode('v3:the stored result'));
    w.mine();
    const reads = w.runner.chainReads();
    const session = await reads.call(w.chain.head, w.record.poxContract.getContract(), 'sessionOf', id);
    assert.equal(Number(session[3]), 0, end);
    assert.ok(end !== 'expired' || w.pox.state.orders[id].outcome === 3, end);
  }
});

test('terminate() of an order terminated already tells neither TERMINATE_PAYS nor ON_ITS_WAY; of an order that has ended it ends with terminateOrder\'s refusal and tells neither', async (t) => {
  const w = await closing(t);
  if (!w) return;
  await w.session.sendInput('open');
  w.terminate();
  w.mine();
  w.posts({ when: (o) => Boolean(o.terminatedAt), code: 43, text: '' });
  const summary = await w.session.terminate();
  assert.equal(summary.resultTaskCodeInt, 43);
  assert.ok(!texts(w).includes(TERMINATE_PAYS));
  assert.ok(!texts(w).includes('has been on its way'));
  assert.ok(!w.chain.sentNames().includes('terminateOrder'), 'nothing more is sent for an order terminated');

  const ended = await closing(t);
  ended.result(await ended.stored({ text: JS_SUMMARY }));
  ended.mine();
  await assert.rejects(ended.session.terminate(), (e) => e instanceof RequestError && e.message === `Order ${ended.sr.orderId} is not running (status 2): nothing was sent.`);
  assert.ok(!texts(ended).includes(TERMINATE_PAYS));
  assert.ok(!texts(ended).includes('has been on its way'));
});

test('close() of a session with no start at its start deadline ends with the sentence ending "nothing was sent."', async (t) => {
  const w = await unstarted(t);
  if (!w) return;
  const deadline = w.session.startDeadline;
  await assert.rejects(w.session.close(), (e) => e instanceof SessionError && e.message === `Order ${w.sr.orderId} has no start at its start deadline ${deadline}: nothing was sent.`);
  assert.deepEqual(w.chain.sentNames(), []);
});
