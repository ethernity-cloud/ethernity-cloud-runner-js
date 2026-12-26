// attachSession and listSessions: a session order of this wallet taken up by
// a runner that made none of it, its account the signer's own and no
// securelock named; its request read from its strings in their block, a
// session's by getDORequestImages; the trustedzone build its start verifies
// under, the newest first and then the name's list from its first; its
// handles the order's input rows; an OPEN order approved; the bill told of
// an order that is PROCESSING; the sessions the wallet's listed requests
// name. The chain is the stand-in
// (test/helpers/sessionWorld.js), its registry key-set.json's.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { CHALLENGE_CID, sessionWorld } from './helpers/sessionWorld.js';
import { IMAGE_CID, KEY, TOKEN, TRUSTEDZONE, ZONE_CID } from './helpers/runnerWorld.js';
import EthernityCloudRunner, { RequestError } from '../runner.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { hexToBytes } from '../suite2Crypto.js';
import { CLOSE_BILLS } from '../session.js';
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
  await assert.rejects(w.fresh.attachSession(w.sr.orderId), (e) => e instanceof RequestError && /The keys of request 0 are not in/.test(e.message));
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
