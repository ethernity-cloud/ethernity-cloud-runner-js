import { test } from 'node:test';
import assert from 'node:assert/strict';
import EthernityCloudRunner from '../runner.js';
import { ECAddress, ECError } from '../enums.js';

// A provider that answers the chain id and nothing else: the runner reads it
// to resolve the network and makes no other call before the storage is chosen.
const providerOn = (chainId) => ({ getNetwork: async () => ({ chainId: BigInt(chainId) }) });

// The tests run in this order: the storage module is unconfigured until the
// one that configures the intake.
test('a network without an intake route refuses to run with no storage configured', async () => {
  const runner = new EthernityCloudRunner(ECAddress.IOTEX.TESTNET_ADDRESS, { provider: providerOn(4690) }, 4690);
  await runner.resolveNetworkContext();
  assert.equal(runner.networkConfig.agentNetwork, null);
  assert.equal(runner.storage, null);
  assert.throws(
    () => runner.initializeDefaultStorage(),
    (e) => {
      assert.match(e.message, /^IOTEX TESTNET has no payload intake route/);
      assert.match(e.message, /initializeStorage\('http:\/\/127\.0\.0\.1:5001'\)/);
      assert.match(e.message, /initializeStorage\('https:\/\/ipfs\.ethernity\.cloud', undefined, undefined, token\)/);
      return true;
    }
  );
  assert.equal(runner.storage, null);
});

test('a network with an agent network name gets the intake by default', async () => {
  for (const [address, chainId, agentNetwork] of [
    [ECAddress.BLOXBERG.TESTNET_ADDRESS, 8995, 'bloxberg_testnet'],
    [ECAddress.POLYGON.TESTNET_ADDRESS, 80002, 'polygon_amoy']
  ]) {
    const runner = new EthernityCloudRunner(address, { provider: providerOn(chainId) });
    await runner.resolveNetworkContext();
    assert.equal(runner.networkConfig.agentNetwork, agentNetwork);
    runner.initializeDefaultStorage();
    assert.equal(runner.storage.intakeNetwork(), agentNetwork);
  }
});

test('a storage configured before run() takes precedence on every network', async () => {
  const runner = new EthernityCloudRunner(ECAddress.IOTEX.TESTNET_ADDRESS, { provider: providerOn(4690) }, 4690);
  await runner.resolveNetworkContext();
  await runner.initializeStorage('http://127.0.0.1:9');
  const { storage } = runner;
  assert.doesNotThrow(() => runner.initializeDefaultStorage());
  assert.equal(runner.storage, storage);
});

// cancelUnclaimedRequest, on a stand-in for the runner: the protocol contract
// and the order scan are replaced, nothing touches a chain.
const unclaimed = ({ cancel, orders = [] }) => {
  const events = [];
  const self = {
    ordersOffset: 0,
    dispatchECEvent: (m) => events.push(m),
    protocolContract: {
      cancelDORequest: cancel,
      getProvider: () => ({ send: async () => ({ status: '0x1', blockNumber: '0x1', logs: [] }) }),
      getContract: () => ({
        _getOrdersCount: async () => BigInt(orders.length),
        _getOrder: async (i) => ({ doRequest: BigInt(orders[i]) })
      })
    }
  };
  self.orderForRequest = EthernityCloudRunner.prototype.orderForRequest.bind(self);
  return { self, events };
};

test('a request no node took is cancelled and the task fails with NO_NODE', async () => {
  let cancelled = null;
  const { self } = unclaimed({
    cancel: async (id) => { cancelled = id; return { hash: '0xc', wait: async () => ({ status: 1 }) }; },
    orders: [3, 4]
  });
  await assert.rejects(EthernityCloudRunner.prototype.cancelUnclaimedRequest.call(self, 9, 600),
    (e) => e.code === ECError.NO_NODE && /cancelled and its escrow returned/.test(e.message));
  assert.equal(cancelled, 9);
});

test('a request a node booked before the cancel goes on with that order', async () => {
  const { self } = unclaimed({
    cancel: async () => { const e = new Error('execution reverted: status must be available'); e.code = 'CALL_EXCEPTION'; throw e; },
    orders: [3, 9, 4]
  });
  assert.equal(await EthernityCloudRunner.prototype.cancelUnclaimedRequest.call(self, 9, 600), 1);
});

test('a cancel that fails with no order on the request fails the task with the reason', async () => {
  const { self } = unclaimed({
    cancel: async () => { throw new Error('nonce too low'); },
    orders: [3]
  });
  await assert.rejects(EthernityCloudRunner.prototype.cancelUnclaimedRequest.call(self, 9, 600),
    /could not be cancelled: nonce too low/);
});
