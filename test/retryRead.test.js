// A read before a request is tried READ_ATTEMPTS times READ_RETRY_MS apart
// (utils.retryRead), each failed try but the last reported, the last one's
// error thrown as it is; utils.providerMessage names a failed RPC call by the
// provider's own message: for a browser wallet's EIP-1193 rejection, which
// ethers raises as a CALL_EXCEPTION reading "missing revert data", the
// rejection's own message.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { TOKEN_ABI } from '../contract/abi/tokenAbi.js';
import { ProviderAccountSigner } from '../walletContext.js';
import { READ_ATTEMPTS, READ_RETRY_MS, providerMessage, retryRead } from '../utils.js';

const WALLET = '0x4d0bb63ae867d04dd627fceb4519c9b93d2717b4';
const TOKEN = '0x02882F03097fE8cD31afbdFbB5D72a498B41112c';
// The browser's network error as fetch throws it, and as a browser wallet
// relays it under its own JSON-RPC error.
const fetchFailed = () => new TypeError('Failed to fetch');
const relayed = () => ({ code: -32603, message: 'Internal JSON-RPC error.', data: { message: 'Failed to fetch' } });
const FETCH_FAILED = 'Failed to fetch';

// A browser wallet (an EIP-1193 provider) on the bloxberg testnet holding
// `accounts`, whose every other request is rejected with `reject()`.
const browserWallet = (reject, accounts = [WALLET]) => ({
  request: async ({ method }) => {
    if (method === 'eth_chainId') return '0x2323';
    if (method === 'eth_accounts') return accounts;
    throw reject();
  }
});

// The error ethers throws for a balanceOf a browser wallet rejects with
// `reject()`.
const callException = async (reject) => {
  const provider = new ethers.BrowserProvider(browserWallet(reject));
  const token = new ethers.Contract(TOKEN, TOKEN_ABI, new ProviderAccountSigner(provider));
  try {
    return await token.balanceOf(WALLET).then(() => assert.fail('answered'), (e) => e);
  } finally {
    provider.destroy();
  }
};
const FETCH_EXCEPTION = await callException(fetchFailed);
const RELAYED_EXCEPTION = await callException(relayed);

// A read answering `answers` in turn, the last one from then on; an Error
// among them is thrown. `calls` lists the arguments of the reads.
const reading = (answers) => {
  const read = async (...args) => {
    const answer = answers[Math.min(read.calls.length, answers.length - 1)];
    read.calls.push(args);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  read.calls = [];
  return read;
};

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('ethers raises a browser wallet\'s rejection of an eth_call as a CALL_EXCEPTION reading "missing revert data"; providerMessage names the rejection', () => {
  for (const exception of [FETCH_EXCEPTION, RELAYED_EXCEPTION]) {
    assert.equal(exception.code, 'CALL_EXCEPTION');
    assert.equal(exception.shortMessage, 'missing revert data');
    assert.equal(providerMessage(exception), FETCH_FAILED);
  }
  assert.equal(FETCH_EXCEPTION.info.error.message, FETCH_FAILED);
  assert.deepEqual(RELAYED_EXCEPTION.info.error.data, { message: FETCH_FAILED });
  // A node's answer to a request ethers does not coalesce is named by the
  // node's message; an error ethers raises with no answer in it by its short
  // message; an error of the platform's by its message.
  assert.equal(providerMessage(ethers.makeError('could not coalesce error', 'UNKNOWN_ERROR', { error: { code: -32000, message: 'already known' } })), 'already known');
  assert.equal(providerMessage(ethers.makeError('could not coalesce error', 'UNKNOWN_ERROR', {})), 'could not coalesce error');
  assert.equal(providerMessage(fetchFailed()), FETCH_FAILED);
  assert.equal(providerMessage(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8545'), { code: 'ECONNREFUSED' })), 'connect ECONNREFUSED 127.0.0.1:8545');
  assert.equal(providerMessage('timeout'), 'timeout');
});

test('retryRead tries a read up to three times: a read that fails twice then succeeds passes, each failure reported with its try', async () => {
  const [first, second] = [fetchFailed(), FETCH_EXCEPTION];
  const read = reading([first, second, '751.0']);
  const failures = [];
  assert.equal(await retryRead(read, { delayMs: 1, onError: (error, attempt) => failures.push([error, attempt]) }), '751.0');
  assert.equal(read.calls.length, 3);
  assert.deepEqual(failures, [[first, 1], [second, 2]]);
  // A read that succeeds at once is read once and reports nothing.
  const once = reading(['751.0']);
  assert.equal(await retryRead(once, { delayMs: 1, onError: () => assert.fail('reported') }), '751.0');
  assert.equal(once.calls.length, 1);
});

test('a read that fails three times throws the last error as it is, after the two reported failures', async () => {
  const errors = [fetchFailed(), fetchFailed(), RELAYED_EXCEPTION];
  const read = reading(errors);
  const failures = [];
  await assert.rejects(retryRead(read, { delayMs: 1, onError: (error, attempt) => failures.push([error, attempt]) }), (e) => e === errors[2]);
  assert.equal(read.calls.length, 3);
  assert.deepEqual(failures, [[errors[0], 1], [errors[1], 2]]);
});

test('the tries are three, two seconds apart', async () => {
  assert.equal(READ_ATTEMPTS, 3);
  assert.equal(READ_RETRY_MS, 2000);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const read = reading([fetchFailed(), '751.0']);
    const pending = retryRead(read);
    await settle();
    assert.equal(read.calls.length, 1);
    // One millisecond short of the pause the read is not tried again.
    mock.timers.tick(READ_RETRY_MS - 1);
    await settle();
    assert.equal(read.calls.length, 1);
    mock.timers.tick(1);
    assert.equal(await pending, '751.0');
    assert.equal(read.calls.length, 2);
  } finally {
    mock.timers.reset();
  }
});
