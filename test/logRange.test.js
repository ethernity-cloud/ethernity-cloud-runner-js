// utils.LOG_RANGE_BLOCKS: the widest eth_getLogs range of one call, the Zeeve
// RPC of the LiteForge testnet refusing a wider one ("eth_getLogs range
// exceeds 3000 blocks; split the range").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOG_RANGE_BLOCKS } from '../utils.js';

test('the range limit is the 3000 blocks of the Zeeve RPC', () => {
  assert.equal(LOG_RANGE_BLOCKS, 3000);
});
