// The runner's storage: initializeStorage names the IPFS API of the caller's
// own, which a run's files are added to; initializePublicIntake names the
// payload intake, routed by the network's name in the intake's route, and a
// network without one refuses it; the provider the runner builds bounds its
// requests; setNetwork waits for no run.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import EthernityCloudRunner, { SET_NETWORK_IN_FLIGHT } from '../runner.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { ECAddress } from '../enums.js';
import { RPC_TIMEOUT_MS, resolveWalletContext } from '../walletContext.js';
import { POX, TOKEN } from './helpers/runnerWorld.js';
import { runOf, worldOrSkip } from './helpers/flowWorld.js';

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

// A provider that answers the chain id and nothing else.
const providerOn = (chainId) => ({ getNetwork: async () => ({ chainId: BigInt(chainId) }) });

test('initializeStorage gives the runner the API of the caller\'s own, with its token', async () => {
  const runner = new EthernityCloudRunner(ECAddress.IOTEX.TESTNET_ADDRESS, { provider: providerOn(4690) }, 4690);
  assert.equal(runner.storage, null);
  await runner.initializeStorage('http://127.0.0.1:9', undefined, undefined, 'writer-token');
  assert.deepEqual(runner.storage.api, { url: 'http://127.0.0.1:9/api/v0', headers: { authorization: 'writer-token' } });
});

test('the public intake is routed by the network\'s name in its route, and a network without one refuses it', async () => {
  for (const [address, chainId, agentNetwork] of [
    [ECAddress.BLOXBERG.TESTNET_ADDRESS, 8995, 'bloxberg_testnet'],
    [ECAddress.POLYGON.TESTNET_ADDRESS, 80002, 'polygon_amoy']
  ]) {
    const runner = new EthernityCloudRunner(address, { provider: providerOn(chainId) });
    await runner.resolveNetworkContext();
    runner.initializePublicIntake();
    assert.equal(runner.networkConfig.agentNetwork, agentNetwork);
    assert.deepEqual(Object.keys(runner.storage), ['clock', 'api'], 'the storage holds no value that reaches no request');
    assert.equal(runner.storage.api, null);
  }
  const runner = new EthernityCloudRunner(ECAddress.IOTEX.TESTNET_ADDRESS, { provider: providerOn(4690) }, 4690);
  assert.throws(() => runner.initializePublicIntake(), /this network has no payload intake route/);
  assert.equal(runner.storage, null);
});

test('a provider the runner builds from an RPC URL bounds each request by RPC_TIMEOUT_MS', () => {
  const { provider } = resolveWalletContext('http://127.0.0.1:9', { privateKey: `0x${'11'.repeat(32)}` });
  assert.equal(provider._getConnection().timeout, RPC_TIMEOUT_MS);
  assert.equal(RPC_TIMEOUT_MS, 10000);
  const given = resolveWalletContext('http://127.0.0.1:9', { privateKey: `0x${'11'.repeat(32)}`, provider });
  assert.equal(given.provider, provider, "a caller's own provider is taken as it is");
});

test('setNetwork is refused while a run of the runner is in flight, and taken once it has ended', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  let refusal = null;
  w.clock.waits.push(() => {
    if (refusal === null && w.pox.state.requests.length) {
      refusal = 'asked';
      w.runner.setNetwork('BLOXBERG', 'TESTNET_UNSAFE', { pox: POX, token: TOKEN }).then(() => { refusal = 'taken'; }, (error) => { refusal = error; });
    }
  });
  assert.equal(await runOf(w), null);
  assert.ok(refusal instanceof Error, String(refusal));
  assert.equal(refusal.message, SET_NETWORK_IN_FLIGHT);
  assert.equal(w.runner.entry.type, 'TESTNET');
  await w.runner.setNetwork('BLOXBERG', 'TESTNET_UNSAFE', { pox: POX, token: TOKEN });
  assert.equal(w.runner.entry.type, 'TESTNET_UNSAFE');
});
