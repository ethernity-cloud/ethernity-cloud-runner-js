// utils.queryFilterChunked: a contract's logs read over consecutive ranges of
// at most LOG_RANGE_BLOCKS blocks, the Zeeve RPC of the LiteForge testnet
// refusing a wider eth_getLogs range ("eth_getLogs range exceeds 3000 blocks;
// split the range").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOG_RANGE_BLOCKS, queryFilterChunked } from '../utils.js';

const FILTER = { topics: ['0xplaced'] };

// A placement log at `blockNumber`, with the args of _orderPlacedEV as ethers
// gives them: positional and named.
const placedAt = (blockNumber, orderNumber, doRequestId) => ({
  blockNumber,
  args: Object.assign([BigInt(orderNumber), BigInt(doRequestId), 3n], {
    _orderNumber: BigInt(orderNumber),
    _doRequestId: BigInt(doRequestId),
    _dpRequestId: 3n
  })
});

// A contract whose queryFilter records each range it is asked for and answers
// with the logs among `logs` that the range holds; a range among `failing`
// (by its from block) throws instead.
const contractHolding = (logs = [], failing = []) => {
  const ranges = [];
  return {
    ranges,
    filters: { _orderPlacedEV: () => FILTER },
    queryFilter: async (filter, from, to) => {
      assert.equal(filter, FILTER);
      ranges.push([from, to]);
      if (failing.includes(from)) throw new Error(`range ${from}..${to} refused`);
      return logs.filter((log) => log.blockNumber >= from && log.blockNumber <= to);
    }
  };
};

test('the range limit is the 3000 blocks of the Zeeve RPC', () => {
  assert.equal(LOG_RANGE_BLOCKS, 3000);
});

test('a range within the limit is read in one call with its own bounds', async () => {
  const contract = contractHolding([placedAt(250, 7, 9)]);
  const logs = await queryFilterChunked(contract, FILTER, 100, 400);
  assert.deepEqual(contract.ranges, [[100, 400]]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].blockNumber, 250);
  await queryFilterChunked(contract, FILTER, 0, 2999);
  assert.deepEqual(contract.ranges[1], [0, 2999]);
  await queryFilterChunked(contract, FILTER, 500, 500);
  assert.deepEqual(contract.ranges[2], [500, 500]);
});

test('a range wider than the limit is read in consecutive ranges of at most 3000 blocks, the logs concatenated in order', async () => {
  const placed = [101, 3100, 3101, 9000, 10100].map((block, i) => placedAt(block, i + 1, 9));
  const contract = contractHolding(placed);
  const logs = await queryFilterChunked(contract, FILTER, 101, 10100);
  assert.deepEqual(contract.ranges, [[101, 3100], [3101, 6100], [6101, 9100], [9101, 10100]]);
  for (const [from, to] of contract.ranges) assert.ok(to - from + 1 <= LOG_RANGE_BLOCKS, `${from}..${to}`);
  assert.deepEqual(logs.map((log) => log.blockNumber), [101, 3100, 3101, 9000, 10100]);
  const oneOver = contractHolding();
  await queryFilterChunked(oneOver, FILTER, 0, 3000);
  assert.deepEqual(oneOver.ranges, [[0, 2999], [3000, 3000]]);
});

test('an empty range reads nothing', async () => {
  const contract = contractHolding([placedAt(5, 1, 9)]);
  assert.deepEqual(await queryFilterChunked(contract, FILTER, 5, 4), []);
  assert.deepEqual(contract.ranges, []);
});

test('a range the RPC refuses fails the read, with no log of the ranges before it', async () => {
  const contract = contractHolding([placedAt(10, 1, 9)], [3000]);
  await assert.rejects(queryFilterChunked(contract, FILTER, 0, 7000), /range 3000\.\.5999 refused/);
  assert.deepEqual(contract.ranges, [[0, 2999], [3000, 5999]]);
});
