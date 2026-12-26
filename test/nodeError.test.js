// A node's JSON-RPC error answer, over the stand-in chain with the release's
// contracts (runnerWorld.js, flowWorld.js): the runner's own line names the
// read or the send that met it, the node's message and what follows, for a
// read of the wait for a node (made again), a gas estimate and a first
// hand-over (nothing sent); a revert stays the contract's answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { ECLog, ECStatus } from '../enums.js';
import { POX_ABI } from '../contract/abi/poxAbi.js';
import { CHAIN_POLL_SECONDS, NodeError, isRevert, nodeErrorMessage } from '../chainReads.js';
import { SendRefused } from '../sends.js';
import { providerMessage } from '../utils.js';
import { rpcError, revertError } from './helpers/chainStandIn.js';
import { WALLET, runnerWorld } from './helpers/runnerWorld.js';
import { runOf, worldOrSkip } from './helpers/flowWorld.js';

const MESSAGE = 'the node is out of its request quota';
const pox = new ethers.Interface(POX_ABI);

// Answers the first request of `method` of `w`'s chain (an eth_call of the
// function `name`, where given) with a JSON-RPC error of MESSAGE; `answered`
// records it.
const once = (w, method, name = null) => {
  const answered = [];
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (asked, params, index) => {
    const selector = name === null ? null : pox.getFunction(name).selector;
    if (asked === method && !answered.length && (selector === null || String(params[0].data).startsWith(selector))) {
      answered.push(asked);
      throw rpcError(-32005, MESSAGE);
    }
    return answer(asked, params, index);
  };
  return answered;
};

test('a read of the wait for a node that meets a node\'s error is told by the runner at INFO and made again', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const answered = once(w, 'eth_call', 'orderOfDORequest');
  assert.equal(await runOf(w), null);
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
  assert.deepEqual(answered, ['eth_call']);
  const told = `The read of orderOfDORequest(0) met the node's error (${MESSAGE}); it is made again in ${CHAIN_POLL_SECONDS} s.`;
  assert.ok(w.events.some(([message, level]) => message === told && level === ECLog.INFO));
});

test('a gas estimate that meets a node\'s error is told by the runner, and nothing is sent', async () => {
  const w = runnerWorld();
  w.pox.state.ledger[WALLET.toLowerCase()] = 100n;
  w.chain.mine();
  const answered = once(w, 'eth_estimateGas');
  await assert.rejects(w.runner.withdraw(30n), (e) => providerMessage(e) === MESSAGE && !(e instanceof SendRefused));
  assert.deepEqual(answered, ['eth_estimateGas']);
  assert.deepEqual(w.chain.sent, []);
  const told = `The withdrawal of 30 wei: the node answered its gas estimate with an error (${MESSAGE}); nothing was sent.`;
  assert.ok(w.events.some(([message, level]) => message === told && level === ECLog.WARNING));
});

test('a first hand-over that meets a node\'s error is told by the runner, and nothing is sent', async () => {
  const w = runnerWorld();
  w.pox.state.ledger[WALLET.toLowerCase()] = 100n;
  w.chain.mine();
  w.chain.sendHooks.push(() => {
    throw rpcError(-32000, MESSAGE);
  });
  await assert.rejects(w.runner.withdraw(30n), (e) => e instanceof SendRefused && e.reason === MESSAGE);
  assert.equal(new Set(w.chain.sent).size, 1);
  assert.equal(w.chain.pool.size, 0);
  assert.equal(w.pox.state.ledger[WALLET.toLowerCase()], 100n);
  const told = `The withdrawal of 30 wei: the node refused the transaction (${MESSAGE}); nothing was sent.`;
  assert.ok(w.events.some(([message, level]) => message === told && level === ECLog.WARNING));
});

test('a node\'s error answer is told apart from a revert and from a block a replica does not hold, and a revert from both (isRevert)', async () => {
  const w = runnerWorld();
  const reads = w.runner.chainReads();
  const contract = new ethers.Contract(w.pox.address, POX_ABI, w.provider);
  const answer = w.chain.answer.bind(w.chain);
  let error = null;
  w.chain.answer = (method, params, index) => {
    if (error !== null && method === 'eth_call') throw error;
    return answer(method, params, index);
  };
  const head = (await reads.head()).number;
  error = rpcError(-32005, MESSAGE);
  await assert.rejects(reads.call(head, contract, 'getOrderStatus', 7), (e) => {
    assert.ok(e instanceof NodeError);
    assert.equal(e.read, 'getOrderStatus(7)');
    assert.equal(e.nodeMessage, MESSAGE);
    assert.equal(e.message, `The read of getOrderStatus(7) met the node's error (${MESSAGE})`);
    assert.equal(providerMessage(e), MESSAGE);
    assert.equal(nodeErrorMessage(e), MESSAGE);
    return true;
  });
  for (const revert of [revertError('The order id does not exist'), rpcError(-32000, 'execution reverted'), rpcError(-32015, 'VM execution error.', 'Reverted 0x08c379a0')]) {
    error = revert;
    await assert.rejects(reads.call(head, contract, 'getOrderStatus', 7), (e) => e.code === 'CALL_EXCEPTION' && nodeErrorMessage(e) === null);
  }
  error = null;
  w.chain.answer = (method, params, index) => {
    if (method === 'eth_getBlockByNumber') throw rpcError(-32005, MESSAGE);
    return answer(method, params, index);
  };
  await assert.rejects(reads.head(), (e) => e instanceof NodeError && e.read === 'the block latest' && e.nodeMessage === MESSAGE);
  // A revert is a CALL_EXCEPTION with revert data or a node's answer that
  // names one; a block the replica does not hold and another node's error
  // are none.
  const calls = [
    [revertError('The order id does not exist'), true], [rpcError(-32000, 'execution reverted'), true],
    [rpcError(-32015, 'VM execution error.', 'Reverted 0x08c379a0'), true], [rpcError(-32000, 'header not found'), false], [rpcError(-32005, MESSAGE), false]
  ];
  for (const [answered, reverts] of calls) {
    w.chain.answer = (method, params, index) => {
      if (method === 'eth_call') throw answered;
      return answer(method, params, index);
    };
    const thrown = await w.provider.call({ to: w.pox.address, data: pox.encodeFunctionData('getOrderStatus', [7]) }).then(() => null, (e) => e);
    assert.equal(thrown.code, 'CALL_EXCEPTION', answered.message);
    assert.equal(isRevert(thrown), reverts, answered.message);
  }
  assert.equal(isRevert(ethers.makeError('missing revert data', 'CALL_EXCEPTION', { data: null, info: { error: new TypeError('Failed to fetch') } })), false);
  assert.equal(isRevert(ethers.makeError('missing revert data', 'CALL_EXCEPTION', { data: null })), false);
  // A browser wallet relays a node's error under its own; a fetch that
  // failed carries no node's answer, relayed or not.
  const relayed = (data) => ethers.makeError('missing revert data', 'CALL_EXCEPTION', { data: null, info: { error: { code: -32603, message: 'Internal JSON-RPC error.', data } } });
  assert.equal(nodeErrorMessage(relayed({ code: -32005, message: MESSAGE })), MESSAGE);
  assert.equal(nodeErrorMessage(relayed({ message: 'Failed to fetch' })), null);
  assert.equal(nodeErrorMessage(ethers.makeError('missing revert data', 'CALL_EXCEPTION', { data: null, info: { error: new TypeError('Failed to fetch') } })), null);
});
