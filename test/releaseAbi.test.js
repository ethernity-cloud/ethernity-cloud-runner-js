// The fragments the runner calls of the PoX 2.0 release (contract/abi/poxAbi.js,
// tokenAbi.js) against pox-smart-contract-litvm at SPEC_COMMIT: each is the
// entry of spec/abi-selectors.json under its ABI file, by signature and by
// selector or topic0, and equal in its inputs, its outputs, their names and
// its mutability to that ABI file, which is held to its SHA-256; the token's
// three to abi/IEthernityCloudERC20.json, faucet() by its selector; the
// positions the runner reads of params() and parameterSet(index) name their
// members; the call the trustedzone signs stands in no ABI file of the
// release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { REPOSITORY, abiOrSkip, specOrSkip } from './helpers/litvmSpec.js';
import {
  APPROVALS_ABI, MATCHING_ABI, MATCH_READER_ABI, PARAM_EPOCH_SECONDS, PARAM_GFLOPS_MAX, PARAM_GFLOPS_MAX_DEFAULT, PARAM_MAX_ORDER_HOURS,
  POX_ABI, PRICING_ABI, READER_ABI, REGISTRY_ABI, SET_ALLOWANCE_BLOCKS, SET_ALLOWANCE_SECONDS, SET_EFFECT_AT,
  SET_FILE_MAX_BYTES, SET_INPUT_BLOCKS, SET_INPUT_SECONDS, SET_LIMIT_SECONDS, SET_MESSAGE_MAX_BYTES, STATE_REGISTRY_ABI
} from '../contract/abi/poxAbi.js';
import { TOKEN_ABI } from '../contract/abi/tokenAbi.js';

// The ABI files the fragments are held to, with their SHA-256 at SPEC_COMMIT.
const FILES = {
  'EthernityImplementationV2_2_0.json': '6399eb972c0a90e18583f42a43219b83524412187bc1d86bec4f422816c2e9a1',
  'IPoxPricing.json': 'a6efb579624491479057ca00627254cb0765cb80c65deb7072f65a8ff79a4d67',
  'PoxPricing.json': '7123436e52c07b752c6e65a8dcf7ba50ce365f4e00ec5b3ae3c7d8dd0145d490',
  'IPoxReader.json': 'dceae4e28876e7ccf5d58931d32bfda4afb6f27dfd11698ef57bad7005b43023',
  'IPoxMatching.json': '52e0579abde05de8ef5d1cfa24ba3e9e0b307be70cd85a4dbe039432aa7d621d',
  'IPoxMatchReader.json': '03048ce966e3a903a01784987914cddd482925434559618cce1afe81ac133af8',
  'ECImageRegistryV4.json': 'f9113c982deab8a4f74027aba71f69aa93c428f5bb80516a40129eb08ffd0bb3',
  'IPoxApprovals.json': 'c5d636fdc30dcbe9086457da2e21c8cda1246b9897c35d098076e9be20de7315',
  'EnclaveStateRegistry.json': 'a1f1e31d2e8c9c814cb02a91bd08cbdd17b7a61fef6da1ee8282156a25c2a630',
  'IEthernityCloudERC20.json': '85b84248ae9378cad7c7e3acf4da72cf052020f415dfd7b55dfad3edd778620a'
};
// The selector of the testnet token's faucet(), which no file of the
// specification holds.
const FAUCET_SELECTOR = '0xde5f72fd';

// Each group of fragments and the ABI file each fragment stands in.
const GROUPS = [
  [POX_ABI, () => 'EthernityImplementationV2_2_0.json'],
  [PRICING_ABI, (f) => (f.name === 'hasBaseFee' ? 'PoxPricing.json' : 'IPoxPricing.json')],
  [READER_ABI, () => 'IPoxReader.json'],
  [MATCHING_ABI, () => 'IPoxMatching.json'],
  [MATCH_READER_ABI, () => 'IPoxMatchReader.json'],
  [REGISTRY_ABI, () => 'ECImageRegistryV4.json'],
  [APPROVALS_ABI, () => 'IPoxApprovals.json'],
  [STATE_REGISTRY_ABI, () => 'EnclaveStateRegistry.json']
];

// A parameter's name, type and components, and for an event's whether it is
// indexed.
const param = (p, event) => ({
  name: p.name,
  type: p.format('sighash'),
  ...(event ? { indexed: Boolean(p.indexed) } : {}),
  ...(p.components ? { components: p.components.map((c) => param(c, false)) } : {})
});

// What a fragment declares: its kind, name, mutability, inputs and outputs.
const json = (fragment) => ({
  type: fragment.type,
  name: fragment.name,
  stateMutability: fragment.stateMutability,
  inputs: fragment.inputs.map((p) => param(p, fragment.type === 'event')),
  outputs: (fragment.outputs || []).map((p) => param(p, false))
});

// Each fragment of `iface`, functions and events.
const fragmentsOf = (iface) => {
  const all = [];
  iface.forEachFunction((f) => all.push(f));
  iface.forEachEvent((e) => all.push(e));
  return all;
};

// The interface of each ABI file the test reads, or null after t.skip().
const filesOrSkip = (t, names) => {
  const files = {};
  for (const name of names) {
    const abi = abiOrSkip(t, name, FILES[name]);
    if (abi === null) return null;
    files[name] = new ethers.Interface(abi);
  }
  return files;
};

test('each fragment of the release is the entry of abi-selectors.json under its ABI file, and equal to that file\'s', (t) => {
  const sel = specOrSkip(t, 'abi-selectors.json');
  if (!sel) return;
  const files = filesOrSkip(t, Object.keys(FILES).filter((name) => name !== 'IEthernityCloudERC20.json'));
  if (!files) return;
  let held = 0;
  for (const [abi, fileOf] of GROUPS) {
    for (const fragment of fragmentsOf(new ethers.Interface(abi))) {
      const file = fileOf(fragment);
      const signature = fragment.format('sighash');
      const entry = sel.entries.find((e) => e.abi === file && e.signature === signature);
      assert.ok(entry, `${signature} is not under ${file} in abi-selectors.json`);
      if (fragment.type === 'event') {
        assert.equal(fragment.topicHash, entry.topic0, signature);
        assert.deepEqual(json(fragment), json(files[file].getEvent(signature)), signature);
      } else {
        assert.equal(fragment.selector, entry.selector, signature);
        assert.deepEqual(json(fragment), json(files[file].getFunction(signature)), signature);
      }
      held += 1;
    }
  }
  assert.equal(held, GROUPS.reduce((n, [abi]) => n + abi.length, 0));
});

test('a state\'s read, a commit\'s log and a commit the PoX passed over are the release\'s getState, StateCommitted and CommitRefused', (t) => {
  const sel = specOrSkip(t, 'abi-selectors.json');
  if (!sel) return;
  const registry = new ethers.Interface(STATE_REGISTRY_ABI);
  const fragments = [];
  registry.forEachFunction((f) => fragments.push(f.format('sighash')));
  registry.forEachEvent((e) => fragments.push(e.format('sighash')));
  assert.deepEqual(fragments, ['getState(address,bytes32)', 'StateCommitted(address,bytes32,uint8,bytes32,uint64,uint256,uint64,uint64)']);
  assert.equal(registry.getFunction('getState').selector, '0x35c88b15');
  assert.equal(registry.getEvent('StateCommitted').topicHash, '0xa0d35c449a30092e9ff89835c15a66bd0e867b22a80bfb5bf2970d264d812254');
  assert.equal(new ethers.Interface(POX_ABI).getEvent('CommitRefused').topicHash, '0x82f8ee419420a635316a106428b06b5ccb31657a0b5887abcec9a5cad5ce2218');
  for (const [file, signature, value] of [
    ['EnclaveStateRegistry.json', 'getState(address,bytes32)', '0x35c88b15'],
    ['EnclaveStateRegistry.json', 'StateCommitted(address,bytes32,uint8,bytes32,uint64,uint256,uint64,uint64)', '0xa0d35c449a30092e9ff89835c15a66bd0e867b22a80bfb5bf2970d264d812254'],
    ['EthernityImplementationV2_2_0.json', 'CommitRefused(uint256,address,bytes32,uint32)', '0x82f8ee419420a635316a106428b06b5ccb31657a0b5887abcec9a5cad5ce2218']
  ]) {
    const entry = sel.entries.find((e) => e.abi === file && e.signature === signature);
    assert.equal(entry.selector || entry.topic0, value, signature);
  }
});

test('the wait for a node reads the PoX\'s count of DP requests and the reader\'s cheapest offer of the release', (t) => {
  const sel = specOrSkip(t, 'abi-selectors.json');
  if (!sel) return;
  for (const [abi, file, signature, selector] of [
    [POX_ABI, 'EthernityImplementationV2_2_0.json', '_getDPRequestsCount()', '0xe780ada1'],
    [READER_ABI, 'IPoxReader.json', 'cheapestOffer(uint256,uint256,(uint16,uint16,uint16,uint16,uint16,uint16,uint32),uint32)', '0x40c7c586']
  ]) {
    assert.equal(new ethers.Interface(abi).getFunction(signature).selector, selector, signature);
    assert.equal(sel.entries.find((e) => e.abi === file && e.signature === signature).selector, selector, signature);
  }
});

test('the session\'s events are session-rows.json\'s, and the add\'s selector is runner-terms.json\'s', (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  const terms = specOrSkip(t, 'runner-terms.json');
  if (!sr || !terms) return;
  const iface = new ethers.Interface(POX_ABI);
  for (const name of ['SessionStarted', 'OutputRow', 'InputRow']) assert.equal(iface.getEvent(name).topicHash, sr.events[name].topic, name);
  assert.equal(iface.getFunction('addDORequestV2').selector, terms.selectors.addDORequestV2);
});

test('the token\'s allowance, approve and balanceOf are IEthernityCloudERC20\'s, and faucet() is the token\'s by its selector', (t) => {
  const files = filesOrSkip(t, ['IEthernityCloudERC20.json']);
  if (!files) return;
  const iface = new ethers.Interface(TOKEN_ABI);
  for (const name of ['allowance', 'approve', 'balanceOf']) {
    const fragment = iface.getFunction(name);
    assert.deepEqual(json(fragment), json(files['IEthernityCloudERC20.json'].getFunction(fragment.format('sighash'))), name);
  }
  assert.equal(iface.getFunction('faucet').selector, FAUCET_SELECTOR);
  assert.equal(files['IEthernityCloudERC20.json'].getFunction('faucet'), null);
});

test('the positions the runner reads of params() and parameterSet(index) name their members in the ABI files', (t) => {
  const files = filesOrSkip(t, ['IPoxPricing.json', 'IPoxMatching.json']);
  if (!files) return;
  const params = files['IPoxPricing.json'].getFunction('params()').outputs[0].components.map((c) => c.name);
  assert.equal(params.length, 18);
  assert.equal(params[PARAM_GFLOPS_MAX], 'gflopsMax');
  assert.equal(params[PARAM_MAX_ORDER_HOURS], 'maxOrderHours');
  assert.equal(params[PARAM_GFLOPS_MAX_DEFAULT], 'gflopsMaxDefault');
  assert.equal(params[PARAM_EPOCH_SECONDS], 'epochSeconds');
  const set = files['IPoxMatching.json'].getFunction('parameterSet(uint256)').outputs[0].components.map((c) => c.name);
  assert.equal(set.length, 40);
  assert.equal(set[SET_EFFECT_AT], 'effectAt');
  assert.equal(set[SET_FILE_MAX_BYTES], 'fileMaxBytes');
  assert.equal(set[SET_MESSAGE_MAX_BYTES], 'messageMaxBytes');
  assert.equal(set[SET_LIMIT_SECONDS], 'limitSeconds');
  assert.equal(set[SET_INPUT_SECONDS], 'inputSeconds');
  assert.equal(set[SET_INPUT_BLOCKS], 'inputBlocks');
  assert.equal(set[SET_ALLOWANCE_SECONDS], 'allowanceSeconds');
  assert.equal(set[SET_ALLOWANCE_BLOCKS], 'allowanceBlocks');
});

test('the close row\'s time a close reads, orderCloseRowAt, is its entry of abi-selectors.json and of the ABI file', (t) => {
  const sel = specOrSkip(t, 'abi-selectors.json');
  const files = filesOrSkip(t, ['EthernityImplementationV2_2_0.json']);
  if (!sel || !files) return;
  const signature = 'orderCloseRowAt(uint256)';
  const fragment = new ethers.Interface(POX_ABI).getFunction(signature);
  assert.equal(fragment.selector, '0x8bd01cf6');
  assert.equal(sel.entries.find((e) => e.abi === 'EthernityImplementationV2_2_0.json' && e.signature === signature).selector, '0x8bd01cf6');
  assert.deepEqual(json(fragment), json(files['EthernityImplementationV2_2_0.json'].getFunction(signature)));
});

test('the verdict of an order, its expiry, its reclaim and a sealed verdict the approvals contract holds are fragments of the release', () => {
  const pox = new ethers.Interface(POX_ABI);
  assert.ok(pox.getFunction('verdictOf(uint256)'));
  assert.ok(pox.getEvent('OrderExpired(uint256,uint256)'));
  assert.ok(pox.getFunction('reclaim(uint256)'));
  assert.ok(new ethers.Interface(APPROVALS_ABI).getFunction('verdictHeld(uint256)'));
});

test('every function and event of the runner\'s fragments is named by a module of the runner beside the ABI file', () => {
  const sources = readdirSync(REPOSITORY).filter((name) => name.endsWith('.js')).concat(['contract/operation/poxContract.js'])
    .map((name) => readFileSync(path.join(REPOSITORY, name), 'utf8')).join('\n');
  const abis = { POX_ABI, PRICING_ABI, READER_ABI, MATCHING_ABI, MATCH_READER_ABI, REGISTRY_ABI, APPROVALS_ABI, STATE_REGISTRY_ABI };
  for (const [abi, fragments] of Object.entries(abis)) {
    for (const fragment of new ethers.Interface(fragments).fragments) {
      if (fragment.type !== 'function' && fragment.type !== 'event') continue;
      assert.ok(new RegExp(`['"\`.]${fragment.name.replace(/\$/g, '\\$')}\\b`).test(sources), `${abi} ${fragment.name}`);
    }
  }
});

test('the call the trustedzone signs for a result stands in no ABI file of the release', (t) => {
  const sel = specOrSkip(t, 'abi-selectors.json');
  const files = filesOrSkip(t, ['EthernityImplementationV2_2_0.json']);
  if (!sel || !files) return;
  const signature = '_addResultToOrder(uint256,string)';
  assert.equal(files['EthernityImplementationV2_2_0.json'].getFunction(signature), null, signature);
  assert.equal(sel.entries.find((e) => e.signature === signature), undefined, signature);
});

test('the builds of a trustedzone\'s name are the image registry\'s list and the certificate of each build', () => {
  const registry = new ethers.Interface(REGISTRY_ABI);
  assert.equal(registry.getFunction('trustedZoneVersionsHash(string,string,uint256)').selector, '0xb4ef11d7');
  assert.ok(registry.getFunction('getTrustedZoneImageCertPublicKey(string)'));
  assert.ok(new ethers.Interface(POX_ABI).getFunction('getDORequestImages(uint256)'));
});
