// The inputs a suite-2 session writes: each sealed to the trustedzone's
// suite-2 key as an envelope of kind 0x04 naming the order, added to the
// caller's own IPFS API under the CID the runner gives its bytes before its
// row is sent, and its input row of version 2 (114 bytes, 0x03, the seq the
// enclave expects, the order, the input row's digest of its plaintext at its
// seq, the pointer of its sealed object and the tag under the order's proof
// key and the start's task wallet) sent through the runner's sender; the
// handle the order and the row's position; what refuses an input before
// anything is sent; the stand-in's refusals of a row whose first byte is
// 0x02 and that is not the order's close row. The chain is the stand-in
// (test/helpers/sessionWorld.js), its PoX's addInput the contract's, which
// refuses such a row "close row invalid" and records the close row's block
// time; the API is the Kubo stand-in (kubo.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { NO_INPUT_ACK, sessionWorld, texts } from './helpers/sessionWorld.js';
import { rpcError } from './helpers/chainStandIn.js';
import { KEY, TOKEN, WALLET } from './helpers/runnerWorld.js';
import EthernityCloudRunner from '../runner.js';
import { TermsRefused } from '../requestTerms.js';
import * as ipfs from '../ipfs.js';
import { bytesToHex, hexToBytes, readBe, sha256, utf8Bytes } from '../suite2Crypto.js';
import {
  DEFAULT_MESSAGE_MAX_BYTES, EthernityCloudSession, MAX_SESSION_MESSAGES, NO_INPUT_STORAGE, SEND_CUTOFF_SECONDS, SESSION_BYTES, SessionError, sizeText
} from '../session.js';
import { inputRow } from '../sessionRows.js';
import { SendRefused } from '../sends.js';
import { inputRowDigest, inputTagMessage, proofKey, tagVerifies } from '../proofTags.js';

// A started session of suite2Session's start, its trustedzone's key set
// key-set.json's trustedzone image's, admitting `admitted` rows.
const inputSession = async (t, { admitted = 16, start = true } = {}) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return null;
  const ks = specOrSkip(t, 'key-set.json');
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const keySet = { publicKey: hexToBytes(ks.vectors.images.trustedzone.publicKey), keyVersion: 1 };
  const w = await sessionWorld(t, { sr, keyPem, keySet, admitted });
  if (start) {
    w.start();
    w.mine();
  }
  w.sr = sr;
  w.key = await proofKey(sr.suite2Session.challenge);
  w.order = { chainId: sr.chainId, pox: sr.pox, orderId: sr.orderId, taskWallet: sr.session.taskWallet };
  // The input rows of the order on the chain, as bytes.
  w.rows = () => w.chain.blocks.flatMap((b) => b.logs)
    .map((log) => { try { return w.pox.iface.parseLog(log); } catch (e) { return null; } })
    .filter((parsed) => parsed && parsed.name === 'InputRow').map((parsed) => ethers.getBytes(parsed.args.row));
  return w;
};

test('the figures of a session\'s inputs are the specification\'s', (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  const vw = specOrSkip(t, 'verdict-word.json');
  if (!sr || !vw) return;
  const figure = (name) => sr.times.figures.find((f) => f.name === name);
  assert.equal(MAX_SESSION_MESSAGES, figure('maxMessages').count);
  assert.equal(SEND_CUTOFF_SECONDS, figure('inputCutoff').seconds);
  const whole = (text) => Number(text.replace(/,/g, ''));
  assert.equal(DEFAULT_MESSAGE_MAX_BYTES, whole(/\(([\d,]+) where there is none\)/.exec(vw.memberRecords.sessionFiles.rule)[1]));
  assert.equal(SESSION_BYTES, whole(/beyond ([\d,]+) bytes of the order's inputs together/.exec(sr.suite2Inputs.served)[1]));
});

test('an input is sealed as kind 0x04 for its order, added to the caller\'s API under its row\'s CID, and written as an input row of version 2', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  assert.deepEqual(await w.session.sendInput('hello'), { orderId: w.sr.orderId, position: 0 });
  assert.deepEqual(await w.session.sendInput('again'), { orderId: w.sr.orderId, position: 1 });
  const rows = w.rows();
  assert.equal(rows.length, 2);
  const files = w.kubo.files();
  for (const [seq, text] of [[0, 'hello'], [1, 'again']]) {
    const row = rows[seq];
    assert.equal(row.length, 114);
    assert.equal(row[0], 0x03);
    assert.equal(readBe(row, 1, 8), BigInt(seq));
    assert.equal(readBe(row, 9, 8), BigInt(w.sr.orderId));
    assert.equal(bytesToHex(row.subarray(17, 49)), bytesToHex(await inputRowDigest(w.key, w.order, seq, utf8Bytes(text))));
    assert.equal(row[49], 2);
    const cid = ipfs.pointerCid(2, row.subarray(50, 82));
    const envelope = files.get(cid);
    assert.ok(envelope, 'the caller\'s API took the sealed input under the row\'s CID');
    assert.equal(bytesToHex(await sha256(envelope)), bytesToHex(row.subarray(50, 82)));
    assert.equal(envelope[12], 0x04);
    assert.equal(readBe(envelope, 17, 8), BigInt(w.sr.orderId));
    assert.ok(await tagVerifies(w.key, inputTagMessage(w.order, row), row.subarray(82)));
  }
  const another = await EthernityCloudSession.create(w.runner, w.record);
  assert.deepEqual(await another.sendInput('third'), { orderId: w.sr.orderId, position: 2 });
  assert.equal(readBe(w.rows()[2], 1, 8), 2n, 'a handle made later writes the seq after the order\'s rows');
});

test('inputs sent one after another take the next seq and the next position each, the reads after each row a replica\'s a block behind it, and what is sent after the close row is refused', async (t) => {
  for (const behind of [1, 2, 4, 8]) {
    const w = await inputSession(t);
    if (!w) return;
    w.chain.behindSends(WALLET, behind);
    for (const position of [0, 1, 2]) {
      assert.deepEqual(await w.session.sendInput(`input ${position}`), { orderId: w.sr.orderId, position }, String(behind));
    }
    assert.deepEqual(w.rows().map((row) => Number(readBe(row, 1, 8))), [0, 1, 2], String(behind));
    assert.deepEqual((await w.session.getStatus()).inputs, 3, String(behind));
    await w.session.close(false);
    await assert.rejects(w.session.sendInput('after the close'), (e) => e instanceof SessionError && e.reason === 'closed', String(behind));
    assert.deepEqual(w.chain.sentNames(), Array(4).fill('addInput'), String(behind));
  }
});

test('an input row\'s checksum is the input row\'s digest of its text at its seq: the same text at another seq has another', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  await w.session.sendInput('the same text');
  await w.session.sendInput('the same text');
  const [first, second] = w.rows();
  for (const [seq, row] of [[0, first], [1, second]]) {
    assert.equal(bytesToHex(row.subarray(17, 49)), bytesToHex(await inputRowDigest(w.key, w.order, seq, utf8Bytes('the same text'))), String(seq));
  }
  assert.notEqual(bytesToHex(first.subarray(17, 49)), bytesToHex(second.subarray(17, 49)));
});

test('an input of 260,432 bytes is one raw block (kind 2); one byte more is a UnixFS tree (kind 3)', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  await w.session.sendInput('a'.repeat(260432));
  await w.session.sendInput('a'.repeat(260433));
  assert.deepEqual(w.rows().map((row) => row[49]), [2, 3]);
});

test('an input sent before the start waits for it', async (t) => {
  const w = await inputSession(t, { start: false });
  if (!w) return;
  const at = w.clock.now() + 20;
  let started = false;
  w.clock.waits.push((now) => {
    if (now >= at && !started) {
      started = true;
      w.start();
    }
  });
  assert.deepEqual(await w.session.sendInput('early'), { orderId: w.sr.orderId, position: 0 });
  assert.ok(w.clock.now() >= at);
});

test('two rows bought and two inputs: the second input is refused, the close row\'s place kept', async (t) => {
  const w = await inputSession(t, { admitted: 2 });
  if (!w) return;
  await w.session.sendInput('one');
  await assert.rejects(w.session.sendInput('two'), (e) => e instanceof SessionError && e.reason === 'rows-used' && /the rows of this purchase are used/.test(e.message));
  assert.equal(w.rows().length, 1);
});

test('a row outside the layouts (answered with code 50) takes no seq: the input after it carries the seq expected', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  w.input(hexToBytes(w.sr.session.inputs[0].row));
  w.mine();
  assert.deepEqual(await w.session.sendInput('after'), { orderId: w.sr.orderId, position: 1 });
  assert.equal(readBe(w.rows()[1], 1, 8), 0n);
});

test('an answer to an input\'s send that is lost leaves one row', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  w.chain.lostAnswers = 1;
  assert.deepEqual(await w.session.sendInput('once'), { orderId: w.sr.orderId, position: 0 });
  assert.equal(w.rows().length, 1);
});

test('an API that answers another CID, and one that takes no add for ten minutes: no row', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  w.kubo.answers = ['bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'];
  await assert.rejects(w.session.sendInput('named otherwise'), (e) => e instanceof ipfs.StorageRefused && /the pointer rule gives them/.test(e.message));
  w.kubo.answers = Array(200).fill(500);
  await assert.rejects(w.session.sendInput('not taken'), (e) => e instanceof ipfs.StorageRefused && /took no add for 600 s/.test(e.message));
  assert.equal(w.rows().length, 0);
});

test('an input inside the last SEND_CUTOFF_SECONDS of the order: nothing is sent', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  w.mine(w.session.end - SEND_CUTOFF_SECONDS - w.clock.now());
  await assert.rejects(w.session.sendInput('late'), (e) => e instanceof SessionError && /gets a late notice, and nothing was sent/.test(e.message));
  assert.equal(w.rows().length, 0);
});

test('an input whose add ends at or past the input cutoff is not sent: the head\'s time is read once more after the add', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  // The read before the seal stands 100 s before the cutoff; the API answers
  // 503 for 40 tries 5 s apart before it takes the add.
  w.mine(w.session.end - SEND_CUTOFF_SECONDS - 100 - w.clock.now());
  w.kubo.answers = Array(40).fill(503);
  await assert.rejects(w.session.sendInput('added late'), (e) => e instanceof SessionError && /gets a late notice, and nothing was sent/.test(e.message));
  assert.equal(w.kubo.added.length, 1, 'the input was added');
  assert.ok(w.chain.blocks[w.chain.head].timestamp >= w.session.end - SEND_CUTOFF_SECONDS);
  assert.equal(w.rows().length, 0);
  assert.deepEqual(w.chain.sentNames(), []);
});

test('an input is decided on a read of the session made for it that stood: after a read that fails, after one a replica behind answers below the handle\'s own landed row, and with a read in flight from before the call, the next input carries the next seq', async (t) => {
  for (const road of ['failed', 'behind', 'in flight']) {
    const w = await inputSession(t);
    if (!w) return;
    const sessionOf = w.pox.iface.getFunction('sessionOf').selector;
    const isSessionOf = (method, params) => method === 'eth_call' && String(params[0].data).startsWith(sessionOf);
    if (road === 'failed') {
      await w.session.sendInput('a');
      const answer = w.chain.answer.bind(w.chain);
      let failing = 1;
      w.chain.answer = (method, params, index) => {
        if (failing && isSessionOf(method, params)) {
          failing = 0;
          throw rpcError(-32005, 'the node is out of its request quota');
        }
        return answer(method, params, index);
      };
      await w.session.sendInput('b');
    } else if (road === 'behind') {
      await w.session.sendInput('a');
      const landed = w.chain.blocks.findIndex((block) => block.logs.some((log) => {
        try { return w.pox.iface.parseLog(log).name === 'InputRow'; } catch (e) { return false; }
      }));
      // Every read is answered by a replica whose head is the block before
      // the row's, and moves on with the chain.
      w.chain.replicas[1].lag = w.chain.head - (landed - 1);
      w.chain.route = () => 1;
      await w.session.sendInput('b');
    } else {
      // The handle's read in flight takes its head and waits for sessionOf;
      // another handle's input lands meanwhile, and the handle's input is
      // asked for while that read is still in flight.
      const other = await EthernityCloudSession.create(w.runner, w.record);
      let release = null;
      const gate = new Promise((resolve) => { release = resolve; });
      let held = false;
      const send = w.provider._send.bind(w.provider);
      w.provider._send = async (payload) => {
        if (!held && [payload].flat().some((request) => isSessionOf(request.method, request.params))) {
          held = true;
          await gate;
        }
        return send(payload);
      };
      const polled = w.session.pollOutputs();
      while (!held) await new Promise((resolve) => { setTimeout(resolve, 5); });
      await other.sendInput('a');
      const sent = w.session.sendInput('b');
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      release();
      await polled;
      await sent;
    }
    assert.deepEqual(w.rows().map((row) => readBe(row, 1, 8)), [0n, 1n], road);
  }
});

test('an input is sent on a read of the state and the rows alone: an output\'s object no endpoint answers yet does not hold it back', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  const digest = ethers.getBytes(ethers.sha256(ethers.toUtf8Bytes('an object no endpoint answers yet')));
  const cid = ipfs.pointerCid(2, digest);
  w.output(await w.row(0, { ack: NO_INPUT_ACK, digest }));
  w.mine();
  let asked = false;
  const fetch = w.kubo.fetch.bind(w.kubo);
  w.kubo.fetch = async (url, init) => {
    if (String(url).includes(cid)) {
      asked = true;
      await new Promise((resolve) => { setTimeout(resolve, 1500); });
    }
    return fetch(url, init);
  };
  assert.deepEqual(await w.session.sendInput('not held back'), { orderId: w.sr.orderId, position: 0 });
  assert.equal(asked, false, 'no endpoint was asked for the object');
  assert.equal(w.rows().length, 1);
  assert.equal(w.session.outputRows.length, 1, 'the row is read');
});

test('past MAX_SESSION_MESSAGES inputs of the order, counted over its rows, nothing is sent', async (t) => {
  const w = await inputSession(t, { admitted: MAX_SESSION_MESSAGES + 4 });
  if (!w) return;
  for (let seq = 0; seq < MAX_SESSION_MESSAGES; seq += 1) {
    w.input(await inputRow({ seq, checksum: await inputRowDigest(w.key, w.order, seq, utf8Bytes(`input ${seq}`)), kind: 2, digest: await sha256(utf8Bytes(`object ${seq}`)), key: w.key, order: w.order }));
  }
  w.mine();
  await assert.rejects(w.session.sendInput('one more'), (e) => e instanceof SessionError && /holds its 256 messages/.test(e.message));
  assert.equal(w.rows().length, MAX_SESSION_MESSAGES);
});

test('a message above messageMaxBytes of the set in force is told and sent; past SESSION_BYTES together is told', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  w.chain.model(w.record.contracts.matching).state.sets[0][30] = 1000;
  w.mine();
  await w.session.sendInput('x'.repeat(2000));
  assert.match(texts(w), /This message of \d+ bytes is above the 1000 bytes the validators check: if it does not reach the program, the session is paid for up to its end\./);
  assert.equal(w.rows().length, 1);
  assert.equal(sizeText(10, 100, 5), 'This message of 10 bytes is above the 5 bytes the validators check: if it does not reach the program, the session is paid for up to its end.');
  assert.equal(sizeText(10, 100, 50), null);
});

test('without an IPFS API of the caller\'s own no input is sent', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  const intake = new ipfs.Storage(w.clock);
  intake.initializeIntake('bloxberg_testnet');
  w.session.record.storage = intake;
  await assert.rejects(w.session.sendInput('nowhere'), (e) => e instanceof SessionError && e.message === NO_INPUT_STORAGE);
  assert.equal(w.rows().length, 0);
});

test('a session whose request buys fewer than two rows in each direction is refused before anything is sent', async () => {
  const runner = new EthernityCloudRunner(TOKEN, { privateKey: KEY, provider: { getNetwork: async () => ({ chainId: 8995n }) } });
  runner.dispatchECEvent = () => {};
  await runner.initializeStorage('http://127.0.0.1:9');
  await assert.rejects(
    runner.runSession({ execution: { durationHours: 1 } }, 'demo', 'code', '', null, { v2: { relaysPerHour: 1 } }),
    (e) => e instanceof TermsRefused && /1 x 1 = 1 here, and a session takes 2 at least/.test(e.message)
  );
});

test('the stand-in refuses each row of reading.refused whose first byte is 0x02 "close row invalid" and a close row of 513 bytes "row invalid", through the runner\'s sender; close-with-depth lands and records its block\'s time', async (t) => {
  const w = await inputSession(t);
  if (!w) return;
  const pox = w.record.poxContract.getContract();
  const reads = w.runner.chainReads();
  const closeRowAt = async (block) => Number(await reads.call(block, pox, 'orderCloseRowAt', w.sr.orderId));
  const send = (row) => w.runner.sender().send({
    what: 'The input row',
    build: async () => ({ to: await pox.getAddress(), data: pox.interface.encodeFunctionData('addInput', [w.sr.orderId, row]) }),
    effect: async (block) => (await closeRowAt(block)) !== 0
  });
  const session = () => {
    const o = w.pox.state.orders[w.sr.orderId];
    return [o.sessionStatus, o.session.inputs, o.session.inputHead];
  };
  const before = session();
  for (const name of ['close-short', 'close-ten-bytes', 'close-other-order']) {
    const c = w.sr.reading.refused.find((r) => r.name === name);
    await assert.rejects(send(hexToBytes(c.row)), (e) => e instanceof SendRefused && e.reason.includes('close row invalid'), name);
  }
  const long = new Uint8Array(513);
  long.set(hexToBytes(w.sr.suite2Inputs.accepted.find((c) => c.name === 'close').row));
  await assert.rejects(send(long), (e) => e instanceof SendRefused && e.reason.includes('row invalid') && !e.reason.includes('close row invalid'));
  w.mine();
  assert.deepEqual(session(), before);
  assert.equal(before[0], 1);
  assert.equal(await closeRowAt(w.chain.head), 0);
  assert.equal(w.rows().length, 0);
  await send(hexToBytes(w.sr.suite2Inputs.accepted.find((c) => c.name === 'close-with-depth').row));
  const [row] = w.chain.blocks.filter((b) => b.logs.some((log) => { try { return w.pox.iface.parseLog(log).name === 'InputRow'; } catch (e) { return false; } }));
  assert.equal(session()[0], 2);
  assert.equal(await closeRowAt(w.chain.head), row.timestamp);
  assert.equal(w.rows().length, 1);
});
