// utils.providerMessage names a failed RPC call by the provider's own
// message: for a browser wallet's EIP-1193 rejection, which ethers raises as
// a CALL_EXCEPTION reading "missing revert data", the rejection's own
// message; for a node's answer to a request ethers does not coalesce, the
// node's message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { TOKEN_ABI } from '../contract/abi/tokenAbi.js';
import { ProviderAccountSigner } from '../walletContext.js';
import { providerMessage } from '../utils.js';

// Hardhat's account 0.
const WALLET = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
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
