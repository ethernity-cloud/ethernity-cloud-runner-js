// eslint-disable-next-line no-promise-executor-return
import { ethers } from 'ethers';
import { sha256 } from './crypto.js';

// eslint-disable-next-line no-promise-executor-return
export const delay = (ms) => new Promise((res) => setTimeout(res, ms));

// How many times a chain read before a DO request (the wallet's balance,
// the PoX's order count, the wallet's allowance for the PoX) is tried, and
// the pause between the tries: one RPC request the provider drops (a
// browser's "Failed to fetch") fails one try, not the request.
export const READ_ATTEMPTS = 3;
export const READ_RETRY_MS = 2000;

// The value of `read`, an async function, tried up to `attempts` times
// `delayMs` apart: a rejection before the last try is passed to `onError`
// with its try number and the read is tried again; the last try's rejection
// is thrown as it is.
export const retryRead = async (read, { attempts = READ_ATTEMPTS, delayMs = READ_RETRY_MS, onError = () => {} } = {}) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      if (attempt >= attempts) throw error;
      onError(error, attempt);
    }
    await delay(delayMs);
  }
};

// The provider's message of a failed RPC call: of a chainReads.NodeError the
// node's message (nodeMessage). ethers 6 raises a node's error answer to an
// eth_call or an eth_estimateGas, and a browser wallet's EIP-1193 rejection
// of an eth_call, as a CALL_EXCEPTION whose shortMessage is "missing revert
// data" and keeps the answer in info.error: the message of that answer's data
// (a wallet relaying its node's JSON-RPC error under "Internal JSON-RPC
// error.") or of the answer itself (a node's error, a browser's "Failed to
// fetch"). A node's error answer to another request is in info.error where
// ethers names its kind (NONCE_EXPIRED, REPLACEMENT_UNDERPRICED, ...), else
// in `error` of an UNKNOWN_ERROR ("could not coalesce error"). Without one
// the message is ethers' shortMessage, else the error's own message (a
// JsonRpcProvider throws its fetch failure as it is).
export const providerMessage = (error) =>
  error?.nodeMessage ?? error?.info?.error?.data?.message ?? error?.info?.error?.message ?? error?.error?.message ??
  error?.shortMessage ?? error?.message ?? String(error);

// The widest block range one eth_getLogs call spans. The LiteForge testnet's
// Zeeve RPC (https://rpc.testnet.liteforge.zeeve.net/) refuses a wider one
// with "eth_getLogs range exceeds 3000 blocks; split the range".
export const LOG_RANGE_BLOCKS = 3000;

export const getCurrentTime = () => {
  const today = new Date();
  const dd = String(today.getDate()).padStart(2, '0');
  const mm = String(today.getMonth() + 1).padStart(2, '0'); // January is 0!
  const yyyy = today.getFullYear();

  return `${mm}/${dd}/${yyyy}`;
};

export const getRetryDelay = (retryCount, baseDelay = 1) => baseDelay * 2 ** retryCount;
export const formatDate = (dt) => {
  // eslint-disable-next-line no-param-reassign
  if (!dt) dt = new Date();
  // eslint-disable-next-line no-unused-vars
  const padL = (nr, len = 2, chr = '0') => `${nr}`.padStart(2, chr);

  return `${padL(dt.getDate())}/${padL(dt.getMonth() + 1)}/${dt.getFullYear()} ${padL(dt.getHours())}:${padL(
    dt.getMinutes()
  )}:${padL(dt.getSeconds())}`;
};

// The bytes of a task's client challenge. The trustedzone derives the task
// wallet's key from the challenge and its own enclave challenge, which the
// result publishes: sha256(sha256(clientChallenge + enclaveChallenge)).
export const CLIENT_CHALLENGE_BYTES = 32;

// A task's client challenge: CLIENT_CHALLENGE_BYTES bytes of Web Crypto's
// crypto.getRandomValues, each written as two lowercase hex digits. The
// global crypto is defined in browsers and in Node.js from 19.0.0; Node.js 18
// defines it only with the flag --experimental-global-webcrypto.
export const generateClientChallenge = () => {
  const bytes = new Uint8Array(CLIENT_CHALLENGE_BYTES);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

export const isNullOrEmpty = (value) => value === null || value === undefined || value === '';

export const generateWallet = (clientChallenge, enclaveChallenge) => {
  try {
    const encoded = clientChallenge + enclaveChallenge;
    const hash = sha256(sha256(encoded, true), true);
    const wallet = new ethers.Wallet(`${hash}`);
    return wallet.address;
  } catch (e) {
    console.log(e);
    return false;
  }
};

export const isAddress = (address) => {
  try {
    ethers.getAddress(address);
  } catch (e) {
    return false;
  }
  return true;
};

// The node a DO request is pinned to, or '' for an unpinned request. A string
// that is an address (isAddress: any spelling ethers.getAddress takes, among
// them lowercase and without the 0x prefix) is returned in its 0x-prefixed
// EIP-55 form, the form both of its readers take: ethers resolves the `from`
// of the read of the node's requests as an ENS name when it lacks the prefix,
// and parseAddr, which the PoX reads Metadata4 with when a node places its
// order, takes the 40 hex digits after the first two characters. The zero
// address means "any node" and is returned as '': the protocol contract takes
// any non-empty Metadata4 as the address of the node the request is pinned
// to, and no node can place a request pinned to 0x0. A string that is no
// address is returned trimmed, as it is.
export const normalizeNodeAddress = (nodeAddress) => {
  const address = String(nodeAddress ?? '').trim();
  if (!isAddress(address)) return address;
  const node = ethers.getAddress(address);
  return node === ethers.ZeroAddress ? '' : node;
};
