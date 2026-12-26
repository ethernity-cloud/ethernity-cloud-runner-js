// The networks of the release (enums.ECNetworkTable): the PoX 2.0 testnets
// with their -unsafe twins and IoTeX's testnet, the bloxberg testnet alone
// holding a deployment, each entry's run allowance, contract blocks and
// reading depth held to pox-smart-contract-litvm's specification at
// SPEC_COMMIT, the trustedzone names of the PoX 2.0 line, the words of the
// PoX 1.x networks naming the package that serves them, and the contracts a
// caller gives for a deployment the table does not hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import EthernityCloudRunner from '../runner.js';
import {
  ECAddress, ECNetworkTable, ECRunner, POX10_PACKAGE, UNSAFE_NETWORK_SUFFIX, UNSAFE_TRUSTEDZONE_SUFFIX,
  networkEntry, resolveNetworkWord
} from '../enums.js';
import { noPox } from '../contract/operation/poxContract.js';
import { specOrSkip } from './helpers/litvmSpec.js';

// The bloxberg testnet's deployment of 2026-12-22.
const BLOXBERG_POX = '0x692De5b4AB4f782a97CCBf795903824710D4DB71';
const BLOXBERG_TOKEN = '0x02882F03097fE8cD31afbdFbB5D72a498B41112c';
const KEY = '0x' + '11'.repeat(32);
const OTHER = { pox: '0x' + '22'.repeat(20), token: '0x' + '33'.repeat(20) };

// A provider that answers no request and counts each one it is asked.
class CountingProvider extends ethers.JsonRpcProvider {
  constructor(chainId) {
    super('http://127.0.0.1:9', undefined, { staticNetwork: ethers.Network.from(chainId) });
    this.asked = [];
  }

  async _send(payload) {
    this.asked.push(...[payload].flat().map((p) => p.method));
    throw new Error('no request is answered');
  }
}

const ENTRIES = Object.entries(ECNetworkTable).flatMap(([name, types]) => Object.keys(types).map((type) => [name, type]));

test('the networks are the PoX 2.0 testnets, each but IoTeX\'s with its -unsafe twin', () => {
  assert.deepEqual(ENTRIES, [
    ['BLOXBERG', 'TESTNET'], ['BLOXBERG', 'TESTNET_UNSAFE'], ['POLYGON', 'TESTNET'], ['POLYGON', 'TESTNET_UNSAFE'],
    ['IOTEX', 'TESTNET'], ['SEPOLIA', 'TESTNET'], ['SEPOLIA', 'TESTNET_UNSAFE'], ['LITVM', 'TESTNET'], ['LITVM', 'TESTNET_UNSAFE']
  ]);
});

test('the bloxberg testnet alone holds a deployment, its PoX and token of 2026-12-22 on chain 8995', () => {
  const held = ENTRIES.filter(([name, type]) => networkEntry(name, type).pox !== null);
  assert.deepEqual(held, [['BLOXBERG', 'TESTNET']]);
  const entry = networkEntry('BLOXBERG', 'TESTNET');
  assert.equal(entry.pox, BLOXBERG_POX);
  assert.equal(entry.token, BLOXBERG_TOKEN);
  assert.equal(entry.chainId, 8995);
  assert.equal(entry.rpcUrl, 'https://bloxberg.ethernity.cloud');
  assert.equal(entry.tokenName, 'tETNY');
  assert.equal(ECAddress.BLOXBERG.TESTNET_ADDRESS, BLOXBERG_TOKEN);
  assert.equal(ECAddress.BLOXBERG.TESTNET_PROTOCOL_ADDRESS, BLOXBERG_POX);
  for (const name of ['POLYGON', 'IOTEX', 'SEPOLIA', 'LITVM']) assert.equal(ECAddress[name].TESTNET_PROTOCOL_ADDRESS, null, name);
  for (const [name, type] of ENTRIES.filter(([, type]) => type.endsWith(UNSAFE_NETWORK_SUFFIX))) {
    assert.equal(networkEntry(name, type).token, null, `${name} ${type}`);
  }
});

test('each entry\'s run allowance is its network\'s row of result-fields.json v6.run.networks, else v6.run.unlisted', (t) => {
  const fields = specOrSkip(t, 'result-fields.json');
  if (!fields) return;
  const { networks, unlisted } = fields.v6.run;
  for (const [name, type] of ENTRIES) {
    const entry = networkEntry(name, type);
    const row = networks.find((r) => r.network === entry.specName) || unlisted;
    assert.deepEqual(entry.runAllowance, { seconds: row.allowanceSeconds, blocks: row.allowanceBlocks }, `${name} ${type}`);
  }
});

test('each entry\'s run allowance in seconds is limitSeconds of its network\'s row of result-fields.json v6.limits.networks, else v6.limits.unlisted', (t) => {
  const fields = specOrSkip(t, 'result-fields.json');
  if (!fields) return;
  const { networks, unlisted } = fields.v6.limits;
  for (const [name, type] of ENTRIES) {
    const entry = networkEntry(name, type);
    const row = networks.find((r) => r.network === entry.specName) || unlisted;
    assert.equal(entry.runAllowance.seconds, row.limitSeconds, `${name} ${type}`);
  }
});

test('each entry\'s input limit is its network\'s row of result-fields.json v6.limits.networks, else v6.limits.unlisted', (t) => {
  const fields = specOrSkip(t, 'result-fields.json');
  if (!fields) return;
  const { networks, unlisted } = fields.v6.limits;
  for (const [name, type] of ENTRIES) {
    const entry = networkEntry(name, type);
    const row = networks.find((r) => r.network === entry.specName) || unlisted;
    assert.deepEqual(entry.inputLimit, { seconds: row.inputSeconds, blocks: row.inputBlocks }, `${name} ${type}`);
  }
});

test('each entry\'s contract blocks and reading depth are contract-blocks.json\'s, own and finalized for a chain without a row', (t) => {
  const blocks = specOrSkip(t, 'contract-blocks.json');
  if (!blocks) return;
  for (const [name, type] of ENTRIES) {
    const entry = networkEntry(name, type);
    assert.equal(entry.contractBlocks, blocks.networks[entry.specName] || 'own', `${name} ${type}`);
    assert.equal(entry.readingDepth, blocks.readingDepth[entry.specName] ?? 'finalized', `${name} ${type}`);
  }
});

test('each entry\'s name in the specification is gas-table.json\'s, IoTeX\'s testnet none', (t) => {
  const gas = specOrSkip(t, 'gas-table.json');
  if (!gas) return;
  for (const [name, type] of ENTRIES) {
    const { specName } = networkEntry(name, type);
    assert.ok(specName === null || specName in gas.networks, `${name} ${type}`);
  }
  assert.equal(networkEntry('IOTEX', 'TESTNET').specName, null);
});

test('the default trustedzone is the pynithy one of the PoX 2.0 line, and an -unsafe twin\'s is its testnet\'s with -unsafe', () => {
  assert.equal(networkEntry('BLOXBERG', 'TESTNET').trustedZone, 'etny-pynithy-testnet-pox20');
  for (const [name, type] of ENTRIES) {
    const entry = networkEntry(name, type);
    if (type.endsWith(UNSAFE_NETWORK_SUFFIX)) {
      assert.equal(entry.trustedZone, networkEntry(name, 'TESTNET').trustedZone + UNSAFE_TRUSTEDZONE_SUFFIX);
      assert.equal(entry.trustedZone, ECRunner[name].PYNITHY_RUNNER_TESTNET_UNSAFE);
    } else {
      assert.match(entry.trustedZone, /-pox20$/);
      assert.equal(entry.trustedZone, ECRunner[name].PYNITHY_RUNNER_TESTNET);
      assert.match(ECRunner[name].NODENITHY_RUNNER_TESTNET, /^e[a-z]{3}-nodenithy-.*-pox20$/);
    }
  }
});

test('the fees of a send of a key the program holds are each network\'s: bloxberg\'s legacy gas price, a ceiling and a priority fee elsewhere', () => {
  const bloxberg = networkEntry('BLOXBERG', 'TESTNET');
  assert.equal(bloxberg.eip1559, false);
  assert.equal(bloxberg.gasPriceWei, 2000000n);
  const fees = ENTRIES.filter(([name]) => name !== 'BLOXBERG').map(([name, type]) => {
    const e = networkEntry(name, type);
    return [name, type, e.eip1559, e.maxFeePerGasGwei, e.priorityFeeGwei];
  });
  assert.deepEqual(fees, [
    ['POLYGON', 'TESTNET', true, 500, 32], ['POLYGON', 'TESTNET_UNSAFE', true, 500, 32], ['IOTEX', 'TESTNET', true, 1500, 1],
    ['SEPOLIA', 'TESTNET', true, 15, 1], ['SEPOLIA', 'TESTNET_UNSAFE', true, 15, 1], ['LITVM', 'TESTNET', true, 2, 0],
    ['LITVM', 'TESTNET_UNSAFE', true, 2, 0]
  ]);
});

test('a word of the PoX 1.x networks names the package that serves it, in the constructor and in setNetwork', async () => {
  assert.equal(POX10_PACKAGE, 'npm install @ethernity-cloud/runner@1');
  for (const name of ['BLOXBERG', 'POLYGON']) {
    const text = `${name} MAINNET is a network of the PoX 1.x contracts, which this release does not serve: npm install @ethernity-cloud/runner@1 installs the release that does.`;
    assert.throws(() => new EthernityCloudRunner(ECAddress[name].MAINNET_ADDRESS, { privateKey: KEY, provider: new CountingProvider(8995) }), { message: text });
    assert.throws(() => networkEntry(name.toLowerCase(), 'mainnet'), { message: text });
  }
  const runner = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { privateKey: KEY, provider: new CountingProvider(8995) });
  await assert.rejects(runner.setNetwork('BLOXBERG', 'MAINNET'), /BLOXBERG MAINNET is a network of the PoX 1\.x contracts/);
});

test('a network without a deployment builds a runner that reads and sends nothing, and says how a deployment\'s contracts are given', () => {
  const provider = new CountingProvider(80002);
  const runner = new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { privateKey: KEY, provider });
  assert.equal(runner.pox.deployment, null);
  assert.throws(() => runner.pox.getContract(), { message: noPox('POLYGON TESTNET') });
  assert.equal(noPox('POLYGON TESTNET'), 'This release holds no PoX 2.0 contract of POLYGON TESTNET. new EthernityCloudRunner(networkAddress, { contracts: { pox, token } }) and setNetwork(network, type, { pox, token }) take the PoX and the token of a deployment.');
  assert.deepEqual(provider.asked, []);
});

test('the contracts a caller gives are the runner\'s, on the constructor and on setNetwork\'s twin', async () => {
  const runner = new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { privateKey: KEY, provider: new CountingProvider(80002), contracts: OTHER });
  assert.deepEqual(runner.pox.deployment, { pox: ethers.getAddress(OTHER.pox), token: ethers.getAddress(OTHER.token) });
  assert.equal(await runner.pox.getContract().getAddress(), ethers.getAddress(OTHER.pox));
  const bloxberg = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { privateKey: KEY, provider: new CountingProvider(8995) });
  assert.deepEqual(bloxberg.pox.deployment, { pox: BLOXBERG_POX, token: BLOXBERG_TOKEN });
  await bloxberg.setNetwork('BLOXBERG', 'TESTNET_UNSAFE');
  assert.equal(bloxberg.pox.deployment, null);
  assert.equal(bloxberg.resolveTrustedZoneImage(), 'etny-pynithy-testnet-pox20-unsafe');
  assert.throws(() => bloxberg.pox.getContract(), { message: noPox('BLOXBERG TESTNET_UNSAFE') });
  await bloxberg.setNetwork('bloxberg', 'testnet_unsafe', OTHER);
  assert.deepEqual(bloxberg.pox.deployment, { pox: ethers.getAddress(OTHER.pox), token: ethers.getAddress(OTHER.token) });
  await assert.rejects(bloxberg.setNetwork('POLYGON', 'TESTNET'), /setNetwork: POLYGON TESTNET is not on the chain of this runner's address \(BLOXBERG TESTNET_UNSAFE\)/);
});

test('contracts of another form are refused by the constructor and by setNetwork', async () => {
  const refused = [{ pox: OTHER.pox }, { ...OTHER, image: OTHER.pox }, { pox: OTHER.pox, token: 'token' }, [OTHER.pox, OTHER.token], 'pox'];
  for (const contracts of refused) {
    assert.throws(() => new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { privateKey: KEY, provider: new CountingProvider(80002), contracts }), /^Error: contracts (names the PoX and the token of a deployment of POLYGON TESTNET|of POLYGON TESTNET: )/);
  }
  const runner = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { privateKey: KEY, provider: new CountingProvider(8995) });
  await assert.rejects(runner.setNetwork('BLOXBERG', 'TESTNET_UNSAFE', { pox: OTHER.pox }), /contracts names the PoX and the token of a deployment of BLOXBERG TESTNET_UNSAFE, as \{ pox: <address>, token: <address> \}, and nothing else; given \["pox"\]\./);
});

test('a private key is bound to its network\'s RPC, the shared word\'s only with a chain id or an RPC of the caller\'s', () => {
  for (const [word, chainId, url] of [
    [ECAddress.BLOXBERG.TESTNET_ADDRESS, undefined, 'https://bloxberg.ethernity.cloud'],
    [ECAddress.SEPOLIA.TESTNET_ADDRESS, undefined, 'https://sepolia.gateway.tenderly.co'],
    [ECAddress.LITVM.TESTNET_ADDRESS, 4441, 'https://rpc.testnet.liteforge.zeeve.net/']
  ]) {
    const runner = new EthernityCloudRunner(word, { privateKey: KEY }, chainId);
    assert.equal(runner.walletContext.provider._getConnection().url, url);
    runner.walletContext.provider.destroy();
  }
  assert.throws(() => new EthernityCloudRunner(ECAddress.LITVM.TESTNET_ADDRESS, { privateKey: KEY }), /names two testnets/);
  const own = new EthernityCloudRunner(ECAddress.LITVM.TESTNET_ADDRESS, { privateKey: KEY, rpcUrl: 'http://127.0.0.1:9' });
  assert.equal(own.walletContext.provider._getConnection().url, 'http://127.0.0.1:9');
  own.walletContext.provider.destroy();
});

test('the networks the bootnode\'s intake routes keep its name for them, each -unsafe twin its testnet\'s', () => {
  const routes = ENTRIES.map(([name, type]) => [name, type, networkEntry(name, type).agentNetwork]);
  assert.deepEqual(routes, [
    ['BLOXBERG', 'TESTNET', 'bloxberg_testnet'], ['BLOXBERG', 'TESTNET_UNSAFE', 'bloxberg_testnet'],
    ['POLYGON', 'TESTNET', 'polygon_amoy'], ['POLYGON', 'TESTNET_UNSAFE', 'polygon_amoy'], ['IOTEX', 'TESTNET', null],
    ['SEPOLIA', 'TESTNET', 'ethereum_sepolia'], ['SEPOLIA', 'TESTNET_UNSAFE', 'ethereum_sepolia'],
    ['LITVM', 'TESTNET', 'litvm_liteforge'], ['LITVM', 'TESTNET_UNSAFE', 'litvm_liteforge']
  ]);
});

test('the shared word of the IoTeX and the LitVM testnets is told apart by the chain id, given or read from the provider', async () => {
  assert.equal(ECAddress.IOTEX.TESTNET_ADDRESS, ECAddress.LITVM.TESTNET_ADDRESS);
  assert.equal(resolveNetworkWord(ECAddress.LITVM.TESTNET_ADDRESS, 4441).entry.name, 'LITVM TESTNET');
  assert.equal(resolveNetworkWord(ECAddress.LITVM.TESTNET_ADDRESS, 4690).entry.name, 'IOTEX TESTNET');
  assert.deepEqual(resolveNetworkWord(ECAddress.LITVM.TESTNET_ADDRESS), { provisional: true });
  assert.equal(resolveNetworkWord(ECAddress.LITVM.TESTNET_ADDRESS, 1), null);
  assert.equal(resolveNetworkWord('0x' + '44'.repeat(20)), null);
  const runner = new EthernityCloudRunner(ECAddress.LITVM.TESTNET_ADDRESS, { provider: { getNetwork: async () => ({ chainId: 4441n }) } });
  assert.equal(runner.entry, null);
  await runner.resolveNetworkContext();
  assert.equal(runner.entry.name, 'LITVM TESTNET');
  assert.equal(runner.resolveTrustedZoneImage(), 'ecld-pynithy-litvm-testnet-pox20');
});
