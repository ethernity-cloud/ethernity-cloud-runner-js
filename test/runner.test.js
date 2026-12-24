// The runner's storage: initializeStorage names the IPFS API of the caller's
// own, which a run's files are added to; initializePublicIntake names the
// payload intake, routed by the network's name in the intake's route, and a
// network without one refuses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import EthernityCloudRunner from '../runner.js';
import { ECAddress } from '../enums.js';

// A provider that answers the chain id and nothing else.
const providerOn = (chainId) => ({ getNetwork: async () => ({ chainId: BigInt(chainId) }) });

test('initializeStorage gives the runner the API of the caller\'s own, with its token', async () => {
  const runner = new EthernityCloudRunner(ECAddress.IOTEX.TESTNET_ADDRESS, { provider: providerOn(4690) }, 4690);
  assert.equal(runner.storage, null);
  await runner.initializeStorage('http://127.0.0.1:9', undefined, undefined, 'writer-token');
  assert.deepEqual(runner.storage.api, { url: 'http://127.0.0.1:9/api/v0', headers: { authorization: 'writer-token' } });
  assert.equal(runner.storage.intake, null);
});

test('the public intake is routed by the network\'s name in its route, and a network without one refuses it', async () => {
  for (const [address, chainId, agentNetwork] of [
    [ECAddress.BLOXBERG.TESTNET_ADDRESS, 8995, 'bloxberg_testnet'],
    [ECAddress.POLYGON.TESTNET_ADDRESS, 80002, 'polygon_amoy']
  ]) {
    const runner = new EthernityCloudRunner(address, { provider: providerOn(chainId) });
    await runner.resolveNetworkContext();
    runner.initializePublicIntake();
    assert.deepEqual(runner.storage.intake, { baseUrl: 'https://ipfs.ethernity.cloud', network: agentNetwork });
    assert.equal(runner.storage.api, null);
  }
  const runner = new EthernityCloudRunner(ECAddress.IOTEX.TESTNET_ADDRESS, { provider: providerOn(4690) }, 4690);
  assert.throws(() => runner.initializePublicIntake(), /this network has no payload intake route/);
  assert.equal(runner.storage, null);
});
