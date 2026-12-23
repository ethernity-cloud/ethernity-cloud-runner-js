// utils.normalizeNodeAddress: the node a request is pinned to, in the form
// the PoX reads metadata4 in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { normalizeNodeAddress } from '../utils.js';

const NODE = ethers.getAddress('0xabcdefabcdefabcdefabcdefabcdefabcdefabcd');

test('normalizeNodeAddress is the 0x-prefixed EIP-55 form of an address in any spelling, \'\' for no node and for the zero address, and any other string trimmed', () => {
  for (const spelling of [NODE, NODE.toLowerCase(), NODE.slice(2), NODE.slice(2).toLowerCase(), `0x${NODE.slice(2).toUpperCase()}`, ` ${NODE.toLowerCase()}\n`]) {
    assert.equal(normalizeNodeAddress(spelling), NODE, spelling);
  }
  for (const none of ['', '   ', null, undefined, ethers.ZeroAddress, ethers.ZeroAddress.slice(2), ` ${ethers.ZeroAddress} `]) {
    assert.equal(normalizeNodeAddress(none), '', String(none));
  }
  // A string that is no address: too short, a name, and a mixed-case spelling whose checksum is wrong.
  const miscased = `0x${[...NODE.slice(2)].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('')}`;
  assert.throws(() => ethers.getAddress(miscased));
  for (const [given, kept] of [['0x1234', '0x1234'], [' node.eth ', 'node.eth'], [miscased, miscased]]) {
    assert.equal(normalizeNodeAddress(given), kept);
  }
});
