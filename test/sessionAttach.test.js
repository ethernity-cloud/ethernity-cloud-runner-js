// attachSession and listSessions: a session order of this wallet taken up by
// a runner that made none of it, its account the signer's own and no
// securelock named; its request read from its strings in their block, a
// session's by getDORequestImages; the trustedzone build its start verifies
// under, the newest first and then the name's list from its first; its
// handles the order's input rows; an OPEN order approved, or not with
// approve false or where the wallet's user refuses it, and no other order;
// an order that ended unapproved, too
// near its end (its rejection refused by the wallet's user or by a node; its
// rejection or its request's cancel not sent, for the fee ceiling or the
// node's answer to its estimate), or approved by another send; the call that
// serves a request whose keys are not held; the bill told of an order that
// is PROCESSING; the sessions the wallet's listed requests name.
// The chain is the stand-in (test/helpers/sessionWorld.js), its registry
// key-set.json's.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { CHALLENGE_CID, NODE, sessionWorld } from './helpers/sessionWorld.js';
import { IMAGE_CID, KEY, TOKEN, TRUSTEDZONE, WALLET, ZONE_CID } from './helpers/runnerWorld.js';
import { placeOrder } from './helpers/poxModels.js';
import { askingWallet } from './helpers/askingWallet.js';
import { Revert, noText, rpcError } from './helpers/chainStandIn.js';
import { CEILING_SENTENCE, feeRisesAfter, underCeiling } from './helpers/feeCeiling.js';
import { unsent } from './helpers/unsentSends.js';
import { storedOf } from './helpers/resultStandIn.js';
import EthernityCloudRunner, {
  APPROVAL_REFUSED, CAME_BACK, CAME_BACK_LESS, CHAIN_POLL_SECONDS, ENDED_STANDS, ENDED_UNAPPROVED, KEYS_CANCEL, KEYS_NOT_HELD, KEYS_TERMINATE,
  NOT_APPROVED, NoNodeError, RequestError, STAYS_BOOKED, TOO_NEAR_BOOKED, TOO_NEAR_CANCELLED
} from '../runner.js';
import { MemoryResultKeyStore, configureResultKeyStore, openResultKeyStore } from '../resultKeyStore.js';
import { hexToBytes } from '../suite2Crypto.js';
import { FeeCeilingError, SendRefused } from '../sends.js';
import { CLOSE_BILLS, SessionError, WAITS_FOR_APPROVAL } from '../session.js';
import { REQUEST_AVAILABLE, REQUEST_BOOKED, REQUEST_CANCELED } from '../requestTerms.js';
import { ECLog } from '../enums.js';

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore(), seal: 'none' }));

const BUILD_A = 'bafkreitrustedzonebuildaofthetestworldxxxxxxxxxxxxxxxxxxxxx';

// A world of order 7's session, its start of the vectors landed, and a new
// runner of the same wallet on its chain that made none of it, whose key
// ring holds the request's keys; `registry(state)` sets the registry's
// trustedzone builds.
const attaching = async (t, { status = 1, registry = null, keys = true } = {}) => {
  const sr = specOrSkip(t, 'session-rows.json');
  const ks = specOrSkip(t, 'key-set.json');
  if (!sr || !ks) return null;
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const w = await sessionWorld(t, { sr, keyPem, keySets: ks, status, create: false });
  const zone = w.chain.model(w.record.contracts.imageRegistry).state;
  if (registry) registry(zone, keyPem, ks);
  else zone.zone[1] = keyPem;
  if (status === 1) {
    w.start();
    w.mine();
  }
  const runner = new EthernityCloudRunner(TOKEN, { privateKey: KEY, provider: w.provider, contracts: { pox: ethers.getAddress(sr.pox), token: TOKEN } });
  runner.clock = w.clock;
  runner.events = [];
  runner.dispatchECEvent = (message, level) => runner.events.push([message, level]);
  await runner.initializeStorage('http://kubo.invalid:5001');
  if (keys) await (await runner.keyRing()).keep(CHALLENGE_CID, { clientChallenge: sr.suite2Session.challenge, seed: new Uint8Array(32) });
  w.fresh = runner;
  w.sr = sr;
  return w;
};

test('a runner that made none of a session takes it up: the signer\'s own account, no securelock named, its rows and its inputs', async (t) => {
  const w = await attaching(t);
  if (!w) return;
  assert.equal(w.fresh.attachSession.length, 1, 'attachSession takes the order alone');
  const session = await w.fresh.attachSession(w.sr.orderId);
  assert.equal(session.record.account, await w.fresh.pox.getSigner().getAddress());
  w.output(await w.row(0, { ack: 0n }));
  w.mine();
  const handle = await session.sendInput('taken up');
  assert.deepEqual(handle, { orderId: w.sr.orderId, position: 0 });
  assert.equal((await session.awaitOutput(handle, 60)).position, 0);
  assert.deepEqual(await session.handles(), [handle]);
  assert.equal(session.record.trustedZone.imageHash, ZONE_CID);
  assert.equal(session.record.secureLock.imageHash, IMAGE_CID);
});

test('the handles of a session taken up are the input rows the order holds, its close row\'s but', async (t) => {
  const w = await attaching(t);
  if (!w) return;
  const v = w.sr.suite2Outputs.answers.vectors;
  for (const r of v.rows) w.input(hexToBytes(r.row));
  w.input(hexToBytes(w.sr.suite2Inputs.accepted.find((c) => c.name === 'close').row));
  w.mine();
  const session = await w.fresh.attachSession(w.sr.orderId);
  assert.deepEqual(await session.handles(), v.rows.map((r) => r.handle));
});

test('a trustedzone build registered under the name while the session runs: the build the start verifies under is taken', async (t) => {
  const { default: jsrsasign } = await import('jsrsasign');
  const otherPem = jsrsasign.KEYUTIL.getPEM(jsrsasign.KEYUTIL.generateKeypair('EC', 'secp384r1').pubKeyObj);
  const w = await attaching(t, {
    registry: (zone, keyPem, ks) => {
      zone.builds[TRUSTEDZONE] = [[BUILD_A, keyPem], [ZONE_CID, otherPem]];
      zone.zone = [ZONE_CID, otherPem, ''];
      zone.keySetOf[BUILD_A] = ks.vectors.images.trustedzone.value;
    }
  });
  if (!w) return;
  const session = await w.fresh.attachSession(w.sr.orderId);
  const handle = await session.sendInput('sealed for the build of the start');
  assert.equal(session.start.taskWallet.toLowerCase(), w.sr.session.taskWallet);
  assert.equal(session.record.trustedZone.imageHash, BUILD_A);
  assert.equal(session.record.trustedZone.certificate, w.record.trustedZone.certificate);
  assert.equal(w.kubo.added.length, 1);
  assert.equal(w.kubo.added[0][12], 0x04, 'a session input sealed to the build\'s key set');
  assert.deepEqual(handle, { orderId: w.sr.orderId, position: 0 });
});

test('a start that verifies under no build of the name is refused', async (t) => {
  const { default: jsrsasign } = await import('jsrsasign');
  const otherPem = jsrsasign.KEYUTIL.getPEM(jsrsasign.KEYUTIL.generateKeypair('EC', 'secp384r1').pubKeyObj);
  const w = await attaching(t, { registry: (zone) => { zone.zone = [ZONE_CID, otherPem, '']; zone.builds[TRUSTEDZONE] = [[ZONE_CID, otherPem]]; } });
  if (!w) return;
  const session = await w.fresh.attachSession(w.sr.orderId);
  assert.deepEqual(await session.pollOutputs(), []);
  assert.equal(session.startRefusal, 'der');
});

test('an order of another wallet, a request of no session and keys not held are refused; an OPEN order is approved', async (t) => {
  const w = await attaching(t, { keys: false });
  if (!w) return;
  await assert.rejects(w.fresh.attachSession(w.sr.orderId), (e) => e instanceof RequestError && e.message === KEYS_NOT_HELD(0, openResultKeyStore().location(), KEYS_TERMINATE(w.sr.orderId)));
  await assert.rejects(w.fresh.attachSession(0), /Order 0 is not of this wallet/);
  w.pox.state.requests[0].session = false;
  w.mine();
  await assert.rejects(w.fresh.attachSession(w.sr.orderId), /is not a session's: its request 0 names no session/);

  const open = await attaching(t, { status: 0 });
  const session = await open.fresh.attachSession(open.sr.orderId);
  assert.equal(open.pox.state.orders[open.sr.orderId].status, 1);
  assert.ok(open.pox.state.orders[open.sr.orderId].approvedAt);
  assert.equal(session.orderId, open.sr.orderId);
});

test('attachSession tells CLOSE_BILLS at WARNING once of an order that is PROCESSING, once after the approval of an OPEN order it approves, and not of an order that has ended', async (t) => {
  const w = await attaching(t);
  if (!w) return;
  const text = CLOSE_BILLS(w.sr.orderId, 1);
  const bills = (runner) => runner.events.filter(([message]) => message === text);
  await w.fresh.attachSession(w.sr.orderId);
  assert.deepEqual(bills(w.fresh), [[text, ECLog.WARNING]]);

  const open = await attaching(t, { status: 0 });
  await open.fresh.attachSession(open.sr.orderId);
  assert.deepEqual(bills(open.fresh), [[text, ECLog.WARNING]]);
  const approved = open.fresh.events.findIndex(([message]) => message === `Order ${open.sr.orderId} is approved.`);
  assert.ok(approved !== -1 && approved < open.fresh.events.findIndex(([message]) => message === text));

  const ended = await attaching(t);
  ended.result(new TextEncoder().encode('v3:the stored result'));
  ended.mine();
  await ended.fresh.attachSession(ended.sr.orderId);
  assert.deepEqual(bills(ended.fresh), []);
});

test('listSessions names the wallet\'s session requests whose order is PROCESSING', async (t) => {
  const w = await attaching(t);
  if (!w) return;
  const listed = await w.fresh.listSessions();
  assert.deepEqual(listed.map((entry) => [entry.doRequestId, entry.orderId, entry.session, entry.orderStatus]), [[0, w.sr.orderId, true, 1]]);
  w.terminate();
  w.result(new TextEncoder().encode('v3:the stored result'));
  w.mine();
  assert.deepEqual(await w.fresh.listSessions(), []);
});

// ---- the order named, and no other ----

// The first hand-over of a transaction of the PoX's `name`, where `act(ctx)`
// is put first in the next block, as another wallet's send.
const before = (w, name, act) => {
  let done = false;
  w.chain.sendHooks.push((hash, handed, tx) => {
    if (done || w.chain.model(tx.to).iface.parseTransaction({ data: tx.data }).name !== name) return null;
    done = true;
    w.chain.actions.push(act);
    return null;
  });
};

// The PoX's `name` of `args` sent by `from` in the block of `ctx`.
const sendOf = (w, name, args, from, ctx) => w.pox.sends[name](w.pox.state, args, {
  from: from.toLowerCase(), gasPrice: null, timestamp: ctx.timestamp, block: ctx.block, model: (address) => w.chain.model(address),
  emit: (event, values) => ctx.emit(w.pox.address, event, values)
});

const OTHER_NODE = ethers.getAddress(`0x${'55'.repeat(20)}`);

// The world's OPEN order whose end lies 1,000 s ahead: too near to run its
// start time-out of 900 s and the margin of 600 s.
const tooNear = async (t) => {
  const w = await attaching(t, { status: 0 });
  if (!w) return null;
  w.mine(w.pox.state.orders[w.sr.orderId].placedAt + 3600 - 1000 - w.clock.now());
  return w;
};

test('attachSession(order, { approve: false }) of an OPEN order sends nothing and tells NOT_APPROVED; its handle sends nothing until the order is approved, and its start deadline counts from the approval', async (t) => {
  const w = await attaching(t, { status: 0 });
  if (!w) return;
  const id = w.sr.orderId;
  const session = await w.fresh.attachSession(id, { approve: false });
  assert.equal(w.fresh.attachSession.length, 1);
  assert.deepEqual(w.chain.sentNames(), []);
  assert.deepEqual(w.fresh.events.filter(([message]) => message === NOT_APPROVED(id)), [[NOT_APPROVED(id), ECLog.WARNING]]);
  assert.equal(NOT_APPROVED(7), 'Order 7 waits for its approval and was not approved: its handle sends nothing until the order is approved, which attachSession(7) does.');
  assert.ok(!w.fresh.events.some(([message]) => message === CLOSE_BILLS(id, 1)));
  await assert.rejects(session.sendInput('early'), (e) => e instanceof SessionError && e.message === WAITS_FOR_APPROVAL(id));
  await assert.rejects(session.close(), (e) => e instanceof SessionError && e.message === WAITS_FOR_APPROVAL(id));
  assert.equal(WAITS_FOR_APPROVAL(7), 'Order 7 waits for its approval: nothing was sent. attachSession(7) approves it.');
  assert.deepEqual(w.chain.sentNames(), []);
  w.mine(100);
  w.chain.actions.push((ctx) => sendOf(w, '_approveOrder', [BigInt(id)], NODE, ctx));
  w.mine();
  w.start();
  w.mine();
  const { approvedAt } = w.pox.state.orders[id];
  assert.deepEqual(await session.sendInput('approved'), { orderId: id, position: 0 });
  assert.equal(session.approvedAt, approvedAt);
  assert.equal(session.startDeadline, approvedAt + 900 + 1);
});

test('sendInput() and close() of a handle whose order ended unapproved, after the attach that did not approve it or before it, end with the text of such an order and what stands of its request, and send nothing', async (t) => {
  const credit = 3n * 10n ** 14n;
  // Who rejects the OPEN order once its start time-out has passed, what then
  // happens to its request, and what stands of it. An order another sender
  // expired keeps its request booked.
  for (const [by, then, stands] of [
    [NODE, null, () => ENDED_STANDS[REQUEST_CANCELED](0, 0, CAME_BACK_LESS(7, 10n ** 18n - credit, credit))],
    [WALLET, null, () => ENDED_STANDS[REQUEST_AVAILABLE](0)],
    [WALLET, 'placed', (w) => ENDED_STANDS[REQUEST_BOOKED](0, w.pox.state.orders.length - 1)],
    [WALLET, 'cancelled', () => ENDED_STANDS[REQUEST_CANCELED](0, 0, CAME_BACK)],
    [null, 'expired', () => STAYS_BOOKED(7)]
  ]) {
    for (const attachFirst of [true, false]) {
      const w = await attaching(t, { status: 0 });
      if (!w) return;
      const id = w.sr.orderId;
      assert.equal(id, 7);
      const name = `${by} ${then} ${attachFirst}`;
      let session = attachFirst ? await w.fresh.attachSession(id, { approve: false }) : null;
      w.mine(900);
      w.pox.state.nodeCredit = credit;
      if (then === 'expired') Object.assign(w.pox.state.orders[id], { status: 3, outcome: 3 });
      else w.chain.sendAs(by, w.pox.address, 'rejectOrder', [id]);
      if (then === 'cancelled') w.chain.sendAs(by, w.pox.address, '_cancelDORequest', [0]);
      w.mine();
      if (then === 'placed') w.chain.actions.push((ctx) => placeOrder(w.pox, 0, OTHER_NODE, ctx.timestamp));
      w.mine();
      if (!attachFirst) session = await w.fresh.attachSession(id, { approve: false });
      for (const call of [() => session.sendInput('late'), () => session.close(), () => session.close(false)]) {
        const error = await call().catch((e) => e);
        assert.ok(error instanceof RequestError, `${name}: ${error && error.message}`);
        const block = Number(/At block (\d+) request 0 /.exec(error.message)[1]);
        assert.equal(error.message, `${ENDED_UNAPPROVED(id, block, 0, 'nothing was sent')}${stands(w)}`, name);
        assert.deepEqual([error.doRequestId, error.orderId], [0, id]);
      }
      assert.deepEqual(w.chain.sentNames(), [], name);
    }
  }
  assert.equal(`${ENDED_UNAPPROVED(7, 12, 0, 'nothing was sent')}${ENDED_STANDS[REQUEST_AVAILABLE](0)}`, 'Order 7 ended unapproved: nothing was sent. At block 12 request 0 is AVAILABLE with its escrow: listRequests() names the order a node places on it, and cancelRequest(0) returns the escrow.');
  assert.equal(STAYS_BOOKED(7), 'stays booked by that order: settlement(7) reads what was decided of it.');
});

test('the attach of a session whose order has ended with its result gives its handle and sends nothing, whatever approve, and its close() answers the summary; so does the attach of an order CANCELED', async (t) => {
  for (const approve of [true, false]) {
    const w = await attaching(t);
    if (!w) return;
    const { stored, resultTxt, cid } = await storedOf({ clientChallenge: w.sr.suite2Session.challenge, seed: new Uint8Array(32) }, w.sr.orderId, w.sr.chainId, w.sr.pox, {
      head: w.sr.suite2Session.start.startHead.slice(2), outputs: '0', status: '00', text: 'the session\'s summary'
    });
    w.serve(cid, resultTxt);
    w.result(stored);
    w.mine();
    const session = await w.fresh.attachSession(w.sr.orderId, { approve });
    assert.deepEqual(w.chain.sentNames(), [], String(approve));
    const summary = await session.close();
    assert.equal(summary.result, 'the session\'s summary', String(approve));
    assert.deepEqual(w.chain.sentNames(), [], String(approve));
    assert.ok(!w.fresh.events.some(([message]) => message === CLOSE_BILLS(w.sr.orderId, 1)), String(approve));
  }
  const canceled = await attaching(t, { status: 0 });
  Object.assign(canceled.pox.state.orders[canceled.sr.orderId], { status: 3, outcome: 4 });
  canceled.mine();
  const session = await canceled.fresh.attachSession(canceled.sr.orderId);
  assert.equal(session.orderId, canceled.sr.orderId);
  assert.deepEqual(canceled.chain.sentNames(), []);
});

test('an OPEN order rejected while the attach\'s approval is on its way ends the call with ENDED_UNAPPROVED and what stands of its request, waits for no other order and cancels nothing', async (t) => {
  for (const placed of [false, true]) {
    const w = await attaching(t, { status: 0 });
    if (!w) return;
    const id = w.sr.orderId;
    // The order's start time-out has passed: its node may reject it.
    w.mine(900);
    before(w, '_approveOrder', (ctx) => {
      sendOf(w, 'rejectOrder', [BigInt(id)], NODE, ctx);
      if (placed) placeOrder(w.pox, 0, OTHER_NODE, ctx.timestamp);
    });
    const error = await w.fresh.attachSession(id).catch((e) => e);
    assert.ok(error instanceof RequestError, String(placed));
    const block = Number(/At block (\d+) request 0 /.exec(error.message)[1]);
    const other = w.pox.state.orders.length - 1;
    const stands = placed ? ENDED_STANDS[REQUEST_BOOKED](0, other) : ENDED_STANDS[REQUEST_AVAILABLE](0);
    assert.equal(error.message, `${ENDED_UNAPPROVED(id, block, 0)}${stands}`, String(placed));
    assert.deepEqual([error.doRequestId, error.orderId], [0, id]);
    assert.deepEqual(w.chain.sentNames(), ['_approveOrder'], 'one approval, of the order named');
    assert.equal(w.pox.state.requests[0].status, placed ? 1 : 0, 'nothing cancelled');
  }
  assert.equal(`${ENDED_UNAPPROVED(7, 12, 0)}${ENDED_STANDS[REQUEST_AVAILABLE](0)}`, 'Order 7 ended unapproved: attachSession() approves no other order and makes no handle. At block 12 request 0 is AVAILABLE with its escrow: listRequests() names the order a node places on it, and cancelRequest(0) returns the escrow.');
  assert.equal(ENDED_STANDS[REQUEST_BOOKED](0, 9), 'is booked by order 9: attachSession(9) approves it and gives its handle.');
});

test('an OPEN order whose node\'s credited rejection ends its request ahead of the attach\'s approval, or of its rejection of an order too near, ends attachSession with what came back: no handle, and no cancel is sent', async (t) => {
  const credit = 3n * 10n ** 14n;
  for (const near of [false, true]) {
    const w = near ? await tooNear(t) : await attaching(t, { status: 0 });
    if (!w) return;
    const id = w.sr.orderId;
    if (!near) w.mine(900);
    w.pox.state.nodeCredit = credit;
    const send = near ? 'rejectOrder' : '_approveOrder';
    w.chain.aheadOf(send, () => w.chain.sendAs(NODE, w.pox.address, 'rejectOrder', [id]));
    const error = await w.fresh.attachSession(id).catch((e) => e);
    const came = CAME_BACK_LESS(id, 10n ** 18n - credit, credit);
    assert.ok(error instanceof RequestError, error && error.message);
    assert.equal(error instanceof NoNodeError, near);
    const block = near ? null : Number(/At block (\d+) request 0 /.exec(error.message)[1]);
    assert.equal(error.message, near ? TOO_NEAR_CANCELLED(id, 0, came) : `${ENDED_UNAPPROVED(id, block, 0)}${ENDED_STANDS[REQUEST_CANCELED](0, id, came)}`);
    assert.deepEqual([error.doRequestId, error.orderId], [0, id]);
    assert.deepEqual(w.chain.sentNames(), [send]);
    assert.equal(w.pox.state.requests[0].status, 2);
  }
  assert.equal(ENDED_STANDS[REQUEST_CANCELED](0, 7, CAME_BACK), 'is canceled: its escrow is in your balance inside the PoX.');
});

// Request 0's image string names the trustedzone `name`: its strings logged
// again in a new block, its createdBlock.
const renamed = (w, name) => {
  w.chain.actions.push((ctx) => {
    const request = w.pox.state.requests[0];
    const fields = request.strings[0].split(':');
    fields[2] = name;
    request.strings = [fields.join(':'), ...request.strings.slice(1)];
    request.createdBlock = ctx.block;
    ctx.emit(w.pox.address, 'DORequestData', [0, ...request.strings]);
  });
  w.mine();
};

test('an attach holds the trustedzone its request names to the network before the approval: an -unsafe one on a network that is not, and one without the suffix on an -unsafe network, approve nothing', async (t) => {
  const attested = await attaching(t, { status: 0 });
  if (!attested) return;
  renamed(attested, `${TRUSTEDZONE}-unsafe`);
  await assert.rejects(attested.fresh.attachSession(attested.sr.orderId), (e) => e.message === `${TRUSTEDZONE}-unsafe runs without a CAS: run it on the -unsafe network, setNetwork('BLOXBERG', 'TESTNET_UNSAFE')`);
  assert.deepEqual(attested.chain.sentNames(), []);
  assert.equal(attested.pox.state.orders[attested.sr.orderId].status, 0);
  const unsafe = await attaching(t, { status: 0 });
  await unsafe.fresh.setNetwork('BLOXBERG', 'TESTNET_UNSAFE', { pox: ethers.getAddress(unsafe.sr.pox), token: TOKEN });
  await assert.rejects(unsafe.fresh.attachSession(unsafe.sr.orderId), (e) => e.message.includes(`runs only -unsafe trustedzones, and ${TRUSTEDZONE} is provisioned by a CAS`));
  assert.deepEqual(unsafe.chain.sentNames(), []);
  assert.equal(unsafe.pox.state.orders[unsafe.sr.orderId].status, 0);
});

test('the road of an attach\'s trustedzone is kept with its handle: its input\'s key set is read on that road after the runner is set to another network', async (t) => {
  const w = await attaching(t, { registry: (zone, keyPem) => { zone.builds[`${TRUSTEDZONE}-unsafe`] = [[ZONE_CID, keyPem]]; } });
  if (!w) return;
  renamed(w, `${TRUSTEDZONE}-unsafe`);
  const contracts = { pox: ethers.getAddress(w.sr.pox), token: TOKEN };
  await w.fresh.setNetwork('BLOXBERG', 'TESTNET_UNSAFE', contracts);
  const session = await w.fresh.attachSession(w.sr.orderId);
  assert.equal(session.record.trustedZone.unsafe, true);
  await w.fresh.setNetwork('BLOXBERG', 'TESTNET', contracts);
  const roads = [];
  const keySetOf = w.fresh.keySetOf.bind(w.fresh);
  w.fresh.keySetOf = (...args) => {
    roads.push(args[4]);
    return keySetOf(...args);
  };
  await session.sendInput('on the handle\'s road').catch(() => null);
  assert.deepEqual(roads, [true]);
});

// Once the attach has read the order's status, a reorganization gives
// request 0's id to another add, whose image string is `image`, a text or
// its bytes.
const givenToAnother = (w, image) => {
  const status = w.pox.iface.getFunction('getOrderStatus').selector;
  const answer = w.chain.answer.bind(w.chain);
  let moved = false;
  w.chain.answer = (method, params, index) => {
    const answered = answer(method, params, index);
    if (!moved && method === 'eth_call' && String(params[0].data).startsWith(status)) {
      moved = true;
      w.chain.actions.push((ctx) => {
        const request = w.pox.state.requests[0];
        request.createdBlock = ctx.block;
        request.strings = [image, ...request.strings.slice(1)];
        ctx.emit(w.pox.address, 'DORequestData', [0, ...request.strings]);
      });
      w.chain.mine();
    }
    return answered;
  };
};

// The runner's close() once the test's clock is `seconds` past its time now:
// a call that has not ended by then ends with the error of a closed runner.
const closedAfter = (w, seconds) => {
  const when = w.clock.now() + seconds;
  w.clock.waits.push((now) => { if (now >= when) w.fresh.close(); });
};

test('the attach\'s approval holds the request to the challenge the attach read, at the round\'s head: an id a reorganization gave to another request approves nothing', async (t) => {
  const w = await attaching(t, { status: 0 });
  if (!w) return;
  const id = w.sr.orderId;
  givenToAnother(w, `v3:${IMAGE_CID}:${TRUSTEDZONE}:QmOtherCompose:bafkreianotherchallengeofanotherrequestxxxxxxxxxxxxxxxxxxxx:`);
  const error = await w.fresh.attachSession(id).catch((e) => e);
  assert.ok(error instanceof RequestError, error && error.message);
  assert.ok(error.message.startsWith("The request's id names another request after a reorganization of the chain"), error.message);
  assert.deepEqual(w.chain.sentNames(), []);
  assert.equal(w.pox.state.orders[id].status, 0);
});

test('an id a reorganization gave to another request whose image string is no UTF-8 text approves nothing and ends the attach', async (t) => {
  const w = await attaching(t, { status: 0 });
  if (!w) return;
  const id = w.sr.orderId;
  givenToAnother(w, noText(`v3:${IMAGE_CID}:${TRUSTEDZONE}:QmOtherCompose:`, 'afkreianotherchallengeofanotherrequestxxxxxxxxxxxxxxxxxxxx:'));
  closedAfter(w, 120);
  const error = await w.fresh.attachSession(id).catch((e) => e);
  assert.ok(error instanceof RequestError, error && error.message);
  assert.ok(error.message.startsWith("The request's id names another request after a reorganization of the chain"), error.message);
  assert.deepEqual(w.chain.sentNames(), []);
  assert.equal(w.pox.state.orders[id].status, 0);
});

test('attachSession of an order whose request\'s payload string is no UTF-8 text and whose keys are not held ends with the error of keys not held and sends nothing', async (t) => {
  const w = await attaching(t, { status: 0, keys: false });
  if (!w) return;
  w.chain.actions.push((ctx) => {
    const request = w.pox.state.requests[0];
    const [image, , ...rest] = request.strings;
    Object.assign(request, { strings: [image, noText('v4:', `:${'0'.repeat(64)}`), ...rest], createdBlock: ctx.block });
    ctx.emit(w.pox.address, 'DORequestData', [0, ...request.strings]);
  });
  w.mine();
  closedAfter(w, 120);
  const error = await w.fresh.attachSession(w.sr.orderId).catch((e) => e);
  assert.ok(error instanceof RequestError, error && error.message);
  assert.equal(error.message, KEYS_NOT_HELD(0, openResultKeyStore().location(), KEYS_CANCEL(0)));
  assert.deepEqual([error.doRequestId, error.orderId], [0, w.sr.orderId]);
  assert.deepEqual(w.chain.sentNames(), []);
});

test('an approval of the attach the network refuses has the order read again CHAIN_POLL_SECONDS later', async (t) => {
  const w = await attaching(t, { status: 0 });
  if (!w) return;
  const id = w.sr.orderId;
  const refusedAt = [];
  const told = w.fresh.dispatchECEvent;
  w.fresh.dispatchECEvent = (message, level) => {
    if (message.startsWith(`The approval of order ${id} was refused (`)) refusedAt.push(w.clock.now());
    told(message, level);
  };
  const approve = w.pox.sends._approveOrder;
  w.pox.sends._approveOrder = (s, args, ctx) => {
    if (refusedAt.length < 2) throw new Revert('order must be open');
    return approve(s, args, ctx);
  };
  const session = await w.fresh.attachSession(id);
  assert.equal(session.orderId, id);
  assert.equal(refusedAt.length, 2);
  assert.ok(refusedAt[1] - refusedAt[0] >= CHAIN_POLL_SECONDS, `${refusedAt}`);
  assert.equal(w.pox.state.orders[id].status, 1);
});

test('an OPEN order another send approved and that has ended while the attach\'s approval is refused gets its handle and no CLOSE_BILLS', async (t) => {
  const w = await attaching(t, { status: 0 });
  if (!w) return;
  const id = w.sr.orderId;
  before(w, '_approveOrder', (ctx) => {
    sendOf(w, '_approveOrder', [BigInt(id)], NODE, ctx);
    Object.assign(w.pox.state.orders[id], { status: 2, resultAt: ctx.timestamp, resultBlock: ctx.block });
  });
  const session = await w.fresh.attachSession(id);
  assert.equal(session.orderId, id);
  assert.ok(w.fresh.events.some(([message]) => message.startsWith(`The approval of order ${id} was refused (`)));
  assert.ok(w.fresh.events.some(([message]) => message === `Order ${id} is approved.`));
  assert.ok(!w.fresh.events.some(([message]) => message === CLOSE_BILLS(id, 1)));
  assert.equal(session.approvedAt, w.pox.state.orders[id].approvedAt);
});

test('an order too near whose rejection is refused because another send approved it: nothing is cancelled, nothing says it is rejected, and attachSession makes its handle', async (t) => {
  const w = await tooNear(t);
  if (!w) return;
  const id = w.sr.orderId;
  before(w, 'rejectOrder', (ctx) => sendOf(w, '_approveOrder', [BigInt(id)], NODE, ctx));
  const session = await w.fresh.attachSession(id);
  assert.equal(session.orderId, id);
  assert.deepEqual(w.chain.sentNames(), ['rejectOrder']);
  assert.equal(w.pox.state.requests[0].status, 1);
  assert.ok(!w.fresh.events.some(([message]) => message.includes('it is rejected')));
  assert.deepEqual(w.fresh.events.filter(([message]) => message === CLOSE_BILLS(id, 1)), [[CLOSE_BILLS(id, 1), ECLog.WARNING]]);
});

test('an order too near whose rejection the wallet\'s user refuses ends attachSession with that refusal after one ask: the order stays OPEN, its request booked with its escrow', async (t) => {
  const w = await tooNear(t);
  if (!w) return;
  const id = w.sr.orderId;
  const wallet = askingWallet(w, w.fresh, ['rejectOrder']);
  const error = await w.fresh.attachSession(id).catch((e) => e);
  assert.ok(error instanceof SendRefused, error && error.message);
  assert.equal(error.message, `The rejection of order ${id}: the transaction was not taken (the wallet refused it). Nothing was sent.`);
  assert.deepEqual([error.byWallet, error.cause], [true, wallet.refusals[0]]);
  assert.deepEqual(wallet.asked, ['rejectOrder']);
  assert.deepEqual(w.chain.sentNames(), []);
  const [request] = w.pox.state.requests;
  assert.deepEqual([w.pox.state.orders[id].status, request.status, request.escrow], [0, 1, 10n ** 18n]);
});

test('an approval the wallet\'s user refuses ends attachSession after one ask with an error that names the order, which stands OPEN, and its request: no handle is made, and attachSession approves it once the user takes it', async (t) => {
  const w = await attaching(t, { status: 0 });
  if (!w) return;
  const id = w.sr.orderId;
  const wallet = askingWallet(w, w.fresh, ['_approveOrder']);
  const error = await w.fresh.attachSession(id).catch((e) => e);
  assert.ok(error instanceof RequestError && !(error instanceof NoNodeError), error && error.message);
  const refused = `The approval of order ${id}: the transaction was not taken (the wallet refused it). Nothing was sent.`;
  assert.equal(error.message, APPROVAL_REFUSED(refused, id, 0, 'attachSession'));
  assert.equal(APPROVAL_REFUSED('<refusal>', 7, 0, 'attachSession'), '<refusal> Order 7 of request 0 stands OPEN until it is approved or its start time-out passes, after which its node may reject it: attachSession(7) approves it, and cancelRequest(0) rejects it and cancels the request.');
  assert.deepEqual([error.doRequestId, error.orderId], [0, id]);
  assert.ok(error.cause instanceof SendRefused && error.cause.byWallet);
  assert.equal(error.cause.cause, wallet.refusals[0]);
  assert.deepEqual(wallet.asked, ['_approveOrder']);
  assert.deepEqual(w.chain.sentNames(), []);
  const [request] = w.pox.state.requests;
  assert.deepEqual([w.pox.state.orders[id].status, request.status, request.escrow], [0, 1, 10n ** 18n]);
  askingWallet(w, w.fresh, []);
  assert.equal((await w.fresh.attachSession(id)).orderId, id);
  assert.deepEqual(w.chain.sentNames(), ['_approveOrder']);
});

test('an order too near whose rejection a node refuses has it sent again by attachSession CHAIN_POLL_SECONDS later while the order stays OPEN', async (t) => {
  const w = await tooNear(t);
  if (!w) return;
  const id = w.sr.orderId;
  // The first three rejections handed over are refused by the node, which
  // takes the fourth.
  const handed = [];
  w.chain.sendHooks.push((hash, before, tx) => {
    if (w.pox.iface.parseTransaction({ data: tx.data }).name !== 'rejectOrder') return null;
    handed.push(w.clock.now());
    if (handed.length <= 3) throw rpcError(-32000, 'insufficient funds for gas * price + value');
    return null;
  });
  const error = await w.fresh.attachSession(id).catch((e) => e);
  assert.ok(error instanceof NoNodeError, error && error.message);
  assert.equal(error.message, TOO_NEAR_CANCELLED(id, 0, CAME_BACK));
  assert.equal(handed.length, 4);
  for (let i = 1; i < handed.length; i += 1) assert.ok(handed[i] - handed[i - 1] >= CHAIN_POLL_SECONDS, `${handed}`);
  assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], 10n ** 18n);
});

test('an order too near whose cancel a placement overtakes ends attachSession with TOO_NEAR_BOOKED naming the order placed, and no NoNodeError', async (t) => {
  const w = await tooNear(t);
  if (!w) return;
  const id = w.sr.orderId;
  before(w, '_cancelDORequest', (ctx) => placeOrder(w.pox, 0, OTHER_NODE, ctx.timestamp));
  const error = await w.fresh.attachSession(id).catch((e) => e);
  const placed = w.pox.state.orders.length - 1;
  assert.ok(error instanceof RequestError && !(error instanceof NoNodeError));
  assert.equal(error.message, TOO_NEAR_BOOKED(id, 0, placed, 'attachSession'));
  assert.deepEqual(w.chain.sentNames(), ['rejectOrder', '_cancelDORequest']);
});

test('an order too near whose cancel the fee ceiling refuses, after the rejection, ends attachSession with the ceiling\'s error, which names the request, the order and the call that cancels it: the request AVAILABLE with its whole escrow', async (t) => {
  const w = await tooNear(t);
  if (!w) return;
  const id = w.sr.orderId;
  underCeiling(w, w.fresh);
  feeRisesAfter(w, 'rejectOrder');
  const error = await w.fresh.attachSession(id).catch((e) => e);
  assert.ok(error instanceof FeeCeilingError, error && error.message);
  assert.equal(error.message, `${CEILING_SENTENCE} Request 0 stands AVAILABLE with its escrow: cancelRequest(0) cancels it once the ceiling admits the send.`);
  assert.deepEqual([error.doRequestId, error.orderId], [0, id]);
  assert.deepEqual(w.chain.sentNames(), ['rejectOrder']);
  const standing = () => [w.pox.state.requests[0].status, w.pox.state.requests[0].escrow, w.pox.state.ledger[WALLET.toLowerCase()] ?? 0n];
  assert.deepEqual(standing(), [0, 10n ** 18n, 0n]);
  w.fresh.setMaxFeePerGas(100);
  assert.equal(await w.fresh.cancelRequest(0), true);
  assert.deepEqual(standing(), [2, 0n, 10n ** 18n]);
});

test('an order too near whose rejection, or the cancel after it, is not sent, for the fee ceiling or for the node\'s error answer to its gas estimate, ends attachSession with that reason and what stands of the order and its request; once it is sent, cancelRequest returns the whole escrow', async (t) => {
  for (const [reason, name] of [['ceiling', 'rejectOrder'], ['node', 'rejectOrder'], ['node', '_cancelDORequest']]) {
    // An order whose end is too near as the attach reads it, and one whose
    // approval the ceiling or the node refuses until it is.
    for (const approvals of name === 'rejectOrder' ? [false, true] : [false]) {
      const w = await attaching(t, { status: 0 });
      if (!w) return;
      const id = w.sr.orderId;
      const { placedAt } = w.pox.state.orders[id];
      w.mine(placedAt + (approvals ? 2000 : 2600) - w.clock.now());
      const send = unsent(w, w.fresh, reason, name);
      if (approvals && reason === 'node') {
        w.chain.sendHooks.push((hash, handed, tx) => {
          if (w.pox.iface.parseTransaction({ data: tx.data }).name === '_approveOrder') throw rpcError(-32000, 'insufficient funds for gas * price + value');
          return null;
        });
      }
      send.begin();
      const error = await w.fresh.attachSession(id).catch((e) => e);
      const rejection = name === 'rejectOrder';
      send.held(error, rejection ? `The rejection of order ${id}` : 'The cancel of request 0', rejection
        ? `Order ${id} stands OPEN and books request 0 with its escrow: cancelRequest(0) rejects it and cancels the request ${send.once}.`
        : `Request 0 stands AVAILABLE with its escrow: cancelRequest(0) cancels it ${send.once}.`, [0, id]);
      const refusedApprovals = w.fresh.events.filter(([message]) => message.startsWith(`The approval of order ${id} was `));
      assert.equal(refusedApprovals.length > 10, approvals, `${reason} ${name} ${refusedApprovals.length}`);
      assert.deepEqual(w.chain.sentNames(), rejection ? [] : ['rejectOrder']);
      const standing = () => [w.pox.state.orders[id].status, w.pox.state.requests[0].status, w.pox.state.requests[0].escrow, w.pox.state.ledger[WALLET.toLowerCase()] ?? 0n];
      assert.deepEqual(standing(), [rejection ? 0 : 3, rejection ? 1 : 0, 10n ** 18n, 0n]);
      send.admit();
      assert.equal(await w.fresh.cancelRequest(0), true);
      assert.deepEqual(standing(), [3, 2, 0n, 10n ** 18n]);
    }
  }
});

test('attachSession whose reads after its send are a replica\'s a block behind it approves its order once and gives the handle its approval time, and of an order too near cancels the request with its whole escrow told', async (t) => {
  for (const behind of [1, 3, 6, 10]) {
    const w = await attaching(t, { status: 0 });
    if (!w) return;
    const id = w.sr.orderId;
    w.chain.behindSends(WALLET, behind);
    const session = await w.fresh.attachSession(id);
    assert.deepEqual(w.chain.sentNames(), ['_approveOrder'], String(behind));
    assert.equal(session.approvedAt, w.pox.state.orders[id].approvedAt);
    assert.ok(!w.fresh.events.some(([message]) => message.includes(' was refused (')), String(behind));

    const near = await tooNear(t);
    near.chain.behindSends(WALLET, behind);
    const error = await near.fresh.attachSession(id).catch((e) => e);
    assert.ok(error instanceof NoNodeError, `${behind}: ${error && error.message}`);
    assert.equal(error.message, TOO_NEAR_CANCELLED(id, 0, CAME_BACK), String(behind));
    assert.deepEqual(near.chain.sentNames(), ['rejectOrder', '_cancelDORequest'], String(behind));
    assert.equal(near.pox.state.ledger[WALLET.toLowerCase()], 10n ** 18n);
  }
});

test('attachSession without the keys of its request names the call that serves it: cancelRequest of an order OPEN, none of an order that has ended', async (t) => {
  const open = await attaching(t, { status: 0, keys: false });
  if (!open) return;
  let error = await open.fresh.attachSession(open.sr.orderId).catch((e) => e);
  assert.equal(error.message, KEYS_NOT_HELD(0, openResultKeyStore().location(), KEYS_CANCEL(0)));
  const ended = await attaching(t, { keys: false });
  ended.result(new TextEncoder().encode('v3:the stored result'));
  ended.mine();
  error = await ended.fresh.attachSession(ended.sr.orderId).catch((e) => e);
  assert.equal(error.message, KEYS_NOT_HELD(0, openResultKeyStore().location(), ''));
  assert.deepEqual([...open.chain.sentNames(), ...ended.chain.sentNames()], []);
});

test('a handle made while the answering replica holds a block below the approval\'s reads its approval again and counts its start deadline from it', async (t) => {
  const w = await attaching(t, { status: 0 });
  if (!w) return;
  const id = w.sr.orderId;
  w.chain.replicas[1].lag = 6;
  let lagging = 0;
  w.chain.route = (method) => (lagging > 0 && method === 'eth_getBlockByNumber' ? (lagging -= 1, 1) : 0);
  const push = w.fresh.dispatchECEvent;
  w.fresh.dispatchECEvent = (message, level) => {
    push(message, level);
    if (message === `Order ${id} is approved.`) lagging = 1;
  };
  const session = await w.fresh.attachSession(id);
  const { approvedAt } = w.pox.state.orders[id];
  assert.ok(approvedAt > 0);
  assert.ok(w.chain.served.some(([method, index]) => method === 'eth_getBlockByNumber' && index === 1), 'a head was read from the replica behind');
  assert.equal(session.approvedAt, approvedAt);
  assert.equal(session.startDeadline, approvedAt + 900 + 1);
});
