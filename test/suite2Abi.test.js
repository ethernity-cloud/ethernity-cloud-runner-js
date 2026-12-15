// The ABI fragments the runner calls for suite 2 against
// pox-smart-contract-litvm spec/abi-selectors.json: the session's functions
// and events of IEthernityCloudV2 (contract/abi/poxSessionAbi.js), the key-set
// views of IECImageRegistryV4, the PoX's approvalsAddress() and the approvals
// contract's registry() (keySet.js), each fragment's selector or topic the
// file's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { specOrSkip } from './helpers/litvmSpec.js';
import poxSessionAbi from '../contract/abi/poxSessionAbi.js';
import { APPROVALS_REGISTRY_ABI, POX_APPROVALS_ABI, REGISTRY_KEY_SET_ABI } from '../keySet.js';

const entriesOf = (sel, abi) => Object.fromEntries(sel.entries.filter((e) => e.abi === abi).map((e) => [e.signature, e]));

const check = (fragments, entries) => {
  const iface = new ethers.Interface(fragments);
  iface.forEachFunction((f) => assert.equal(f.selector, entries[f.format('sighash')]?.selector, f.format('sighash')));
  iface.forEachEvent((e) => assert.equal(e.topicHash, entries[e.format('sighash')]?.topic0, e.format('sighash')));
};

test('the session\'s fragments are IEthernityCloudV2\'s', (t) => {
  const sel = specOrSkip(t, 'abi-selectors.json');
  if (!sel) return;
  check(poxSessionAbi, entriesOf(sel, 'IEthernityCloudV2.json'));
  check(POX_APPROVALS_ABI, entriesOf(sel, 'IEthernityCloudV2.json'));
  const sr = specOrSkip(t, 'session-rows.json');
  const iface = new ethers.Interface(poxSessionAbi);
  for (const name of ['SessionStarted', 'OutputRow', 'InputRow']) assert.equal(iface.getEvent(name).topicHash, sr.events[name].topic, name);
});

test('the key-set views are IECImageRegistryV4\'s and registry() is IPoxApprovals\'s', (t) => {
  const sel = specOrSkip(t, 'abi-selectors.json');
  if (!sel) return;
  check(REGISTRY_KEY_SET_ABI, entriesOf(sel, 'IECImageRegistryV4.json'));
  check(APPROVALS_REGISTRY_ABI, entriesOf(sel, 'IPoxApprovals.json'));
});
