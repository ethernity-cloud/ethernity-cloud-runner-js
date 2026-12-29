// The check before a request, the images and their key sets and the reads
// of the terms, over a whole deployment on the stand-in chain
// (test/helpers/runnerWorld.js): the PoX of the release passes and the
// contracts it names are kept, each refusal names what was read, the images
// are read through the registry the PoX names at one block and their key
// sets gated there, the terms are read at one block and told, and quoteTask
// reads what a run would take; nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import { IMAGE_CID, KEY_STORE, NAMED, POX, SECURELOCK, TOKEN, TRUSTEDZONE, ZONE_CID, parameterSet, runnerWorld } from './helpers/runnerWorld.js';
import { rpcError } from './helpers/chainStandIn.js';
import { CODE, OPTIONS, flowWorld } from './helpers/flowWorld.js';
import { KeySetRefusedError } from '../keySet.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { CLAIMS_ON, MIN_GAS_LEVEL, NO_COMMITS, STILL_OPEN, TermsRefused, imageKey, settingsOf } from '../requestTerms.js';
import { RELEASE_POINTERS } from '../runner.js';
import { ECAddress, ECLog } from '../enums.js';
import { noPox } from '../contract/operation/poxContract.js';
import EthernityCloudRunner from '../runner.js';

const NODE = ethers.getAddress(`0x${'5e'.repeat(20)}`);

// A record of a request of `settings` (resources, options) on the world's
// runner, the check, the images and the terms read in turn as far as `upTo`.
const recordOf = async (world, { resources = null, options = {}, node = '', upTo = 'terms' } = {}) => {
  const { runner } = world;
  const record = runner.newRecord({ settings: settingsOf(resources, options, false), secureLock: SECURELOCK, trustedZone: TRUSTEDZONE, node });
  await runner.verifyProtocol(record);
  if (upTo === 'check') return record;
  await runner.readImages(record);
  if (upTo === 'images') return record;
  await runner.checkTerms(record);
  return record;
};

const told = (world) => world.events.map(([m]) => m);

test('the PoX of the release passes the check at one block and the seven contracts it names are kept', async (t) => {
  const world = runnerWorld({ keySets: specOrSkip(t, 'key-set.json') });
  const record = await recordOf(world, { upTo: 'check' });
  assert.deepEqual(record.contracts, NAMED);
  assert.deepEqual(RELEASE_POINTERS.map(([key]) => key), Object.keys(NAMED));
  const calls = world.chain.served.filter(([m]) => m === 'eth_call').length;
  assert.equal(calls, 10);
  assert.deepEqual(world.chain.sent, []);
});

test('a PoX of another version, of another token, or that does not admit suite 2 is refused, nothing sent', async () => {
  for (const [given, message] of [
    [{ version: '1.2' }, `The PoX ${POX} answers VERSION() '1.2', not '2.0': it is no PoX of this release. Nothing was sent.`],
    [{ token: `0x${'12'.repeat(20)}` }, `The PoX ${POX} names the token ${ethers.getAddress(`0x${'12'.repeat(20)}`)} (erc20Address()), not ${TOKEN}, the token of BLOXBERG TESTNET. Nothing was sent.`],
    [{ suites: 1 }, `The PoX ${POX} admits the suites 0x01 (suitesAdmitted()), and not suite 2, which this release seals. Nothing was sent.`],
    [{ suites: 0 }, `The PoX ${POX} admits the suites 0x00 (suitesAdmitted()), and not suite 2, which this release seals. Nothing was sent.`]
  ]) {
    const world = runnerWorld(given);
    await assert.rejects(world.runner.verifyProtocol(), { message });
    assert.deepEqual(world.chain.sent, []);
  }
  const among = runnerWorld({ suites: 6 });
  await among.runner.verifyProtocol();
});

test('a read that fails and then answers passes after the waits; one no try answers names the PoX and the provider\'s message', async () => {
  const world = runnerWorld();
  let failing = 2;
  world.chain.route = (method) => (method === 'eth_call' && failing-- > 0 ? 9 : 0);
  const answer = world.chain.answer.bind(world.chain);
  world.chain.answer = (method, params, index) => {
    if (index === 9) throw Object.assign(new Error('the replica is down'), { rpc: { code: -32000, message: 'the replica is down' } });
    return answer(method, params, index);
  };
  world.clock.slept.length = 0;
  await world.runner.verifyProtocol();
  assert.deepEqual(world.clock.slept, [2, 2]);
  failing = Infinity;
  await assert.rejects(world.runner.verifyProtocol(), { message: `The PoX ${POX} did not answer the reads of its version, its token and its suites (the replica is down). Nothing was sent.` });
});

test('a network without a deployment reads and sends nothing when the check is asked', async () => {
  const runner = new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { provider: { getNetwork: async () => ({ chainId: 80002n }) } });
  await assert.rejects(runner.verifyProtocol(), { message: noPox('POLYGON TESTNET') });
});

test('the images are read through the registry the PoX names at one block and their key sets gated there', async (t) => {
  const world = runnerWorld({ keySets: specOrSkip(t, 'key-set.json') });
  const record = await recordOf(world, { upTo: 'images' });
  assert.deepEqual(record.secureLock, { name: SECURELOCK, imageHash: IMAGE_CID, compose: 'QmComposeOfTheTestWorld' });
  assert.equal(record.trustedZone.imageHash, ZONE_CID);
  assert.equal(record.trustedZone.certificate, 'zone certificate');
  assert.equal(record.trustedZone.keySet.publicKey.length, 1665);
  const blocks = world.chain.served.filter(([m]) => m === 'eth_call');
  assert.ok(blocks.length > 0);
});

test('a read of the gate a replica answers for a block it does not hold is made again at that block, and the key sets pass', async (t) => {
  const world = runnerWorld({ keySets: specOrSkip(t, 'key-set.json') });
  const gated = ['imageKeySet', 'getImageSession', 'trustedZoneImageKeySet', 'identityKey'];
  const selectors = new Map();
  for (const iface of [world.chain.model(NAMED.imageRegistry).iface, world.chain.model(KEY_STORE).iface]) {
    for (const name of gated) {
      const fragment = iface.getFunction(name);
      if (fragment) selectors.set(fragment.selector, name);
    }
  }
  const missed = new Set();
  const answer = world.chain.answer.bind(world.chain);
  world.chain.answer = (method, params, index) => {
    const name = method === 'eth_call' ? selectors.get(String(params[0].data).slice(0, 10)) : undefined;
    if (name !== undefined && !missed.has(name)) {
      missed.add(name);
      throw rpcError(-32000, 'header not found');
    }
    return answer(method, params, index);
  };
  const record = await recordOf(world, { upTo: 'images' });
  assert.deepEqual([...missed].sort(), [...gated].sort());
  assert.equal(record.trustedZone.keySet.publicKey.length, 1665);
});

test('a registry read that fails fills nothing and ends the attempt with the registry\'s address', async (t) => {
  const world = runnerWorld({ keySets: specOrSkip(t, 'key-set.json') });
  const record = world.runner.newRecord({ settings: settingsOf(null, null, false), secureLock: 'unregistered', trustedZone: TRUSTEDZONE });
  await world.runner.verifyProtocol(record);
  await assert.rejects(world.runner.readImages(record), (e) => e.message.startsWith(`The image registry ${NAMED.imageRegistry} did not give the newest certified images of unregistered and ${TRUSTEDZONE} at v3 (`) && e.message.endsWith('). Nothing was sent.'));
  assert.equal(record.secureLock.imageHash, null);
  assert.equal(record.trustedZone.keySet, null);
});

test('a trustedzone image whose key set the registry holds none of is refused at the gate, its message naming the image', async () => {
  const world = runnerWorld();
  const record = world.runner.newRecord({ settings: settingsOf(null, null, false), secureLock: SECURELOCK, trustedZone: TRUSTEDZONE });
  await world.runner.verifyProtocol(record);
  await assert.rejects(world.runner.readImages(record), (e) => e instanceof KeySetRefusedError && e.message.includes(IMAGE_CID));
  assert.equal(record.trustedZone.keySet, null);
});

test('the terms are read at one block and told: the image\'s records, the bid of the quote, a run without commits', async (t) => {
  const world = runnerWorld({ keySets: specOrSkip(t, 'key-set.json') });
  const record = await recordOf(world);
  assert.equal(record.terms.bid, 625n * 10n ** 16n);
  assert.equal(record.terms.memory, 2);
  assert.equal(record.terms.epc, 2);
  assert.equal(record.terms.fileMaxBytes, 104857600);
  assert.deepEqual([record.terms.gflopsMax, record.terms.maxOrderHours, record.terms.gflopsDefault], [6400, 168, 400]);
  const texts = told(world);
  assert.ok(texts.includes(`The image registry records the image ${IMAGE_CID} as default release 7: its network is on, its enclave memory 2 GiB, and its minimum score not set.`));
  assert.ok(texts.includes(`No bid was given: the bid is the quote's price of ${5n * 10n ** 18n} wei a CU-hour and 25 % of it, ${625n * 10n ** 16n} wei.`));
  assert.ok(world.events.some(([m, level]) => m === NO_COMMITS && level === ECLog.WARNING));
  const declared = runnerWorld({ keySets: specOrSkip(t, 'key-set.json') });
  await recordOf(declared, { resources: { execution: { esr: { expectedCommits: 2 } } } });
  assert.equal(told(declared).includes(NO_COMMITS), false);
  assert.deepEqual(world.chain.sent, []);
});

test('a network that serves requests by claims ends the run before anything is sent', async (t) => {
  const world = runnerWorld({ keySets: specOrSkip(t, 'key-set.json') });
  world.chain.model(NAMED.matching).state.claims = true;
  world.chain.mine();
  await assert.rejects(recordOf(world), { message: CLAIMS_ON });
});

test('an image the matching marks is refused unless options.allowMarkedImage', async (t) => {
  const keySets = specOrSkip(t, 'key-set.json');
  const world = runnerWorld({ keySets });
  world.chain.model(NAMED.matching).state.marked[imageKey(IMAGE_CID)] = true;
  world.chain.mine();
  await assert.rejects(recordOf(world), (e) => e instanceof TermsRefused && e.reason === `the network's matching marks the image ${IMAGE_CID} (imageHealth); options.allowMarkedImage true takes it`);
  const allowed = runnerWorld({ keySets });
  allowed.chain.model(NAMED.matching).state.marked[imageKey(IMAGE_CID)] = true;
  allowed.chain.mine();
  await recordOf(allowed, { options: { allowMarkedImage: true } });
});

test('each refusal of a pinned node is named: no record in force, no offer, no bond, paused, banned', async (t) => {
  const keySets = specOrSkip(t, 'key-set.json');
  const record = (offers) => [0n, 0, 0, 1, true, 0, ethers.ZeroHash, offers];
  for (const [node, banned, reason] of [
    [{ terms: [false, true, 0, 1, true, 0n, 0, false], record: record([1n]) }, 0, `the node ${NODE} holds no record in force`],
    [{ terms: [true, true, 0, 1, true, 0n, 0, false], record: record([]) }, 0, `the node ${NODE} holds no offer`],
    [{ terms: [true, false, 0, 1, true, 0n, 0, false], record: record([1n]) }, 0, `the node ${NODE} holds no bond`],
    [{ terms: [true, true, 0, 1, true, 0n, 0, true], record: record([1n]) }, 0, `the node ${NODE} is paused`],
    [{ terms: [true, true, 0, 1, true, 0n, 0, false], record: record([1n]) }, 4102444800, `the node ${NODE} is banned until 4102444800`]
  ]) {
    const world = runnerWorld({ keySets });
    world.pox.state.nodes = { [NODE.toLowerCase()]: node };
    world.chain.model(NAMED.matching).state.banned[NODE.toLowerCase()] = banned;
    world.chain.mine();
    await assert.rejects(recordOf(world, { node: NODE }), (e) => e instanceof TermsRefused && e.reason === reason);
    assert.deepEqual(world.chain.sent, []);
  }
});

test('the bound of a file the terms keep is the smaller of the parameter set in force and of one that waits', async (t) => {
  const world = runnerWorld({ keySets: specOrSkip(t, 'key-set.json') });
  world.chain.model(NAMED.matching).state.sets = [parameterSet({ fileMax: 5000 }), parameterSet({ effectAt: 4102444800, fileMax: 3000 })];
  world.chain.mine();
  const record = await recordOf(world);
  assert.equal(record.terms.fileMaxBytes, 3000);
});

test('the open requests of the wallet of the last two hours are told, available or booked by an open order', async (t) => {
  const keySets = specOrSkip(t, 'key-set.json');
  const world = runnerWorld({ keySets });
  const s = world.pox.state;
  const owner = world.runner.pox.getSigner().address.toLowerCase();
  s.requests.push({ owner, hours: 1, status: 0, escrow: 7n, createdAt: 0, createdBlock: 1, session: false, pinned: null, order: null });
  s.requests.push({ owner, hours: 1, status: 2, escrow: 0n, createdAt: 0, createdBlock: 1, session: false, pinned: null, order: null });
  world.chain.mine();
  const iface = world.pox.iface;
  const log = (id) => ({ address: POX, ...iface.encodeEventLog(iface.getEvent('_addDORequestEV'), [ethers.getAddress(owner), id]), blockNumber: '0x2', transactionHash: ethers.ZeroHash, logIndex: '0x0', transactionIndex: '0x0', blockHash: ethers.toBeHex(2, 32), removed: false });
  world.chain.blocks[2].logs.push(log(0), log(1));
  await recordOf(world);
  const open = told(world).filter((m) => m.startsWith('Request '));
  assert.deepEqual(open, [STILL_OPEN(0, 7n)]);
  assert.equal(STILL_OPEN(0, 7n), 'Request 0 of this wallet is still open with an escrow of 7 wei: attachTask or cancelRequest. This run adds another one.');
});

test('quoteTask reads the price, the bid, the lowest bid, the escrow and its parts and the serving gas, and sends nothing', async (t) => {
  const keySets = specOrSkip(t, 'key-set.json');
  const world = runnerWorld({ keySets });
  const quote = await world.runner.quoteTask(null, SECURELOCK, {});
  assert.deepEqual(Object.keys(quote), ['pricePerCuHourWei', 'bidWei', 'lowestBidWei', 'escrowWei', 'parts', 'servingGas']);
  assert.equal(quote.pricePerCuHourWei, 5n * 10n ** 18n);
  assert.equal(quote.bidWei, 625n * 10n ** 16n);
  assert.equal(quote.lowestBidWei, 4n * 10n ** 18n);
  assert.equal(quote.parts.work, 25n * 10n ** 18n);
  assert.equal(quote.escrowWei, Object.values(quote.parts).reduce((a, b) => a + b, 0n));
  assert.equal(quote.servingGas, 21000n);
  const given = await world.runner.quoteTask(null, SECURELOCK, { v2: { maxPricePerCuHourWei: 10n ** 18n }, trustedZoneEnclave: TRUSTEDZONE });
  assert.equal(given.bidWei, 10n ** 18n);
  assert.deepEqual(world.chain.sent, []);
  const without = runnerWorld({ keySets, matching: false });
  assert.equal((await without.runner.quoteTask(null, SECURELOCK)).lowestBidWei, null);
});

test('quoteTask refuses a setting the release does not read before any read', async () => {
  const world = runnerWorld();
  world.chain.served.length = 0;
  await assert.rejects(world.runner.quoteTask({ cpus: 1 }, SECURELOCK), (e) => e instanceof TermsRefused && e.reason === 'resources holds "cpus", which this release does not read');
  assert.deepEqual(world.chain.served, []);
});

// Resources of `mode` for 2 hours and 5 inputs.
const twoHours = (mode) => ({ execution: { mode, durationHours: 2, session: { expectedInputs: 5 } } });

test('quoteTask quotes resources of mode session as runSession() takes them: the session\'s relaysPerHour and chain fee, and the escrow its add pulls', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  configureResultKeyStore({ store: new MemoryResultKeyStore() });
  t.after(() => configureResultKeyStore());
  const w = await flowWorld(t, ks, { post: false });
  const quote = await w.runner.quoteTask(twoHours('session'), SECURELOCK, OPTIONS);
  assert.deepEqual(w.chainFeesAsked.at(-1), [3, 2, MIN_GAS_LEVEL, true, 0, 0]);
  assert.equal(quote.parts.chain, w.chainFee + w.sessionFee + 3n * w.relayFee);
  const asked = w.chainFeesAsked.length;
  const task = await w.runner.quoteTask(twoHours('task'), SECURELOCK, OPTIONS);
  assert.deepEqual(w.chainFeesAsked.slice(asked), [[0, 2, MIN_GAS_LEVEL, false, 0, 0]]);
  assert.equal(task.parts.chain, w.chainFee);
  assert.equal(quote.escrowWei - task.escrowWei, w.sessionFee + 3n * w.relayFee);
  assert.deepEqual(w.chain.sent, []);
  await w.runner.runSession(twoHours('session'), SECURELOCK, CODE, '', null, OPTIONS);
  assert.equal(w.pox.state.requests[0].escrow, quote.escrowWei);
  assert.ok(w.events.some(([message]) => message.startsWith(`The escrow: ${quote.escrowWei} wei,`)));
});

test('each session case of execution-spec.json relays.cases is quoted with its relaysPerHour', async (t) => {
  const spec = specOrSkip(t, 'execution-spec.json');
  if (!spec) return;
  const world = runnerWorld({ keySets: specOrSkip(t, 'key-set.json') });
  const cases = spec.relays.cases.filter((c) => c.mode === 'session');
  assert.ok(cases.length > 0);
  for (const c of cases) {
    const resources = { execution: { mode: 'session', durationHours: c.durationHours, session: { expectedInputs: c.expectedInputs }, esr: { expectedCommits: c.expectedCommits } } };
    const quote = await world.runner.quoteTask(resources, SECURELOCK);
    assert.deepEqual(world.chainFeesAsked.at(-1), [c.relaysPerHour, c.durationHours, MIN_GAS_LEVEL, true, c.expectedCommits, 0], c.name);
    assert.equal(quote.parts.chain, world.chainFee + world.sessionFee + BigInt(c.relaysPerHour) * world.relayFee, c.name);
  }
});

test('quoteTask refuses a session\'s resources that buy fewer than two rows with runSession()\'s refusal, before any read', async () => {
  const world = runnerWorld();
  world.chain.served.length = 0;
  const resources = { execution: { mode: 'session', durationHours: 1 } };
  const options = { v2: { relaysPerHour: 1 } };
  const quoted = await world.runner.quoteTask(resources, SECURELOCK, options).then(() => null, (e) => e);
  assert.ok(quoted instanceof TermsRefused);
  assert.match(quoted.message, /1 x 1 = 1 here, and a session takes 2 at least/);
  assert.deepEqual(world.chain.served, []);
  const run = await world.runner.runSession(resources, SECURELOCK, 'code', '', null, options).then(() => null, (e) => e);
  assert.ok(run instanceof TermsRefused);
  assert.equal(run.message, quoted.message);
  assert.deepEqual(world.chain.served, []);
});
