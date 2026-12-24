import { ethers } from 'ethers';
import * as ipfsClient from './ipfs.js';
import {
  delay,
  formatDate,
  generateClientChallenge,
  generateWallet,
  LOG_RANGE_BLOCKS,
  normalizeNodeAddress,
  parseTransactionBytes,
  providerMessage,
  queryFilterChunked,
  READ_ATTEMPTS,
  READ_RETRY_MS
} from './utils.js';
import { sha256 } from './crypto.js';
import { bytesToHex, utf8Bytes } from './suite2Crypto.js';
import { KIND, challengeLine, challengeLineRefs, sealEnvelope } from './suite2Envelope.js';
import { challengeBlob } from './challengeBlob.js';
import { newResultKey, openResult } from './resultSeal.js';
import { KeyRing, ResultKeyStoreError, mayLose, openResultKeyStore, resultKeySeal } from './resultKeyStore.js';

export { configureResultKeyStore, openResultKeyStore } from './resultKeyStore.js';
export { KeySetRefusedError } from './keySet.js';
import { imageString, inputString, payloadString, readSuitePrefix, reservedPrefix } from './suitePrefix.js';
import { proofKey, v6tCheck } from './proofTags.js';
import { pointerOf, storedCid } from './storedResult.js';
import { resolveWalletContext } from './walletContext.js';
import ESRContract from './contract/operation/esrContract.js';
import { StateCache, parseResultEnvelope } from './stateCache.js';
import { EthernityCloudSession } from './session.js';
import {
  ECEvent,
  ECStatus,
  ECLog,
  ECOrderTaskStatus,
  ZERO_CHECKSUM,
  ECAddress,
  ECError,
  ECNetworkTable,
  UNSAFE_NETWORK_SUFFIX,
  UNSAFE_TRUSTEDZONE_SUFFIX,
  networkEntry,
  resolveNetworkWord,
  taskStatusName,
  isOperatorFaultCode
} from './enums.js';
import PoxContract, { deploymentOf } from './contract/operation/poxContract.js';
import { OLDER_CALLS_ABI } from './contract/abi/olderCallsAbi.js';
import { PARAM_GFLOPS_MAX, PARAM_GFLOPS_MAX_DEFAULT, PARAM_MAX_ORDER_HOURS, PRICING_ABI, REGISTRY_ABI } from './contract/abi/poxAbi.js';
import { ChainReads, Clock, challengeOf, requestOf, requestStrings } from './chainReads.js';
import { FeeCeilingError, SendRefused, SendReverted, Sender, runEnded } from './sends.js';
import {
  CLAIMS_ON, LARGE_FILE, NO_COMMITS, ORDER_OPEN, ORDER_PROCESSING, QUOTE_PAGE, QUOTE_PAGE_DEFAULT, REQUEST_AVAILABLE, REQUEST_CANCELED, T3,
  TermsReads, TermsRefused, addArguments, addTerms, addedBy, bidOfQuote, blockAtTime, epcUnits, escrowOf, fileMaxBytes,
  ledgerCharge, recordsText, settingsOf
} from './requestTerms.js';
import { readKeySets, resolveKeyStore } from './keySet.js';

// Deep, browser-safe object dump for DEBUG events. Replaces node's util.inspect
// so the runner no longer pulls in the `util` polyfill — that polyfill does
// bare `process.env.NODE_DEBUG` / `process.pid` accesses that crash in non-Node
// bundles (browsers without a process shim). Handles the two things a plain
// JSON.stringify chokes on here: bigints and circular refs (ethers tx/receipt
// objects). Mirrors `util.inspect(x, {depth: null})` closely enough for a debug
// log line.
const inspect = (value) => {
  const seen = new WeakSet();
  try {
    return JSON.stringify(
      value,
      (_key, val) => {
        if (typeof val === 'bigint') return `${val}n`;
        if (typeof val === 'object' && val !== null) {
          if (seen.has(val)) return '[Circular]';
          seen.add(val);
        }
        return val;
      },
      2
    );
  } catch (e) {
    return String(value);
  }
};

// Calls handler(...args) for each `eventName` log the contract emits from the
// current block on, until the returned stop() runs. A contract.on()
// subscription reads its logs in a promise ethers never handles, so one failed
// eth_getLogs -- a load-balanced RPC whose backend has not reached the block
// yet -- is an unhandled rejection, which ends a Node process. Here a failed
// read is retried over the same range on the next tick. The range is read in
// LOG_RANGE_BLOCKS chunks (queryFilterChunked): the Zeeve RPC of the LiteForge
// testnet refuses an eth_getLogs range wider than 3000 blocks, and a watcher
// whose last tick is further behind the head than that catches up chunk by
// chunk.
const watchEvent = (contract, provider, eventName, handler, intervalMs = 4000) => {
  let stopped = false;
  let from = null;
  const filter = contract.filters[eventName]();
  (async () => {
    while (!stopped) {
      try {
        const head = await provider.getBlockNumber();
        if (from === null) from = head;
        if (head >= from) {
          const logs = await queryFilterChunked(contract, filter, from, head);
          if (stopped) return;
          logs.forEach((log) => { if (log.args) handler(...log.args); });
          from = head + 1;
        }
      } catch (e) {
        // The same range is read again on the next tick.
      }
      await delay(intervalMs);
    }
  })();
  return () => { stopped = true; };
};

const LAST_BLOCKS = 20;
const VERSION = 'v3';
// How long, in chain time from the request's createdAt or from a rejection,
// a run waits for a node to place an order on its DO request before it
// cancels it; run() and runSession() take options.orderWaitSeconds.
export const DEFAULT_ORDER_WAIT_SECONDS = 1800;
// The chain time past the first block read past a deadline at which the
// runner sends what it ends by time: the first block after a standstill
// carries the whole gap, and a node's send held in the pool meanwhile is
// mined first.
export const CANCEL_AFTER_SECONDS = 60;
// How often the wait for a node is told.
export const ORDER_WAIT_TOLD_SECONDS = 60;
// The time past the order's start time-out its end must lie ahead of the
// block for the order to be approved: the trustedzones' stop margin and
// start allowance (result-fields.json v6.run.networks startAllowanceSeconds).
export const APPROVAL_MARGIN_SECONDS = 600;
// settlementOutcome of a rejected order.
export const OUTCOME_REJECTED = 4;
// How many times an add refused or reverted is tried again once the escrow
// or the funds moved, and a cancelRequest whose request a node booked.
export const ADD_ATTEMPTS = 3;
export const CANCEL_ATTEMPTS = 3;
// The hours listRequests looks back past the longest order where it is
// given none: a day.
export const LIST_REQUESTS_EXTRA_HOURS = 24;
// How often the chain is read while the order a node places on the request
// and its approval are waited for, and a read of a wait that failed is made
// again.
export const CHAIN_POLL_SECONDS = 5;
// What a run is refused with that names no IPFS API of the caller's own.
export const NO_STORAGE = "No IPFS API of the caller's own is set: a run's files are added to a Kubo RPC API the caller names " +
  'with initializeStorage(url, undefined, undefined, token) before the run, and no payload intake serves a network of this ' +
  'release. Nothing was sent.';
// How the escrow of a request comes back.
export const RECOVER = 'on a connected runner of the same network and wallet, runner.cancelRequest(id) returns ' +
  'the escrow while no order of the request runs; once a node has placed an order on it, ' +
  'listSessions() names the order and attachSession(orderId) gives a handle that closes it.';

// A run's failure after its request was added: `doRequestId` and, once
// known, `orderId` name them.
export class RequestError extends Error {
  constructor(message, doRequestId, orderId, options = undefined) {
    super(message, options);
    this.name = 'RequestError';
    this.doRequestId = doRequestId;
    this.orderId = orderId;
  }
}

// No node placed an order on the request in its wait: it is cancelled, and
// its escrow is in the wallet's balance inside the PoX. Its code is
// ECError.NO_NODE.
export class NoNodeError extends RequestError {
  constructor(message, doRequestId, orderId) {
    super(message, doRequestId, orderId);
    this.name = 'NoNodeError';
    this.code = ECError.NO_NODE;
  }
}

// The name of the type of `value`, for a refusal's text.
const typeName = (value) => {
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'object') return value.constructor ? value.constructor.name : 'object';
  return typeof value;
};

// The { to, data } of the call of `contract`'s function `name` with `args`.
const callOf = async (contract, name, ...args) => ({ to: await contract.getAddress(), data: contract.interface.encodeFunctionData(name, args) });
// How long the read of an order placed moments ago is retried, and how often:
// a replica of a load-balanced RPC that has not seen the placing block yet
// reverts _getOrder (bloxberg testnet, 2026-10-24: ten concurrent clients,
// one run failed on the read right after its _orderPlacedEV).
export const ORDER_READ_RETRY_MS = 120000;
export const ORDER_READ_POLL_MS = 2000;
// A node whose DP request advertises DP_STARTED_ROW_CAPABILITY in its
// metadata4 adds an ORDER_STARTED_KEY row, 'v1:<order>:<block>', to that DP
// request when it begins running an order. An order of such a node with no row
// ORDER_START_WINDOW_BLOCKS blocks after it entered processing is treated as
// abandoned by its node (operatorFault) and resubmitted.
export const ORDER_STARTED_KEY = 'etny-st';
export const ORDER_START_WINDOW_BLOCKS = 10;
export const DP_STARTED_ROW_CAPABILITY = 'startrow=v1';

// Whether a DP request's metadata4 says its node adds started rows.
export const startedRowAdvertised = (metadata4) => String(metadata4 || '').split(';').includes(DP_STARTED_ROW_CAPABILITY);

// The order id a started row names, or null for a value of another shape.
export const startedRowOrder = (value) => {
  const parts = String(value || '').trim().split(':');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const order = Number(parts[1]);
  return Number.isInteger(order) && parts[2] !== '' && Number.isInteger(Number(parts[2])) ? order : null;
};

// The verdict on an order's start from its DP request's [key, value] rows:
// 'started' when a started row names it, 'late' when `block` is past
// `windowEnd` without one, else 'waiting'.
export const orderStartVerdict = (rows, orderId, block, windowEnd) => {
  if (rows.some(([key, value]) => key === ORDER_STARTED_KEY && startedRowOrder(value) === orderId)) return 'started';
  return block > windowEnd ? 'late' : 'waiting';
};

// The VERSION() of the PoX of this release (Ethernity20.sol).
export const RELEASE_VERSION = '2.0';
// The bit of suitesAdmitted() that admits suite 2: bit s - 1 for suite s.
export const SUITE2_BIT = 2;
// The contracts the PoX names, by the record's key and the PoX's function.
export const RELEASE_POINTERS = [
  ['imageRegistry', 'imageRegistryAddress'], ['stateRegistry', 'stateRegistryAddress'], ['approvals', 'approvalsAddress'],
  ['matching', 'matchingAddress'], ['pricing', 'pricingAddress'], ['reader', 'readerAddress'],
  ['reservationBroker', 'reservationBrokerAddress']
];
// The chain time back from the head in which the wallet's open requests are
// told before an add (requestTerms.T3).
export const OPEN_REQUESTS_SECONDS = 7200;
// The requests the runners of this process hold, as '<chain id>|<pox>|<id>'.
const HELD_REQUESTS = new Set();

// Whether the runner reads result.txt of a result whose signer passed, by its
// task code. Under CONFIG_ERROR (32) it does not: an order whose challenge
// holds no result key ends under 32 with no result.txt stored
// (challenge-blob.json trustedzone.ends, result-seal.json reader.noResultKey),
// and where the CID such a stored result names points is not specified; the
// runner reports the order as its request's defect, not the operator's.
export const opensResultTxt = (taskCode) => parseInt(taskCode, 10) !== 32;

class EthernityCloudRunner extends EventTarget {
  constructor(networkAddress = ECAddress.BLOXBERG.TESTNET_ADDRESS, walletOptions = {}, chainId = undefined) {
    super();
    this.networkAddress = networkAddress;
    // LOCAL mode: run tasks against the SDK's local test API (`ecld-test
    // serve`) instead of the blockchain. Same runner surface — run(), events,
    // getResult() — no wallet, no gas, no SGX. Endpoint override:
    // new EthernityCloudRunner('LOCAL', { localEndpoint: 'http://...' }).
    this.localMode = networkAddress === 'LOCAL';
    if (this.localMode) {
      this.localEndpoint = ((walletOptions && walletOptions.localEndpoint) ||
        'http://127.0.0.1:8745').replace(/\/$/, '');
      this.resetState();
      return;
    }
    // The network the word names (enums.resolveNetworkWord): the chain id
    // tells the IoTeX and the LitVM testnets apart, which share one word;
    // without it the chain is read from the wallet's provider before the run
    // (resolveNetworkContext). A 1.x word throws, naming the package that
    // serves it.
    this.chainId = chainId;
    const word = resolveNetworkWord(networkAddress, chainId);
    if (word === null) {
      throw new Error('Invalid network address');
    }
    this.entry = word.entry || null;
    // walletOptions.contracts: { pox, token } of a deployment the table does
    // not hold (PoxContract.deploymentOf), refused here in any other form.
    this.contracts = walletOptions && walletOptions.contracts;
    if (this.entry) deploymentOf(this.entry, this.contracts);
    // Resolve the wallet once (raw privateKey / injected signer / provider, or
    // MetaMask via window.ethereum when no options are given) and share it with
    // every contract so they all talk to the same chain and wallet. We do NOT
    // retain the raw walletOptions on the instance so the private key isn't
    // exposed as an extra, easily-serialisable field on the runner.
    this.walletContext = resolveWalletContext(this.entry ? this.entry.rpcUrl : undefined, walletOptions || {});
    // The steady clock of the runner's waits; close() ends its sends and
    // waits; the fee ceiling setMaxFeePerGas gave, in gwei, null for none.
    this.clock = new Clock();
    this.closed = false;
    this.maxFeePerGas = null;
    this.resetState();
    this.initializeContracts();
  }

  // The sends of the runner (sends.Sender) through its PoX contract's
  // provider and signer, told at WARNING; ended once close() was called.
  sender() {
    return new Sender({
      provider: this.pox.getProvider(),
      signer: this.pox.getSigner(),
      entry: this.entry,
      told: (text) => this.dispatchECEvent(text, ECLog.WARNING),
      ended: () => this.closed,
      clock: this.clock,
      maxFeePerGasGwei: () => this.maxFeePerGas
    });
  }

  // The reads of the runner's chain (chainReads.ChainReads), ended once
  // close() was called.
  chainReads() {
    return new ChainReads(this.pox.getProvider(), this.clock, () => this.closed);
  }

  // Ends the runner's sends and waits: no further transaction is sent, and
  // every wait ends with an Error whose code is ECError.CLOSED.
  close() {
    this.closed = true;
  }

  // The fee ceiling of a send of a key the program holds on a network whose
  // fees follow EIP-1559, in whole gwei (sends.Sender.feeCeiling).
  setMaxFeePerGas(gwei) {
    if (!Number.isSafeInteger(gwei) || gwei < 1) {
      throw new TypeError(`setMaxFeePerGas takes a positive whole number of gwei, not ${gwei}`);
    }
    this.maxFeePerGas = gwei;
  }

  // LOCAL mode task flow: same events as a real run, executed by the local
  // test API (the enclave's own executor) instead of the network.
  async runLocal(code) {
    const post = async (path, body) => {
      const res = await fetch(this.localEndpoint + path, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      if (!res.ok) throw new Error(`local API ${path} -> HTTP ${res.status}`);
      return res.json();
    };
    try {
      this.progress = ECEvent.INIT;
      let health;
      try {
        health = await post('/v1/health');
      } catch (e) {
        throw new Error(
          `Local test API not reachable at ${this.localEndpoint} — start it with 'ecld-test serve'. (${e.message})`
        );
      }
      this.dispatchECEvent(`LOCAL mode: backend functions ${JSON.stringify(health.backend)}`);
      this.progress = ECEvent.IN_PROGRESS;
      this.dispatchECEvent('Executing task on the local test API...');
      const resp = await post('/v1/task', { payload: code, input: this.inputData || null });
      this.result = this._applyEnvelope(resp.result);
      this.resultTaskCode = resp.task_code;
      this.resultTaskCodeName = resp.task_code_name;
      this.progress = ECEvent.FINISHED;
      if (resp.task_code === 0) {
        this.status = ECStatus.SUCCESS;
        this.dispatchECEvent('Task completed successfully (LOCAL mode).');
      } else {
        this.status = ECStatus.ERROR;
        this.lastError = `The task failed with ${resp.task_code_name} (${resp.task_code})`;
        this.dispatchECEvent(`Task failed (LOCAL mode): ${resp.task_code_name} — ${resp.result}`);
      }
      return resp.task_code === 0;
    } catch (error) {
      this.handleError(error);
    }
  }

  // The contracts of the runner's network: its PoX 2.0 deployment, the given
  // contracts else the table entry's (PoxContract.deploymentOf), on the
  // wallet context. Nothing is built while the network is not resolved (the
  // shared word without a chain id).
  initializeContracts() {
    if (!this.entry) return;
    const wc = this.walletContext;
    const deployment = deploymentOf(this.entry, this.contracts);
    this.networkConfig = this.entry;
    this.pox = new PoxContract(this.entry, wc, deployment);
  }

  /**
   * The network of a runner whose word names two testnets (the IoTeX and
   * the LitVM testnets share one) and whose constructor was given no chain
   * id: the chain the wallet's provider names, read once, before the run.
   * Nothing for a runner whose network is resolved.
   */
  async resolveNetworkContext() {
    if (this.entry) return;
    const provider = this.walletContext && this.walletContext.provider;
    if (!provider || !provider.getNetwork) {
      throw new Error(
        'This network word names two testnets. Pass the chainId to the EthernityCloudRunner constructor, or supply a { provider } / { rpcUrl } so it can be detected.'
      );
    }
    const net = await provider.getNetwork();
    const chainId = net && Number(net.chainId);
    const word = chainId ? resolveNetworkWord(this.networkAddress, chainId) : null;
    if (!word || !word.entry) throw new Error(`Unsupported chainId ${chainId} for this network word.`);
    deploymentOf(word.entry, this.contracts);
    this.chainId = chainId;
    this.entry = word.entry;
    this.initializeContracts();
  }

  // What the runner holds of its last run: its status, progress, log, error,
  // result and task code, the name of its securelock (under which
  // _applyEnvelope keeps the enclave's wallet for the esr* calls) and, in
  // LOCAL mode, the input runLocal posts; and the storage its requests' files
  // go to. Every value a request is sealed for and followed by lives in the
  // record of that request (newRecord).
  resetState() {
    this.inputData = null;
    this.resultTaskCode = null;
    this.resultTaskCodeName = null;
    this.secureLockEnclave = null;
    this.status = ECStatus.DEFAULT;
    this.progress = ECEvent.INIT;
    this.lastError = null;
    this.log = [];
    this.result = null;
    this.logLevel = ECLog.INFO;
    this.running = false;
    this.storage = null;
  }

  // The record of one request: an attempt of run() or a session's
  // submission, empty at its start. The gate fills the PoX's contracts, the
  // images and their key sets; the request fills its binding (chain id, PoX,
  // account), its secrets, its challenge, its files, its add and its order.
  // `base` gives what the caller asked for: the resources and the settings
  // of the request (requestTerms.settingsOf), the securelock's and the
  // trustedzone's names, the node asked for, the input, whether it is a
  // session's, how long it waits for a node. checkTerms fills the terms the
  // PoX's reads give.
  newRecord({
    resources = null, settings = null, secureLock = null, trustedZone = null, node = '', inputData = null, session = false,
    orderWaitSeconds = DEFAULT_ORDER_WAIT_SECONDS
  } = {}) {
    return {
      storage: this.storage,
      poxContract: this.pox || null,
      resources,
      settings,
      terms: null,
      session,
      inputData,
      orderWaitSeconds,
      chainId: null,
      pox: null,
      account: null,
      contracts: null,
      requestedNode: node,
      node,
      secureLock: { name: secureLock, imageHash: null, compose: null },
      trustedZone: { name: trustedZone, imageHash: null, keySet: null, certificate: null },
      clientChallenge: null,
      seed: null,
      challenge: null,
      codeCid: null,
      inputCid: null,
      addHash: null,
      countBefore: null,
      doRequestId: null,
      orderId: null,
      order: null,
      orderDeadline: null,
      resultDeadline: null
    };
  }

  logAppend(message, logLevel = ECLog.INFO) {
    const logLevelKey = Object.keys(ECLog).find((key) => ECLog[key] === logLevel);
    const logEntry = `[${logLevelKey}] ${formatDate()} ${message}`;
    if (this.logLevel >= logLevel) {
      this.log.push(logEntry);
    }
  }

  setLogLevel(logLevel) {
    this.logLevel = logLevel;
  }


  // A read a request depends on: `read` tried READ_ATTEMPTS times
  // READ_RETRY_MS apart on the runner's clock, the last error thrown after
  // that; a run close() ended ends it with ECError.CLOSED.
  async readBeforeRequest(read) {
    for (let attempt = 1; ; attempt += 1) {
      if (this.closed) throw runEnded();
      try {
        return await read();
      } catch (error) {
        if (attempt >= READ_ATTEMPTS || error.code === ECError.CLOSED) throw error;
      }
      await this.clock.sleep(READ_RETRY_MS / 1000);
    }
  }

  // The check of the PoX before anything of a request is sent, made at one
  // block, the head read first: VERSION() is RELEASE_VERSION, erc20Address()
  // is the deployment's token and suitesAdmitted() holds SUITE2_BIT; then the
  // contracts the PoX names (RELEASE_POINTERS), kept in `record` and
  // answered. The reads are tried as the reads before a request are; a read
  // no try answers throws naming the PoX and the provider's message, and
  // each refusal names what was read; each message says nothing was sent.
  async verifyProtocol(record = this.newRecord()) {
    this.dispatchECEvent('Checking the protocol contract...');
    const { pox: poxAddress, token: tokenAddress } = this.pox.requireDeployment();
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    let version;
    let token;
    let suites;
    let named;
    try {
      [version, token, suites, named] = await this.readBeforeRequest(async () => {
        const block = (await reads.head()).number;
        const words = [
          await reads.call(block, pox, 'VERSION'),
          await reads.call(block, pox, 'erc20Address'),
          await reads.call(block, pox, 'suitesAdmitted')
        ];
        const addresses = {};
        for (const [key, name] of RELEASE_POINTERS) addresses[key] = ethers.getAddress(await reads.call(block, pox, name));
        return [...words, addresses];
      });
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      throw new Error(`The PoX ${poxAddress} did not answer the reads of its version, its token and its suites (${providerMessage(error)}). Nothing was sent.`, { cause: error });
    }
    if (version !== RELEASE_VERSION) {
      throw new Error(`The PoX ${poxAddress} answers VERSION() '${version}', not '${RELEASE_VERSION}': it is no PoX of this release. Nothing was sent.`);
    }
    if (String(token).toLowerCase() !== tokenAddress.toLowerCase()) {
      throw new Error(`The PoX ${poxAddress} names the token ${token} (erc20Address()), not ${tokenAddress}, the token of ${this.entry.name}. Nothing was sent.`);
    }
    if ((Number(suites) & SUITE2_BIT) === 0) {
      throw new Error(`The PoX ${poxAddress} admits the suites 0x${Number(suites).toString(16).padStart(2, '0')} (suitesAdmitted()), and not suite 2, which this release seals. Nothing was sent.`);
    }
    record.contracts = named;
    return named;
  }

  // The newest certified images of the request's securelock and trustedzone
  // at VERSION, read at one block through the image registry the PoX names,
  // then the gate of their suite-2 key sets (keySet.readKeySets) at the same
  // block, on that registry and on the key store the PoX's approvals
  // contract leads to; recorded in `record`. A read that fails fills nothing
  // and ends the attempt; a key set the gate refuses throws
  // keySet.KeySetRefusedError before anything is sealed or sent.
  async readImages(record) {
    this.dispatchECEvent(`Checking the images ${record.secureLock.name} and ${record.trustedZone.name} in the registry...`);
    const address = record.contracts.imageRegistry;
    const registry = this.pox.at(address, REGISTRY_ABI);
    const reads = this.chainReads();
    let block;
    let image;
    let zone;
    try {
      [block, image, zone] = await this.readBeforeRequest(async () => {
        const at = (await reads.head()).number;
        return [
          at,
          await reads.call(at, registry, 'getLatestImageVersionPublicKey', record.secureLock.name, VERSION),
          await reads.call(at, registry, 'getLatestTrustedZoneImageCertPublicKey', record.trustedZone.name, VERSION)
        ];
      });
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      throw new Error(`The image registry ${address} did not give the newest certified images of ${record.secureLock.name} and ${record.trustedZone.name} at ${VERSION} (${providerMessage(error)}). Nothing was sent.`, { cause: error });
    }
    this.dispatchECEvent(`ENCLAVE_IMAGE_IPFS_HASH:${image[0]}`, ECLog.DEBUG);
    this.dispatchECEvent(`TRUSTEDZONE_IMAGE_IPFS_HASH:${zone[0]}`, ECLog.DEBUG);
    this.dispatchECEvent(`ENCLAVE_DOCKER_COMPOSE_IPFS_HASH:${image[2]}`, ECLog.DEBUG);
    this.dispatchECEvent('Checking the suite-2 key sets of the images...');
    const provider = this.pox.getProvider();
    const keySet = await readKeySets({
      registry,
      keyStore: () => resolveKeyStore(record.contracts.approvals, provider, block),
      securelockHash: image[0],
      trustedzoneHash: zone[0],
      unsafe: this.isUnsafe(),
      blockTag: block
    });
    record.secureLock.imageHash = image[0];
    record.secureLock.compose = image[2];
    record.trustedZone.imageHash = zone[0];
    record.trustedZone.certificate = zone[1];
    record.trustedZone.keySet = keySet;
    this.dispatchECEvent(`Suite-2 key sets accepted; sealing to the trustedzone's key version ${keySet.keyVersion}`);
  }

  // The reads of a request's terms on the runner's PoX and the contracts it
  // names (record.contracts, verifyProtocol).
  termsReads(record) {
    return new TermsReads(this.chainReads(), this.pox.getContract(), this.pox.getToken(), (address, abi) => this.pox.at(address, abi), record.contracts);
  }

  // The reads of the request's terms at one block, the head read first,
  // before anything of the request is sealed or sent (tried as the reads
  // before a request are): claimsOn() of the PoxMatching the PoX names, the
  // pricing's params(), the securelock image's records and EPC units, the
  // matching's mark of the image, a pinned node's standing, the price of
  // quote() and the parameter sets. What is read is told: the image's
  // records, the bid where none was given, the run that declares no commits,
  // and each request of this wallet of the last two hours that is still
  // open (requestTerms.T3). Refused before anything is sent
  // (requestTerms.TermsRefused, or an Error where the network serves
  // requests by claims): settings the add would revert on, an EPC above its
  // bound, a marked image without options.allowMarkedImage, a pinned node
  // that gets no order. The terms are kept in record.terms.
  async checkTerms(record) {
    const terms = record.settings;
    const reads = this.termsReads(record);
    const registry = this.pox.at(record.contracts.imageRegistry, REGISTRY_ABI);
    const node = record.requestedNode;
    const image = record.secureLock.imageHash;
    const [head, claims, params, [records, imageUnits], marked, nodeRefusal, price, sets] = await this.readBeforeRequest(async () => {
      const at = await reads.reads.head();
      const block = at.number;
      return [at, await reads.claimsOn(block), await reads.params(block), await reads.image(block, registry, image),
        await reads.marked(block, image), node ? await reads.nodeRefusal(block, node, at.timestamp) : null,
        await reads.price(block), await reads.parameterSets(block)];
    });
    if (claims) throw new Error(CLAIMS_ON);
    this.dispatchECEvent(recordsText(image, records));
    const memory = Math.max(terms.memory, Number(records[3]));
    const epc = epcUnits(imageUnits, terms.epcMiB);
    if (marked && !terms.allowMarkedImage) {
      throw new TermsRefused(`the network's matching marks the image ${image} (imageHealth); options.allowMarkedImage true takes it`);
    }
    if (nodeRefusal !== null) throw new TermsRefused(nodeRefusal);
    let { bid } = terms;
    if (bid === null) {
      bid = bidOfQuote(price, terms.headroom);
      this.dispatchECEvent(`No bid was given: the bid is the quote's price of ${price} wei a CU-hour and ${terms.headroom} % of it, ${bid} wei.`, ECLog.WARNING);
    }
    addTerms(terms, epc, memory, bid, ['', '', '', ''], false, Number(params[PARAM_GFLOPS_MAX]), Number(params[PARAM_MAX_ORDER_HOURS]));
    for (const key of terms.passedOver) {
      if (key === 'validators' && terms.instances !== 1) continue;
      this.dispatchECEvent(`The setting ${key} is passed over: a request of this release takes neither a task price nor validators of its own.`, ECLog.WARNING);
    }
    if (terms.commits === 0) this.dispatchECEvent(NO_COMMITS, ECLog.WARNING);
    record.terms = {
      settings: terms, memory, epc, bid, reads,
      gflopsMax: Number(params[PARAM_GFLOPS_MAX]), maxOrderHours: Number(params[PARAM_MAX_ORDER_HOURS]),
      gflopsDefault: Number(params[PARAM_GFLOPS_MAX_DEFAULT]), fileMaxBytes: fileMaxBytes(sets, head.timestamp)
    };
    await this.tellOpenRequests(reads, head);
  }

  // requestTerms.T3 for each request of this wallet added in the last
  // OPEN_REQUESTS_SECONDS of chain time that is AVAILABLE or whose order is
  // OPEN and that no runner of this process holds; a read that fails tells
  // nothing.
  async tellOpenRequests(reads, head) {
    try {
      const wallet = await this.pox.getSigner().getAddress();
      const start = await blockAtTime(reads.reads, head.timestamp - OPEN_REQUESTS_SECONDS, head);
      const ids = await addedBy(this.pox.getContract(), wallet, start, head.number, LOG_RANGE_BLOCKS);
      const held = new Set([...HELD_REQUESTS].filter((key) => key.startsWith(`${this.requestsKey()}|`)).map((key) => Number(key.split('|').pop())));
      for (const [id, escrow] of await reads.openRequests(head.number, ids, held)) this.dispatchECEvent(T3(id, escrow), ECLog.WARNING);
    } catch (error) {
      this.dispatchECEvent(`The open requests of this wallet were not read (${providerMessage(error)})`, ECLog.DEBUG);
    }
  }

  // The chain and the PoX a request id of this runner names.
  requestsKey() {
    return `${this.entry.chainId}|${this.pox.requireDeployment().pox.toLowerCase()}`;
  }

  // What a run of `resources` on the securelock `secureLock` would take,
  // read at one block, the head read first, and nothing sent: the
  // trustedzone is options.trustedZoneEnclave, the network's where none is
  // given; { pricePerCuHourWei, the first value of the reader's quote();
  // bidWei, the bid of options.v2 or that price and the execution object's
  // headroomPercent of it, rounded down; lowestBidWei, the lowest bid at
  // which a listed node matches (null where the PoX names no PoxMatching or
  // no node is listed); escrowWei and its parts (requestTerms.escrowOf);
  // servingGas, the gas units of the chain fee (chainFeeOf's third value) }.
  // requestTerms.TermsRefused for settings the release does not take, before
  // any read; a read that fails throws its error.
  async quoteTask(resources, secureLock, options = {}) {
    const terms = settingsOf(resources, options, false);
    await this.resolveNetworkContext();
    const trustedZone = this.selectTrustedZone(options && options.trustedZoneEnclave);
    const record = this.newRecord({ secureLock, trustedZone });
    await this.verifyProtocol(record);
    const reads = this.termsReads(record);
    const registry = this.pox.at(record.contracts.imageRegistry, REGISTRY_ABI);
    const block = (await reads.reads.head()).number;
    const [image, , compose] = await reads.call(block, registry, 'getLatestImageVersionPublicKey', secureLock, VERSION);
    const params = await reads.params(block);
    const [records, imageUnits] = await reads.image(block, registry, image);
    const memory = Math.max(terms.memory, Number(records[3]));
    const epc = epcUnits(imageUnits, terms.epcMiB);
    const price = await reads.price(block);
    const bid = terms.bid !== null ? terms.bid : bidOfQuote(price, terms.headroom);
    const [networkFee, validatorFee, publisher] = await reads.fees(block, `${VERSION}:${image}:${trustedZone}:${compose}::`);
    const [chainFee, servingGas] = await reads.chainFee(block, terms);
    const [escrow, parts] = escrowOf(bid, terms.maxGflops, Number(params[PARAM_GFLOPS_MAX_DEFAULT]), terms.hours, networkFee, validatorFee, publisher, chainFee);
    const page = QUOTE_PAGE[this.entry.specName] || QUOTE_PAGE_DEFAULT;
    return {
      pricePerCuHourWei: price,
      bidWei: bid,
      lowestBidWei: await reads.lowestBid(block, terms, memory, epc, trustedZone, page),
      escrowWei: escrow,
      parts,
      servingGas
    };
  }

  // The wallet's connection: a browser wallet (window.ethereum) is asked for
  // its accounts, and a signer that gives no account refuses the run.
  async connect() {
    if (this.walletContext && this.walletContext.usesWindowEthereum) {
      await this.pox.getProvider().send('eth_requestAccounts', []);
    }
    const signer = this.pox.getSigner();
    if (!signer || !(await signer.getAddress())) throw new Error('Unable to connect to Web3');
  }

  // The run of a task: an attempt after another while the one before failed
  // on the node operator's side (order timeout, unusable operator output, an
  // OPERATOR_FAULT_CODES task code), up to the run's maxRetries; failures
  // caused by the submitted code are final. Each attempt is a new request
  // with a record of its own (newRecord of `base`), empty at its start: the
  // gate is read again for it, and nothing of an attempt before is there to
  // be used.
  async processTask(code, base) {
    const maxRetries = Number.isInteger(this.maxTaskRetries) ? this.maxTaskRetries : 2;
    const retryDelayMs = Number.isInteger(this.taskRetryDelayMs) ? this.taskRetryDelayMs : 30000;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.processTaskAttempt(this.newRecord(base), code);
      } catch (e) {
        if (!e.operatorFault || attempt >= maxRetries) throw e;
        this.dispatchECEvent(
          `Operator-side failure: ${e.message}. Resubmitting as a new request (retry ${attempt + 1}/${maxRetries})...`,
          ECLog.WARNING
        );
        await delay(retryDelayMs);
      }
    }
  }

  // One attempt of a task, its request recorded in `record`: the reads
  // before the request, the request, the wait for a node and the approval,
  // then the result.
  async processTaskAttempt(record, code) {
    await this.beforeRequest(record);
    await this.createRequest(record, code);
    await this.untilApproved(record);
    await this.waitforTaskToBeProcessed(record);
    await this.getOrderResult(record);
    return this.result != null;
  }

  // What a request's add waits on, nothing sent: the check of the PoX
  // (verifyProtocol), the images and their key sets through the PoX's
  // registry (readImages) and the reads of the terms (checkTerms).
  async beforeRequest(record) {
    await this.verifyProtocol(record);
    await this.readImages(record);
    await this.checkTerms(record);
  }

  // The request on the terms checkTerms read: its challenge, code and input
  // sealed to the trustedzone's key set (getV3ImageMetadata,
  // getV3CodeMetadata, getV3InputMedata), each added to the caller's IPFS
  // API and held to the CID the runner gives its bytes before anything names
  // it, and its DO request added (addRequest); metadata4 names the pinned
  // node, empty for none.
  async createRequest(record, code) {
    record.clientChallenge = generateClientChallenge();
    const imageMetadata = await this.getV3ImageMetadata(record);
    const codeMetadata = await this.getV3CodeMetadata(record, code);
    const inputMetadata = await this.getV3InputMedata(record);
    await this.addRequest(record, [imageMetadata, codeMetadata, inputMetadata, record.requestedNode || '']);
  }

  // The wait for a node (waitForOrder) and the approval of its order
  // (approveTask). An error of theirs that names no request (a RequestError
  // does) is thrown as a RequestError of the request, its text ending with
  // what the request stands at and how its escrow comes back (RECOVER); the
  // end close() makes keeps its code, ECError.CLOSED.
  async untilApproved(record) {
    try {
      await this.waitForOrder(record);
      await this.approveTask(record);
    } catch (error) {
      if (error instanceof RequestError) throw error;
      if (error.code === ECError.CLOSED) {
        throw Object.assign(new RequestError(`${error.message} Its DO request ${record.doRequestId} was sent in transaction ${record.addHash} and holds its escrow: ${RECOVER}`, record.doRequestId, record.orderId, { cause: error }), { code: ECError.CLOSED, transactionHash: error.transactionHash });
      }
      throw new RequestError(`${error.message} Request ${record.doRequestId} holds its escrow: ${RECOVER}`, record.doRequestId, record.orderId, { cause: error });
    }
  }

  handleError(error) {
    this.status = ECStatus.ERROR;
    this.dispatchECEvent(error.message);
    throw error;
  }

  getLog = () => {
    return this.log;
  }

  getStatus = () => {
    return this.status;
  }

  // Why the last run ended in ERROR when the enclave reported a non-zero task
  // code; null otherwise.
  getLastError = () => {
    return this.lastError;
  }

  // The enclave's task code of the last result ({ code, name }), or null.
  getResultTaskCode = () => {
    return this.resultTaskCode == null ? null : { code: this.resultTaskCode, name: this.resultTaskCodeName };
  }


  dispatchECEvent = (message, log_level) => {
    this.logAppend(message, log_level);

    const status=this.status;
    const progress=this.progress;
    // Create a new custom event with a custom event name, and pass any data as the event detail
    const customEvent = new CustomEvent(status, { detail: { message, status, progress } });

    // Dispatch the custom event on the current instance of the class (or any DOM element)
    this.dispatchEvent(customEvent);
  };

  // Whether the runner's network is an -unsafe network (setNetwork()).
  isUnsafe = () => !!this.entry && this.entry.type.endsWith(UNSAFE_NETWORK_SUFFIX);

  // The trustedzone a run uses: the run's own trustedZoneEnclave, else the
  // network's (the entry's pynithy trustedzone). An -unsafe trustedzone runs
  // without a CAS, and runs only on an -unsafe network, which runs no other.
  selectTrustedZone(trustedZoneEnclave) {
    const name = this.resolveTrustedZoneImage(trustedZoneEnclave);
    const unsafeZone = name.endsWith(UNSAFE_TRUSTEDZONE_SUFFIX);
    if (unsafeZone && !this.isUnsafe()) {
      const key = this.entry.networkKey;
      const twin = ECNetworkTable[key] && ECNetworkTable[key][`${this.entry.type}${UNSAFE_NETWORK_SUFFIX}`];
      throw new Error(twin
        ? `${name} runs without a CAS: run it on the -unsafe network, setNetwork('${key}', '${this.entry.type}${UNSAFE_NETWORK_SUFFIX}')`
        : `${name} runs without a CAS, and this network has no -unsafe network`);
    }
    if (!unsafeZone && this.isUnsafe()) {
      throw new Error(
        `${this.entry.name} runs only -unsafe trustedzones, and ${name} is provisioned by a CAS: ` +
        `run it on setNetwork('${this.entry.networkKey}', '${this.entry.type.slice(0, -UNSAFE_NETWORK_SUFFIX.length)}')`);
    }
    return name;
  }

  // The trustedzone `trustedZoneEnclave` names, else the network's.
  resolveTrustedZoneImage(trustedZoneEnclave = null) {
    return trustedZoneEnclave || this.entry.trustedZone;
  }

  // What refuses a request before anything is read or sent, once its
  // settings are taken (requestTerms.settingsOf): a code that is no string
  // (TypeError), an input that is no string, a code or an input whose first
  // bytes are a reserved prefix (suitePrefix.reservedPrefix), which both
  // trustedzones end an order of under 6 or 7, paid; and a runner whose
  // storage is no IPFS API of the caller's own (NO_STORAGE).
  refuseRequest(code, inputData) {
    if (typeof code !== 'string') throw new TypeError(`code must be a string, not ${typeName(code)}`);
    if (inputData !== null && typeof inputData !== 'string') throw new TypeError('options.inputData must be a string');
    for (const [name, data] of [['code', code], ['input', inputData || '']]) {
      const prefix = reservedPrefix(data);
      if (prefix !== null) {
        throw new TermsRefused(`the ${name} begins with the reserved prefix '${prefix}', the prefix of a statement an enclave signs: an order of it ends under code 6 or 7, and is paid`);
      }
    }
    if (!this.storage || !this.storage.api) throw new Error(NO_STORAGE);
  }

  // `read()`, made again every CHAIN_POLL_SECONDS while it fails: a read of
  // a wait decides nothing when it fails. The end close() makes ends it.
  async polled(read) {
    for (;;) {
      if (this.closed) throw runEnded();
      try {
        return await read();
      } catch (error) {
        if (error.code === ECError.CLOSED) throw error;
        this.dispatchECEvent(`A read of the wait failed (${providerMessage(error)}); it is made again`, ECLog.DEBUG);
      }
      await this.clock.sleep(CHAIN_POLL_SECONDS);
    }
  }

  // [the ledger balance, the token balance, the allowance] of the request's
  // wallet at one block, tried as the reads before a request are.
  async funds(record) {
    const { reads } = record.terms;
    return this.readBeforeRequest(async () => {
      const block = (await reads.reads.head()).number;
      return [await reads.ledgerBalance(block, record.account), await reads.tokenBalance(block, record.account), await reads.allowance(block, record.account)];
    });
  }

  // [taken, pulled] of the escrow `escrow` before the add: what the balance
  // inside the PoX pays and what the token's balance pays. A wallet whose
  // token balance does not cover the rest draws the token's faucet (on an
  // entry that holds faucetBelow only while it holds less), else the run is
  // refused with both figures. The PoX is approved for the whole escrow
  // where the allowance is below the rest (runner-terms.json rules.sends).
  async cover(record, escrow) {
    let [ledger, balance, allowance] = await this.funds(record);
    let [taken, pulled] = ledgerCharge(ledger, escrow);
    const token = this.entry.tokenName;
    const tokenContract = this.pox.getToken();
    if (balance < pulled) {
      const below = this.entry.faucetBelow;
      if (below === null || below === undefined || balance < BigInt(below) * 10n ** 18n) {
        this.dispatchECEvent(`The wallet holds ${balance} wei of ${token}; it draws the token's faucet.`);
        await this.sender().send({ what: 'The faucet', build: () => callOf(tokenContract, 'faucet'), effect: async () => true });
        [ledger, balance, allowance] = await this.funds(record);
        [taken, pulled] = ledgerCharge(ledger, escrow);
      }
      if (balance < pulled) {
        throw new TermsRefused(`the escrow is ${escrow} wei, and the wallet ${record.account} holds ${ledger} wei inside the PoX and ${balance} wei of ${token}: a transfer of ${pulled - balance} wei of ${token} or more covers it`);
      }
    }
    if (allowance < pulled) {
      const { pox } = this.pox.requireDeployment();
      const { reads } = record.terms;
      this.dispatchECEvent(`Approving the PoX ${pox} for the escrow of ${escrow} wei of ${token}`);
      await this.sender().send({
        what: "The token's approval",
        build: () => callOf(tokenContract, 'approve', pox, escrow),
        effect: async (block) => (await reads.allowance(block, record.account)) >= escrow
      });
    }
    return [taken, pulled];
  }

  // The add of the request whose strings are `metadata`: its terms held to
  // the PoX's bounds (requestTerms.addTerms), its escrow at one block,
  // covered (cover) and held to options.v2.escrowWei, and addDORequestV2
  // through a send whose effect is the request of this wallet that names the
  // challenge (chainReads.requestOf), judged at the network's reading depth.
  // An add refused at its estimate or mined reverted took nothing: the
  // escrow and the funds are read again, and where one moved the add is
  // tried again, ADD_ATTEMPTS times at most. The record keeps the add's
  // hash, the count read before it and the request's id; told: the request,
  // its escrow and what came from the balance inside the PoX.
  async addRequest(record, metadata) {
    const t = record.terms;
    const terms = addTerms(t.settings, t.epc, t.memory, t.bid, metadata, false, t.gflopsMax, t.maxOrderHours);
    const args = addArguments(terms, metadata);
    const pox = this.pox.getContract();
    const escrowNow = async () => {
      const [networkFee, validatorFee, publisher, chainFee, count] = await this.readBeforeRequest(async () => {
        const block = (await t.reads.reads.head()).number;
        const fees = await t.reads.fees(block, metadata[0]);
        const [fee] = await t.reads.chainFee(block, t.settings);
        return [...fees, fee, Number(await t.reads.call(block, pox, '_getDORequestsCount'))];
      });
      return [...escrowOf(t.bid, t.settings.maxGflops, t.gflopsDefault, t.settings.hours, networkFee, validatorFee, publisher, chainFee), count];
    };
    const same = (a, b) => a.every((value, i) => value === b[i]);
    let last = null;
    for (let attempt = 0; attempt < ADD_ATTEMPTS; attempt += 1) {
      const [escrow, parts, before] = await escrowNow();
      if (t.settings.escrowWei !== null && escrow > t.settings.escrowWei) {
        throw new TermsRefused(`the escrow is ${escrow} wei, above options.v2.escrowWei, ${t.settings.escrowWei} wei`);
      }
      this.dispatchECEvent(`The escrow: ${escrow} wei, of which the work ${parts.work}, the network's fee ${parts.network}, the validators' ${parts.validators}, the trustedzone's ${parts.trustedzone}, the securelock's ${parts.securelock} and the chain fee ${parts.chain}.`);
      const [taken] = await this.cover(record, escrow);
      const funds = await this.funds(record);
      const effectReads = this.chainReads();
      this.progress = ECEvent.SENDING;
      let landed;
      try {
        landed = await this.sender().send({
          what: 'The request',
          build: () => callOf(pox, 'addDORequestV2', ...args),
          effect: (block) => requestOf(effectReads, pox, record.account, record.challenge.cid, before, block),
          depth: this.entry.readingDepth
        });
      } catch (refused) {
        if (!(refused instanceof SendRefused || refused instanceof SendReverted)) throw refused;
        last = refused;
        if ((await escrowNow())[0] === escrow && same(await this.funds(record), funds)) throw refused;
        continue;
      }
      record.addHash = landed.transactionHash;
      record.countBefore = before;
      record.doRequestId = this.addedId(pox, landed);
      if (record.doRequestId === null) record.doRequestId = await this.requestFound(record, effectReads, landed);
      this.holdRequest(record.doRequestId);
      this.progress = ECEvent.CREATED;
      this.dispatchECEvent(`Request ${record.doRequestId} is on chain; escrow ${escrow} wei, ${taken} of it from the balance inside the PoX.`);
      return;
    }
    throw last;
  }

  // The id `_addDORequestEV` of the PoX names in the receipt of `landed`, null
  // where it carries none.
  // eslint-disable-next-line class-methods-use-this
  addedId(pox, landed) {
    if (!landed.receipt) return null;
    const address = String(pox.target).toLowerCase();
    for (const log of landed.receipt.logs || []) {
      if (String(log.address).toLowerCase() !== address) continue;
      let parsed = null;
      try {
        parsed = pox.interface.parseLog(log);
      } catch (error) {
        parsed = null;
      }
      if (parsed && parsed.name === '_addDORequestEV') return Number(parsed.args[1]);
    }
    return null;
  }

  // The id of the request an add landed without its _addDORequestEV: the
  // effect that decided it, or, for a receipt that carries no such log, the
  // request of this wallet that names the challenge among those from the
  // count read before the add, at the receipt's block (chainReads.requestOf).
  async requestFound(record, reads, landed) {
    let found = landed.effect;
    if (found === null || found === undefined) {
      const block = Number(BigInt(landed.receipt.blockNumber));
      found = await this.polled(() => requestOf(reads, this.pox.getContract(), record.account, record.challenge.cid, record.countBefore, block));
      if (found === false) {
        throw new Error(`The request's transaction ${landed.transactionHash} was mined in block ${block}, and no request of this wallet names its challenge there.`);
      }
    }
    return Number(found);
  }

  // Holds request `id` of this runner's chain and PoX for the run in
  // progress: tellOpenRequests tells it as no other run's; releaseRequests
  // lets it go at the run's end.
  holdRequest(id) {
    const key = `${this.requestsKey()}|${id}`;
    HELD_REQUESTS.add(key);
    this.heldRequests = this.heldRequests || new Set();
    this.heldRequests.add(key);
  }

  releaseRequests() {
    for (const key of this.heldRequests || []) HELD_REQUESTS.delete(key);
    this.heldRequests = new Set();
  }

  // The RequestError of the request of `record` whose text is `text` and
  // ends with the request, its order where one is known, and `call`.
  // eslint-disable-next-line class-methods-use-this
  requestFailed(record, text, call) {
    const order = record.orderId === null ? '' : `, order ${record.orderId}`;
    return new RequestError(`${text} Request ${record.doRequestId}${order}: ${call}.`, record.doRequestId, record.orderId);
  }

  // The wait for a node's order on the request: orderOfDORequest at one
  // block every CHAIN_POLL_SECONDS, `booked` deciding (a request a rejection
  // freed keeps the rejected order's id); told every minute. After
  // record.orderWaitSeconds of chain time from `since` (the request's
  // createdAt where null is given) the request is cancelled at a block at
  // least CANCEL_AFTER_SECONDS of chain time after the first one read past
  // that time, once it is held to this run's challenge (heldToRequest: where
  // its id names another request, the wait starts again for the request
  // found again); a cancel a node's placement overtook takes the order. The
  // record holds the order once one is placed; NoNodeError once the request
  // is cancelled.
  async waitForOrder(record, since = null) {
    this.progress = ECEvent.CREATED;
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    const id = record.doRequestId;
    let from = since;
    if (from === null) from = Number((await this.polled(async () => reads.call((await reads.head()).number, pox, 'getDORequestStamp', id)))[6]);
    const started = this.clock.now();
    let told = started;
    let past = null;
    for (;;) {
      const head = await this.polled(() => reads.head());
      const [booked, orderId] = await this.polled(() => reads.call(head.number, pox, 'orderOfDORequest', id));
      if (booked) return this.takeOrder(record, Number(orderId), head.number);
      if (head.timestamp >= from + record.orderWaitSeconds) {
        past = past || head;
        if (head.timestamp >= past.timestamp + CANCEL_AFTER_SECONDS) {
          if (!(await this.heldToRequest(record, reads, head.number))) return this.waitForOrder(record);
          if (await this.cancelAvailable(id)) throw new NoNodeError(`Request ${id} was cancelled; its escrow is in your balance inside the PoX.`, id, null);
          continue;
        }
      }
      if (this.clock.now() - told >= ORDER_WAIT_TOLD_SECONDS) {
        told = this.clock.now();
        this.dispatchECEvent(`Request ${id}: no node has placed an order on it for ${Math.floor((told - started) / 60)} min.`);
      }
      await this.clock.sleep(CHAIN_POLL_SECONDS);
    }
  }

  // The order a node placed on the request, read at `block`.
  async takeOrder(record, orderId, block) {
    const reads = this.chainReads();
    record.orderId = orderId;
    record.order = await this.polled(() => reads.call(block, this.pox.getContract(), '_getOrder', orderId));
    record.node = record.order[1];
    this.progress = ECEvent.ORDER_PLACED;
    this.dispatchECEvent(`Order ${orderId} of node ${record.order[1]} is placed on request ${record.doRequestId}.`);
  }

  // Whether the DORequestData of the record's request, read at `block`,
  // names this run's challenge. Where it names another (a reorganization of
  // the chain gave the id to another add), the request is looked for again
  // among those from the count read before the add (chainReads.requestOf):
  // found, the record names it, the order in hand is dropped and false is
  // answered; not found, a RequestError.
  async heldToRequest(record, reads, block) {
    const pox = this.pox.getContract();
    const [metadata1] = await this.polled(() => requestStrings(reads, pox, record.doRequestId, block));
    if (challengeOf(metadata1) === record.challenge.cid) return true;
    let found = false;
    if (record.countBefore !== null) {
      found = await this.polled(() => requestOf(reads, pox, record.account, record.challenge.cid, record.countBefore, block));
    }
    if (found === false) {
      throw this.requestFailed(record, "The request's id names another request after a reorganization of the chain, and no request of this wallet names this run's challenge.", "listRequests names this wallet's requests");
    }
    this.dispatchECEvent(`Request ${record.doRequestId} names another request after a reorganization of the chain; this run's request is ${found}.`, ECLog.WARNING);
    record.doRequestId = Number(found);
    record.orderId = null;
    record.order = null;
    this.holdRequest(record.doRequestId);
    return false;
  }

  // Cancels the AVAILABLE request `id` (_cancelDORequest, its effect the
  // request's status CANCELED): true once cancelled, false where a node's
  // placement booked it first.
  async cancelAvailable(id) {
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    try {
      await this.sender().send({
        what: `The cancel of request ${id}`,
        build: () => callOf(pox, '_cancelDORequest', id),
        effect: async (block) => Number((await reads.call(block, pox, 'getDORequestStamp', id))[9]) === REQUEST_CANCELED
      });
    } catch (refused) {
      if (!(refused instanceof SendRefused || refused instanceof SendReverted)) throw refused;
      const head = await this.polled(() => reads.head());
      const [booked] = await this.polled(() => reads.call(head.number, pox, 'orderOfDORequest', id));
      if (booked) return false;
      throw new RequestError(`The cancel of request ${id} was refused (${refused.reason}).`, id, null, { cause: refused });
    }
    this.dispatchECEvent(`Request ${id} was cancelled; its escrow is in your balance inside the PoX.`);
    return true;
  }

  // Rejects the OPEN order `orderId` (rejectOrder, its effect
  // settlementOutcome OUTCOME_REJECTED): its request is AVAILABLE again with
  // its whole escrow. A rejection refused because the order is no longer
  // OPEN decides nothing: its status is read again by the caller.
  async reject(orderId) {
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    try {
      await this.sender().send({
        what: `The rejection of order ${orderId}`,
        build: () => callOf(pox, 'rejectOrder', orderId),
        effect: async (block) => Number(await reads.call(block, pox, 'settlementOutcome', orderId)) === OUTCOME_REJECTED
      });
    } catch (refused) {
      if (!(refused instanceof SendRefused || refused instanceof SendReverted)) throw refused;
      this.dispatchECEvent(`The rejection of order ${orderId} was refused (${refused.reason}).`);
    }
  }

  // The approval of the order a node placed. A pinned request's order is
  // born approved: its status is waited for. Any other order, OPEN at one
  // block, is approved (_approveOrder, its effect orderApprovedAt not 0)
  // while its end, orderPlacedAt plus the request's duration, lies at least
  // its start time-out (orderDeclared's third value) and
  // APPROVAL_MARGIN_SECONDS ahead of the block's time; otherwise it is
  // rejected, and the wait for a node goes on (waitForOrder) from that time,
  // as after a rejection by its node. Before either the request is held to
  // this run's challenge (heldToRequest): where its id names another
  // request, the wait goes on for the request found again. An approval the
  // fee ceiling refuses (FeeCeilingError) is told and tried again
  // CHAIN_POLL_SECONDS later, so a ceiling raised meanwhile holds from the
  // next try. Returns once the order is PROCESSING.
  async approveTask(record) {
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    for (;;) {
      const head = await this.polled(() => reads.head());
      const { orderId } = record;
      const status = Number(await this.polled(() => reads.call(head.number, pox, 'getOrderStatus', orderId)));
      if (status === ORDER_PROCESSING) {
        this.dispatchECEvent(`Order ${orderId} is approved.`);
        return;
      }
      if (status !== ORDER_OPEN) {
        this.dispatchECEvent(`Order ${orderId} ended unapproved; the request waits for another node.`);
        await this.waitForOrder(record, head.timestamp);
        continue;
      }
      if (record.requestedNode) {
        await this.clock.sleep(CHAIN_POLL_SECONDS);
        continue;
      }
      if (!(await this.heldToRequest(record, reads, head.number))) {
        await this.waitForOrder(record);
        continue;
      }
      const [placed, declared, stamp] = await this.polled(async () => [
        Number(await reads.call(head.number, pox, 'orderPlacedAt', orderId)),
        await reads.call(head.number, pox, 'orderDeclared', orderId),
        await reads.call(head.number, pox, 'getDORequestStamp', record.doRequestId)
      ]);
      const startTimeout = Number(declared[2]);
      const end = placed + Number(stamp[4]);
      if (end >= head.timestamp + startTimeout + APPROVAL_MARGIN_SECONDS) {
        try {
          await this.sender().send({
            what: `The approval of order ${orderId}`,
            build: () => callOf(pox, '_approveOrder', orderId),
            effect: async (block) => Number(await reads.call(block, pox, 'orderApprovedAt', orderId)) !== 0
          });
        } catch (refused) {
          if (refused instanceof SendRefused || refused instanceof SendReverted) {
            this.dispatchECEvent(`The approval of order ${orderId} was refused (${refused.reason}); its status decides.`);
          } else if (refused instanceof FeeCeilingError) {
            this.dispatchECEvent(`The approval of order ${orderId} was not sent: ${refused.message} It is tried again in ${CHAIN_POLL_SECONDS} s while the order's end lies far enough ahead.`, ECLog.WARNING);
            await this.clock.sleep(CHAIN_POLL_SECONDS);
          } else {
            throw refused;
          }
        }
        continue;
      }
      this.dispatchECEvent(`Order ${orderId} ends at ${end}, too near to run its start time-out of ${startTimeout} s: it is rejected, and the request waits for another node.`, ECLog.WARNING);
      await this.reject(orderId);
      await this.waitForOrder(record, head.timestamp);
    }
  }

  // Cancels request `id` of this wallet, whose escrow returns to its balance
  // inside the PoX: an AVAILABLE request is cancelled; one BOOKED by an OPEN
  // order has the order rejected and is then cancelled, again where a node
  // placed in between, CANCEL_ATTEMPTS times at most. True once cancelled,
  // or where it is cancelled already. RequestError for a request whose
  // order is running (the PoX's terminateOrder ends it, not this call) or
  // has ended, and after CANCEL_ATTEMPTS placements. Nothing is sent where
  // the request's state refuses.
  async cancelRequest(id) {
    await this.resolveNetworkContext();
    this.pox.requireDeployment();
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    for (let attempt = 0; attempt < CANCEL_ATTEMPTS; attempt += 1) {
      const head = await this.polled(() => reads.head());
      const status = Number((await this.polled(() => reads.call(head.number, pox, 'getDORequestStamp', id)))[9]);
      if (status === REQUEST_CANCELED) return true;
      if (status === REQUEST_AVAILABLE) {
        if (await this.cancelAvailable(id)) return true;
        continue;
      }
      const [, ordered] = await this.polled(() => reads.call(head.number, pox, 'orderOfDORequest', id));
      const orderId = Number(ordered);
      const orderStatus = Number(await this.polled(() => reads.call(head.number, pox, 'getOrderStatus', orderId)));
      if (orderStatus === ORDER_OPEN) {
        await this.reject(orderId);
        continue;
      }
      if (orderStatus === ORDER_PROCESSING) {
        throw new RequestError(`Request ${id}'s order ${orderId} is running: the PoX's terminateOrder(${orderId}) ends it, cancelRequest does not.`, Number(id), orderId);
      }
      throw new RequestError(`Request ${id}'s order ${orderId} has ended (status ${orderStatus}): the request is not cancelled.`, Number(id), orderId);
    }
    throw new RequestError(`Request ${id} was booked by a node each of ${CANCEL_ATTEMPTS} times it was to be cancelled: cancelRequest again.`, Number(id), null);
  }

  // This wallet's requests added in the last `hours` of chain time, by
  // default the longest order (params().maxOrderHours) and
  // LIST_REQUESTS_EXTRA_HOURS, read at one block B, the head read first,
  // and nothing sent. The ids: the wallet's _addDORequestEV logs from the
  // first block at or past the start time (requestTerms.blockAtTime) to the
  // network's reading depth below B, in queries of at most LOG_RANGE_BLOCKS
  // blocks (requestTerms.addedBy), and, of the requests added above that
  // depth (from the count at that block to the count at B), those whose
  // owner at B is the wallet and whose createdAt is at or past the start
  // time. A replica that answers a log query empty leaves out the requests
  // below that depth. An entry for each, in the order of the ids, read at B:
  // doRequestId; status (getDORequestStamp's: requestTerms.REQUEST_AVAILABLE,
  // REQUEST_BOOKED, REQUEST_CANCELED); escrowWei (escrowOf); orderId, the
  // order orderOfDORequest names where that order is the request's (a
  // request a rejection freed keeps the rejected order's id), else null;
  // orderStatus (getOrderStatus) and outcome (settlementOutcome) of that
  // order, null without one; session, whether metadata3 of the request's
  // DORequestData, read in its createdBlock, names a session; keysHeld,
  // whether the key store gives the keys of the challenge field 4 of its
  // metadata1 names (the wallet's signature is asked for a sealed entry).
  // TypeError for `hours` that is no whole number of 1 or more, before any
  // read; a read that fails throws its error.
  async listRequests({ hours } = {}) {
    if (hours !== undefined && hours !== null && (!Number.isInteger(hours) || hours < 1)) {
      throw new TypeError(`hours is a whole number of 1 or more, not ${typeof hours === 'string' ? JSON.stringify(hours) : String(hours)}`);
    }
    await this.resolveNetworkContext();
    this.pox.requireDeployment();
    const pox = this.pox.getContract();
    const wallet = await this.pox.getSigner().getAddress();
    const reads = this.chainReads();
    const head = await reads.head();
    const block = head.number;
    let span = hours;
    if (span === undefined || span === null) {
      const pricing = this.pox.at(await reads.call(block, pox, 'pricingAddress'), PRICING_ABI);
      span = Number((await reads.call(block, pricing, 'params'))[PARAM_MAX_ORDER_HOURS]) + LIST_REQUESTS_EXTRA_HOURS;
    }
    const since = head.timestamp - span * 3600;
    const depth = this.entry.readingDepth;
    const settled = Math.min(block, depth === 'finalized' ? await reads.judged(depth) : Math.max(0, block - Number(depth)));
    const start = await blockAtTime(reads, since, head);
    const ids = start <= settled ? await addedBy(pox, wallet, start, settled, LOG_RANGE_BLOCKS) : [];
    const first = Number(await reads.call(settled, pox, '_getDORequestsCount'));
    const count = Number(await reads.call(block, pox, '_getDORequestsCount'));
    for (let id = first; id < count; id += 1) {
      if (String((await reads.call(block, pox, '_getDORequest', id))[0]).toLowerCase() !== wallet.toLowerCase()) continue;
      if (Number((await reads.call(block, pox, 'getDORequestStamp', id))[6]) >= since) ids.push(id);
    }
    const entries = [];
    for (const id of [...new Set(ids)].sort((a, b) => a - b)) entries.push(await this.requestEntry(reads, id, block));
    return entries;
  }

  // listRequests' entry of request `id`, read at `block`.
  async requestEntry(reads, id, block) {
    const pox = this.pox.getContract();
    const status = Number((await reads.call(block, pox, 'getDORequestStamp', id))[9]);
    const escrowWei = BigInt(await reads.call(block, pox, 'escrowOf', id));
    const [booked, ordered] = await reads.call(block, pox, 'orderOfDORequest', id);
    let orderId = Number(ordered);
    if (!booked) {
      let order = null;
      try {
        order = await reads.call(block, pox, '_getOrder', orderId);
      } catch (error) {
        if (error.code !== 'CALL_EXCEPTION') throw error;
      }
      if (order === null || Number(order[2]) !== id) orderId = null;
    }
    let orderStatus = null;
    let outcome = null;
    if (orderId !== null) {
      orderStatus = Number(await reads.call(block, pox, 'getOrderStatus', orderId));
      outcome = Number(await reads.call(block, pox, 'settlementOutcome', orderId));
    }
    const [metadata1, , metadata3] = await reads.at(block, (number) => requestStrings(reads, pox, id, number));
    return {
      doRequestId: id, status, escrowWei, orderId, orderStatus, outcome,
      session: readSuitePrefix(String(metadata3 || '')).session,
      keysHeld: await this.keysHeld(challengeOf(metadata1))
    };
  }

  // Whether the key store gives the keys kept under `challengeCid`.
  async keysHeld(challengeCid) {
    if (!challengeCid) return false;
    try {
      return (await (await this.keyRing()).find(challengeCid)) !== null;
    } catch (error) {
      if (error instanceof ResultKeyStoreError) return false;
      throw error;
    }
  }

  waitforTaskToBeProcessed = async (record) => {
    this.progress = ECEvent.IN_PROGRESS
    this.dispatchECEvent(`Operator ${record.node} is processing task ${record.orderId}`);
    // An honest node holds an order at most its duration plus the node agent's
    // own result wait (~62 min); past that the operator is hung or offline and
    // the order will never leave PROCESSING on its own.
    const durationHours = (record.resources && record.resources.duration) || 1;
    const deadline = Date.now() + (durationHours * 3600 + 900) * 1000;
    // The result read is bounded by the same deadline (getResultFromOrder).
    record.orderDeadline = deadline;
    const protocolContract = record.poxContract.getContract();
    const orderId = parseInt(record.orderId);

    // The node's start, checked when its DP request advertises the started
    // row: the row must name this order within ORDER_START_WINDOW_BLOCKS.
    const dpRequest = Number(record.order && record.order.dpRequest);
    let startWindowEnd = null;
    try {
      const dpMeta = await protocolContract._getDPRequestMetadata(dpRequest);
      if (startedRowAdvertised(dpMeta.metadata4 ?? dpMeta[4])) {
        startWindowEnd = (await record.poxContract.getProvider().getBlockNumber()) + ORDER_START_WINDOW_BLOCKS;
      }
    } catch (e) {
      this.dispatchECEvent(`DP request ${dpRequest} not readable (${e.message}); the start of order ${orderId} is not checked`, ECLog.DEBUG);
    }
    let started = startWindowEnd === null;

    // EVENT-FIRST: _orderClosedEV(_orderNumber) fires the moment the operator
    // records the result. Like _orderPlacedEV it has no indexed params, so we
    // match the order number in the handler.
    let stopWatching = () => {};
    const viaEvent = new Promise((resolve) => {
      stopWatching = watchEvent(protocolContract, record.poxContract.getProvider(), '_orderClosedEV', (orderNumber) => {
        if (parseInt(orderNumber) === orderId) {
          this.dispatchECEvent(`_orderClosedEV: order ${orderId} closed`, ECLog.DEBUG);
          resolve(true);
        }
      });
    });

    // POLL FALLBACK at a relaxed cadence: covers cancelled/other terminal
    // states that don't emit _orderClosedEV, unreliable RPC filters, and the
    // deadline for hung operators.
    let stopPolling = false;
    const viaPoll = (async () => {
      while (!stopPolling) {
        if (Date.now() > deadline) {
          const err = new Error(`Order ${record.orderId} was not completed within its duration (operator hung or offline)`);
          err.operatorFault = true;
          throw err;
        }
        try {
          if (!started) {
            const block = await record.poxContract.getProvider().getBlockNumber();
            const verdict = orderStartVerdict(await this.dpRequestRows(record, dpRequest), orderId, block, startWindowEnd);
            if (verdict === 'started') {
              started = true;
              this.dispatchECEvent(`Order ${orderId} started on its node`, ECLog.DEBUG);
            } else if (verdict === 'late') {
              const err = new Error(`Order ${record.orderId} was not started by its node within ${ORDER_START_WINDOW_BLOCKS} blocks (operator gone)`);
              err.operatorFault = true;
              throw err;
            }
          }
          const order = await protocolContract._getOrder(record.orderId);
          this.dispatchECEvent(`Order:` + inspect(order), ECLog.DEBUG);
          if (parseInt(order.status) == 1) {
            this.dispatchECEvent(`Task ${record.orderId} (request ${record.doRequestId}) is still processing...`, ECLog.DEBUG);
            await delay(15000);
          } else {
            this.dispatchECEvent(`Task ${record.orderId} status is ${order.status}, continuing`, ECLog.DEBUG);
            return true;
          }
        }
        catch (e) {
          if (e.operatorFault) throw e;
          this.dispatchECEvent(`Error while waiting for task to be processed: ${e.message}`, ECLog.WARNING);
          await delay(2000);
        }
      }
      return true;
    })();

    try {
      return await Promise.race([viaEvent, viaPoll]);
    } finally {
      stopPolling = true;
      // If the event won, the poll task keeps one in-flight iteration; swallow
      // a late deadline rejection so it can't surface as unhandled.
      viaPoll.catch(() => {});
      stopWatching();
    }
  }

  getOrderResult = async (record) => {
    this.dispatchECEvent(`Task ${record.orderId} was successfully processed.`);
    const parsedOrderResult = await this.getResultFromOrder(record);
    if (parsedOrderResult.success === false) {
      const err = new Error(parsedOrderResult.message);
      if (parsedOrderResult.operatorFault) {
        // Leave status untouched: processTask() may retry; run()'s error
        // handler sets ERROR if all attempts are exhausted.
        err.operatorFault = true;
      } else {
        this.status = ECStatus.ERROR;
        this.progress = ECEvent.FINISHED;
      }
      this.dispatchECEvent(parsedOrderResult.message);
      throw err;
    } else {
      this.result = this._applyEnvelope(parsedOrderResult.result);
      this.resultTaskCode = parsedOrderResult.resultTaskCodeInt;
      this.resultTaskCodeName = parsedOrderResult.resultTaskCode;
      this.progress = ECEvent.FINISHED;
      if (this.resultTaskCode === 0) {
        this.status = ECStatus.SUCCESS;
        this.dispatchECEvent(`Task completed successfully.`);
      } else {
        // The task's own failure (an exception in the dApp, a checksum
        // mismatch, ...): the result is kept, its value is the enclave's
        // error report.
        this.status = ECStatus.ERROR;
        this.lastError = `The task failed in the enclave with ${this.resultTaskCodeName} (${this.resultTaskCode})`;
        this.dispatchECEvent(`${this.lastError}: ${this.result}`, ECLog.ERROR);
      }
    }
  }

  // The chain id, the PoX and the account of a request, recorded in
  // `record`: the values every payload and input seal names
  // (suite2-envelope.json binding), the account the one that signs and sends
  // the request.
  async requestBinding(record) {
    const pox = await record.poxContract.getContract().getAddress();
    const { chainId } = await record.poxContract.getProvider().getNetwork();
    const account = await record.poxContract.getSigner().getAddress();
    Object.assign(record, { chainId: BigInt(chainId), pox, account });
  }

  // The PoX's session functions and events (contract/abi/poxAbi.js), with
  // the wallet's signer.
  async sessionContract() {
    return this.pox.getContract();
  }

  // The key ring of the runner's wallet in the key store of the process
  // (resultKeyStore.KeyRing): one ring a store and an account, which holds
  // the wallet's signature in memory once it gave it.
  async keyRing() {
    const signer = this.pox.getSigner();
    const account = (await signer.getAddress()).toLowerCase();
    const store = openResultKeyStore();
    const seal = resultKeySeal();
    this.rings = this.rings || new Map();
    const key = `${account}|${seal}`;
    let ring = this.rings.get(key);
    if (!ring || ring.store !== store) {
      ring = new KeyRing({
        store, seal, account, holdsKey: Boolean(signer.signingKey),
        sign: (text) => signer.signMessage(text),
        told: (text) => this.dispatchECEvent(text, ECLog.WARNING)
      });
      this.rings.set(key, ring);
    }
    return ring;
  }

  // The keys of `record`'s request: those the request holds in memory, else
  // those the key ring finds by its challenge CID; null where none is kept.
  async keysOf(record) {
    if (record.clientChallenge && record.seed) return { clientChallenge: record.clientChallenge, seed: record.seed };
    return (await this.keyRing()).find(record.challenge.cid);
  }

  // The not-sealed text of the entry of the request whose challenge CID is
  // `challengeCid`, for a copy the customer keeps where it chooses.
  async exportResultKey(challengeCid) {
    return (await this.keyRing()).export(challengeCid);
  }

  // The image string of a suite-2 request, v3:<image>:<trustedzone>:<compose>:
  // <challenge CID>: with field 5 empty (challenge-blob.json). The challenge
  // is the blob of the record's client challenge and a new result key, sealed
  // to the trustedzone's suite-2 key as one line (kind 0x01); the result key
  // and the challenge are kept by the key ring under the line's CID before
  // the line is stored, and field 4 is the line's raw CIDv1. Where the store
  // can lose its keys the customer is told so first.
  async getV3ImageMetadata(record) {
    await this.requestBinding(record);
    const resultKey = newResultKey();
    const envelope = await sealEnvelope({
      kind: KIND.challenge,
      publicKey: record.trustedZone.keySet.publicKey,
      keyVersion: record.trustedZone.keySet.keyVersion,
      chainId: record.chainId,
      pox: record.pox,
      plaintext: utf8Bytes(challengeBlob(record.clientChallenge, resultKey.publicKey))
    });
    const line = challengeLine(envelope);
    const { cid, digest } = await challengeLineRefs(line);
    record.seed = resultKey.seed;
    record.challenge = { line, cid, digest };
    const ring = await this.keyRing();
    if (ring.store.losesKeys && ring.store.losesKeys()) this.dispatchECEvent(mayLose(ring.store.location()), ECLog.WARNING);
    await ring.keep(cid, { clientChallenge: record.clientChallenge, seed: resultKey.seed });
    const stored = await record.storage.uploadToIPFS(line);
    if (stored !== cid) throw new Error(`The storage named the challenge ${stored}, not ${cid}.`);
    this.dispatchECEvent(`Sealed challenge: ${cid}`);
    return imageString(record.secureLock.imageHash, record.trustedZone.name, record.secureLock.compose, cid);
  }

  // The payload string, v4:<CID>:<SHA-256 of the code>, the code sealed as a
  // payload (kind 0x02).
  async getV3CodeMetadata(record, code) {
    const scriptChecksum = sha256(code);
    record.codeCid = await this.sealRequestFile(record, code, KIND.payload);
    this.dispatchECEvent(`Sealed code: ${record.codeCid}`);
    return payloadString(record.codeCid, scriptChecksum);
  }

  // The input string: v4s::<SHA-256 of nothing> for a session, which takes
  // its inputs as rows; v4::<SHA-256 of nothing> for a task without an input
  // dataset; else v4:<CID>:<SHA-256 of the input>, the dataset sealed as an
  // input (kind 0x03). ZERO_CHECKSUM is the SHA-256 of the empty input.
  async getV3InputMedata(record) {
    if (record.session || !record.inputData) {
      record.inputCid = '';
      return inputString({ checksum: ZERO_CHECKSUM, session: record.session });
    }
    const inputChecksum = sha256(record.inputData);
    record.inputCid = await this.sealRequestFile(record, record.inputData, KIND.input);
    this.dispatchECEvent(`Sealed input: ${record.inputCid}`);
    return inputString({ cid: record.inputCid, checksum: inputChecksum });
  }

  // The order `orderId`, read again every ORDER_READ_POLL_MS for up to
  // ORDER_READ_RETRY_MS while the RPC reverts the read: the order was placed
  // moments ago and the replica answering may not have its block yet. The
  // last error is thrown when the time is up.
  async readOrder(record, orderId) {
    const protocolContract = record.poxContract.getContract();
    const deadline = Date.now() + ORDER_READ_RETRY_MS;
    for (;;) {
      try {
        return await protocolContract._getOrder(orderId);
      } catch (e) {
        if (Date.now() >= deadline) throw e;
        this.dispatchECEvent(`Order ${orderId} not readable yet (${e.shortMessage || e.message}); retrying`, ECLog.DEBUG);
        await delay(ORDER_READ_POLL_MS);
      }
    }
  }

  // The [key, value] metadata rows of a DP request.
  // eslint-disable-next-line class-methods-use-this
  async dpRequestRows(record, dpRequest) {
    const contract = record.poxContract.getContract();
    const count = Number(await contract._getMetadataCountForDPRequest(dpRequest));
    const rows = [];
    for (let i = 0; i < count; i++) {
      const row = await contract._getMetadataValueForDPRequest(dpRequest, i);
      rows.push([String(row[0]), String(row[1])]);
    }
    return rows;
  }

  // eslint-disable-next-line class-methods-use-this
  parseOrderResult = (result) => {
    try {
      const arr = result.split(':');
      const tBytes = arr[1].startsWith('0x') ? arr[1] : `0x${arr[1]}`;
      return {
        version: arr[0],
        transactionBytes: tBytes,
        resultIPFSHash: arr[2]
      };
    } catch (e) {
      throw new Error(ECError.PARSE_ERROR);
    }
  };

  parseTransactionBytes(bytes) {
    try {
      const result = parseTransactionBytes(OLDER_CALLS_ABI, bytes);
      const arr = result.result.split(':');
      return {
        version: arr[0],
        from: result.from,
        to: result.to,
        chainId: result.chainId,
        orderId: result.orderId,
        result: result.result,
        taskCode: arr[1],
        taskCodeString: taskStatusName(arr[1]),
        checksum: arr[2],
        enclaveChallenge: arr[3]
      };
    } catch (e) {
      throw new Error(ECError.PARSE_ERROR);
    }
  }

  // Why the enclave-signed result transaction is not this order's result on
  // this network's PoX, or null when it is. The PoX is the protocol contract
  // the request was posted through (the descriptor's protocol address: on the
  // bloxberg testnet the PoX 2.0 implementation, not the token proxy). The
  // validators reject such a result the same way (ethernity-cas result_tx.rs,
  // bound_to): a genuine enclave signature over another order, contract or
  // chain proves nothing about this order. A chain id of 0 is a pre-EIP-155
  // signature.
  // eslint-disable-next-line class-methods-use-this
  resultBindingError(record, transactionResult) {
    if (BigInt(transactionResult.orderId) !== BigInt(record.orderId)) {
      return `the result transaction is for order ${transactionResult.orderId}`;
    }
    const protocol = record.pox;
    if (!transactionResult.to || transactionResult.to.toLowerCase() !== protocol.toLowerCase()) {
      return `the result transaction is addressed to ${transactionResult.to || 'no contract'}, not ${protocol}`;
    }
    const signedFor = BigInt(transactionResult.chainId);
    if (signedFor !== 0n && signedFor !== BigInt(record.chainId)) {
      return `the result transaction is signed for chain ${signedFor}`;
    }
    return null;
  }

  // The result is read until the order's deadline, which waitforTaskToBeProcessed
  // set, and for at least two minutes after the order closed: a result pinned
  // at close may take that long to reach the endpoint read from.
  // eslint-disable-next-line class-methods-use-this
  resultReadDeadline(record) {
    return Math.max(record.orderDeadline || 0, Date.now() + 120000);
  }

  // The result of `record`'s order, read through the PoX the request went
  // through and opened with the keys of the request.
  async getResultFromOrder(record) {
    if (!record.resultDeadline) {
      record.resultDeadline = this.resultReadDeadline(record);
    }
    try {
      this.progress = ECEvent.DOWNLOADING;
      this.dispatchECEvent(`Downloading result...`);
      const orderResult = await record.poxContract.getContract()._getResultFromOrder(record.orderId);

      // parse the order result
      const parsedOrderResult = this.parseOrderResult(orderResult);
      if(parsedOrderResult.resultIPFSHash === undefined) {
        return { success: false, operatorFault: true, message: 'Task processing failed, no IPFS hash returned' };
      }

      this.dispatchECEvent(`Downloading: ${parsedOrderResult.resultIPFSHash}`);
      this.progress = ECEvent.VERIFYING;
      // parse the transaction bytes of the order result
      const transactionResult = this.parseTransactionBytes(parsedOrderResult.transactionBytes);

      const bindingError = this.resultBindingError(record, transactionResult);
      if (bindingError) {
        return { success: false, operatorFault: true, message: `Integrity check failed, ${bindingError}.` };
      }

      // OPERATOR_FAULT_CODES are node-side faults. The escrow is refunded by
      // the validator, so this is safe to retry with a fresh DO request.
      if (isOperatorFaultCode(transactionResult.taskCode)) {
        return {
          success: false,
          operatorFault: true,
          message: `Task failed on the operator side: ${transactionResult.taskCodeString} (${transactionResult.taskCode})`
        };
      }

      // The request's challenge and result key, kept in the result key store
      // under the request's challenge line.
      const keys = await this.keysOf(record);
      const secrets = keys && { challenge: keys.clientChallenge, seed: keys.seed };
      if (!secrets) {
        return { success: false, message: `The result key of this request is not in the result key store (${openResultKeyStore().location()}): the result cannot be read.` };
      }

      // The task wallet derived from the client challenge, the challenge
      // field of the request's blob, and the enclave challenge the result
      // names, against the transaction's signer.
      const wallet = generateWallet(secrets.challenge, transactionResult.enclaveChallenge);
      if (!wallet || wallet !== transactionResult.from) {
        return { success: false, operatorFault: true, message: 'Integrity check failed, signer wallet address is wrong.' };
      }

      // The result string of suite 2 (result-fields.json v6t): field 0 ends
      // in t and the last field is the tag under the order's proof key, over
      // the order's head with the transaction's target and signer, the
      // body's SHA-256 and the pointer of the CID after the transaction. A
      // result that fails is refused as a failed signer check is.
      const tagWhy = await v6tCheck(transactionResult.result, await proofKey(secrets.challenge), {
        chainId: record.chainId,
        pox: transactionResult.to,
        orderId: record.orderId,
        taskWallet: transactionResult.from
      }, pointerOf(storedCid(utf8Bytes(parsedOrderResult.resultIPFSHash))));
      if (tagWhy) {
        return { success: false, operatorFault: true, message: `Integrity check failed, the result's ${tagWhy === 'form' ? 'form is not that of suite 2' : 'tag does not verify under this request\'s proof key'}.` };
      }

      if (!opensResultTxt(transactionResult.taskCode)) {
        return {
          success: false,
          message: `The task ended under ${transactionResult.taskCodeString} (${transactionResult.taskCode}): the enclave refused the request's configuration, a defect of the request and not of the operator, and sealed no result to open.`
        };
      }

      // result.txt, the hex of an ECR2 envelope to the request's result key,
      // read by result-seal.json's tests: a result that does not open is
      // reported as such and is not resubmitted.
      const ipfsResult = await this.readResultFile(record, parsedOrderResult.resultIPFSHash);
      this.dispatchECEvent(`Validating proof...`);
      const opened = await openResult(String(ipfsResult), {
        orderId: record.orderId,
        seed: secrets.seed,
        chainId: record.chainId,
        pox: record.pox,
        field2: transactionResult.checksum
      });
      if (opened.why !== null) {
        return { success: false, message: `The result does not open (${opened.why}).` };
      }

      return {
        success: true,
        contractAddress: record.poxContract.deployment ? record.poxContract.deployment.token : null,
        inputTransactionHash: record.addHash,
        orderId: record.orderId,
        imageHash: `${record.secureLock.imageHash}:${record.secureLock.name}`,
        scriptHash: record.codeCid,
        fileSetHash: record.inputCid,
        resultHash: parsedOrderResult.resultIPFSHash,
        resultTaskCode: transactionResult.taskCodeString,
        resultTaskCodeInt: Number(transactionResult.taskCode),
        resultValue: ipfsResult,
        result: opened.result
      };
    } catch (ex) {
      //console.log(ex);
      // ECError values travel as the message: parseOrderResult,
      // parseTransactionBytes and getFromIPFS throw new Error(ECError.X).
      if (ex.message === ECError.PARSE_ERROR) {
        return { success: false, operatorFault: true, message: 'Ethernity parsing transaction error.' };
      }
      if (ex.message === ECError.IPFS_DOWNLOAD_ERROR) {
        return { success: false, operatorFault: true, message: 'Ethernity IPFS download result error.' };
      }
      // A chain read or a decryption that threw: asked again until the same
      // deadline the IPFS read runs on, then given up as a result that could
      // not be read, which is not the operator's doing.
      if (Date.now() >= record.resultDeadline) {
        return { success: false, message: `The result could not be read before the order's deadline: ${ex.message}` };
      }
      await delay(5000);
      // eslint-disable-next-line no-return-await
      return await this.getResultFromOrder(record);
    }
  }

  // The text of the stored result's file `cid` (result.txt), read through the
  // request's storage until the result's deadline.
  // eslint-disable-next-line class-methods-use-this
  async readResultFile(record, cid) {
    return record.storage.getFromIPFS(cid, record.resultDeadline);
  }

  async getResult() {
    return this.result;
  }

  /** Typed view of the last result: { type, data, esr, raw } (or null). */
  getStructuredResult() {
    return this.structuredResult || null;
  }

  /**
   * Decode the structured result envelope (legacy strings pass through).
   * Returns the legacy STRING view for this.result so string-treating dApps
   * keep working; the typed view is kept on this.structuredResult. When the
   * state cache is enabled, every envelope's esr entries refresh it.
   */
  _applyEnvelope(raw) {
    const parsed = parseResultEnvelope(raw);
    this.structuredResult = {
      type: parsed.type,
      data: parsed.data,
      esr: parsed.esr,
      raw: parsed.raw,
    };
    const esr = parsed.esr;
    if (esr && esr.wallet) {
      if (this.secureLockEnclave) {
        this._esrWalletMemo = this._esrWalletMemo || {};
        this._esrWalletMemo[this.secureLockEnclave] = esr.wallet;
      }
      const cache = this._getStateCache();
      if (cache) {
        for (const entry of esr.entries || []) {
          try {
            if ('state' in entry) {
              cache.set(esr.wallet, entry.key, entry.state, entry.version || 0, entry.cid);
            }
          } catch (e) { /* cache is best-effort */ }
        }
      }
    }
    return parsed.legacy;
  }

  /**
   * The active state cache, creating the default one on first use. The cache
   * is ON BY DEFAULT (localStorage in the browser, in-memory Map under Node);
   * returns null only after disableStateCache().
   */
  _getStateCache() {
    if (this._stateCacheDisabled) return null;
    if (!this.stateCache) this.stateCache = new StateCache();
    return this.stateCache;
  }

  /**
   * Configure the ESR state cache (it is already ON BY DEFAULT). Use this only
   * to choose a backend: `backend` is any { get, set, delete, keys } store;
   * defaults to localStorage in the browser and an in-memory Map under Node.
   * Every task result carrying an ESR attachment refreshes the cache, and
   * esrRead() serves unchanged state from it after a free on-chain check.
   */
  enableStateCache(backend = null) {
    this._stateCacheDisabled = false;
    this.stateCache = new StateCache(backend);
    return this.stateCache;
  }

  /** Turn the ESR state cache OFF — esrRead then always runs a task. */
  disableStateCache() {
    this._stateCacheDisabled = true;
    this.stateCache = null;
  }

  /**
   * Cache-gated ESR read.
   *
   * Serves state from the cache while a FREE on-chain check (getState
   * eth_call via `registryAddress`) confirms it is current; otherwise submits
   * one state-fetch task (the SDK's built-in `esrFetch`, or `readCode`) and
   * refreshes the cache from its result envelope.
   *
   * Returns { state, version, cid, wallet, fromCache, checkedOnChain }.
   */
  async esrRead({
    key,
    registryAddress = null,
    enclaveWallet = null,
    readCode = null,
    force = false,
    trustMinVersion = null,
    walletContext = null,
    secureLockEnclave = null,
    nodeAddress = '',
    trustedZoneEnclave = null,
    resources = null,
    options = {},
  } = {}) {
    if (!key) throw new Error('esrRead requires a key');
    this._esrWalletMemo = this._esrWalletMemo || {};
    const enclave = secureLockEnclave || this.secureLockEnclave;
    let wallet = enclaveWallet || this._esrWalletMemo[enclave || ''];

    let checkedOnChain = false;
    const cache = this._getStateCache();
    if (!force && cache && wallet && registryAddress) {
      const entry = cache.get(wallet, key);
      if (entry) {
        try {
          const esr = new ESRContract(registryAddress, walletContext || this.walletContext);
          const onchain = await esr.getState(wallet, key);
          checkedOnChain = true;
          // Prefer cid equality (content-addressed); fall back to version.
          // trustMinVersion covers the caller's own still-relaying commit:
          // external writes only increase the version, so they invalidate.
          let fresh = false;
          if (entry.cid && onchain.cid) fresh = entry.cid === onchain.cid;
          if (!fresh) fresh = Number(onchain.version) === Number(entry.version);
          if (!fresh && trustMinVersion != null) {
            fresh = Number(onchain.version) <= Number(trustMinVersion);
          }
          if (fresh) {
            return {
              state: entry.state,
              version: entry.version,
              cid: entry.cid,
              wallet,
              fromCache: true,
              checkedOnChain: true,
            };
          }
        } catch (e) {
          // Fail safe: never serve a maybe-stale cache on an errored check.
          checkedOnChain = false;
        }
      }
    }

    // Miss / stale / forced: run one state-fetch task, cache from its envelope.
    // The task goes by run()'s own road, on the securelock, the node, the
    // trustedzone, the resources and the options the caller gives.
    const code = readCode || `esrFetch('${key}')`;
    if (!enclave) throw new Error('esrRead needs secureLockEnclave (no previous run to inherit from)');
    await this.run(resources, enclave, code, nodeAddress, trustedZoneEnclave, options);
    const structured = this.getStructuredResult();
    const esrAtt = (structured && structured.esr) || null;
    if (!esrAtt) {
      throw new Error(
        `esrRead: result carried no state for key '${key}' ` +
          '(is the enclave built with ESR and the new result API?)'
      );
    }
    wallet = esrAtt.wallet || wallet;
    const entry = (esrAtt.entries || []).find((e) => e.key === key);
    if (!entry) {
      throw new Error(`esrRead: result carried no state entry for key '${key}'`);
    }
    return {
      state: entry.state,
      version: entry.version,
      cid: entry.cid,
      wallet,
      fromCache: false,
      checkedOnChain,
    };
  }

  /**
   * Current on-chain { wallet, version, cid } for an ESR key — free (a single
   * eth_call), no task, no gas. version 0 means never committed.
   *
   * `enclaveAddress` is the enclave's own address (the namespace its state
   * lives under); when omitted, the wallet learned from previous result
   * envelopes for this enclave is used.
   */
  async esrVersion({
    key,
    registryAddress,
    enclaveAddress = null,
    enclaveWallet = null,
    walletContext = null,
  } = {}) {
    if (!key) throw new Error('esrVersion requires a key');
    if (!registryAddress) throw new Error('esrVersion requires registryAddress');
    this._esrWalletMemo = this._esrWalletMemo || {};
    const wallet =
      enclaveAddress || enclaveWallet || this._esrWalletMemo[this.secureLockEnclave || ''];
    if (!wallet) {
      throw new Error(
        'esrVersion requires enclaveAddress (no previous run to learn it from)'
      );
    }
    const esr = new ESRContract(registryAddress, walletContext || this.walletContext);
    const onchain = await esr.getState(wallet, key);
    return { wallet, version: Number(onchain.version || 0), cid: onchain.cid || null };
  }

  /**
   * Last accepted idempotency nonce for an ESR key — { wallet, nonce }, free
   * (a single eth_call), no task, no gas. nonce 0 means no guarded commit was
   * ever made.
   *
   * The nonce is PUBLIC on-chain data: the registry records it next to the
   * version, so a web3 app reads the latest accepted value here and submits
   * the state-writing task with EXACTLY nonce + 1 -- the contract enforces
   * the sequence strictly (1, 2, 3, ... per key; no gaps, no reuse). A
   * duplicate or out-of-sequence submission fails with task code 36
   * (ESR_NONCE_VIOLATION) instead of applying twice.
   */
  async esrNonce({
    key,
    registryAddress,
    enclaveAddress = null,
    enclaveWallet = null,
    walletContext = null,
  } = {}) {
    if (!key) throw new Error('esrNonce requires a key');
    if (!registryAddress) throw new Error('esrNonce requires registryAddress');
    this._esrWalletMemo = this._esrWalletMemo || {};
    const wallet =
      enclaveAddress || enclaveWallet || this._esrWalletMemo[this.secureLockEnclave || ''];
    if (!wallet) {
      throw new Error(
        'esrNonce requires enclaveAddress (no previous run to learn it from)'
      );
    }
    const esr = new ESRContract(registryAddress, walletContext || this.walletContext);
    return { wallet, nonce: await esr.getNonce(wallet, key) };
  }

  /**
   * Wait (free polling eth_calls) until the key's on-chain version is GREATER
   * than `sinceVersion`; resolves with the fresh { wallet, version, cid }.
   *
   * The intended pattern — read the version, submit the state-writing task,
   * then wait for the commit to actually land on-chain:
   *
   *   const { version } = await runner.esrVersion({ key, registryAddress, enclaveAddress });
   *   await runner.run(...);                      // task that commits state
   *   await runner.esrWaitForVersion({ key, sinceVersion: version, registryAddress, enclaveAddress });
   */
  async esrWaitForVersion({
    key,
    sinceVersion,
    registryAddress,
    enclaveAddress = null,
    enclaveWallet = null,
    walletContext = null,
    timeoutMs = 120000,
    pollMs = 3000,
  } = {}) {
    if (!key) throw new Error('esrWaitForVersion requires a key');
    if (sinceVersion == null) throw new Error('esrWaitForVersion requires sinceVersion');
    if (!registryAddress) throw new Error('esrWaitForVersion requires registryAddress');
    this._esrWalletMemo = this._esrWalletMemo || {};
    const wallet =
      enclaveAddress || enclaveWallet || this._esrWalletMemo[this.secureLockEnclave || ''];
    if (!wallet) {
      throw new Error(
        'esrWaitForVersion requires enclaveAddress (no previous run to learn it from)'
      );
    }
    const esr = new ESRContract(registryAddress, walletContext || this.walletContext);
    const advanced = await esr.waitForVersion(wallet, key, Number(sinceVersion), timeoutMs, pollMs);
    if (advanced == null) {
      throw new Error(
        `ESR state for '${key}' did not advance past version ${sinceVersion} ` +
          `within ${timeoutMs}ms`
      );
    }
    const onchain = await esr.getState(wallet, key);
    return { wallet, version: Number(onchain.version || 0), cid: onchain.cid || null };
  }

  // The held cache's key of an artefact (suite2-envelope.json binding.heldCache):
  // the account, the chain id, the PoX and the challenge digest of the
  // request it is sealed for, the kind of its envelope and, for a session
  // input, its order, beside the SHA-256 of its plaintext and of the key it is
  // sealed to.
  // eslint-disable-next-line class-methods-use-this
  heldKey(record, plaintext, kind, orderId) {
    const { account, chainId, pox } = record;
    return [
      account.toLowerCase(), chainId, pox.toLowerCase(), bytesToHex(record.challenge.digest), kind,
      kind === KIND.sessionInput ? orderId : '', sha256(String(plaintext)), sha256(bytesToHex(record.trustedZone.keySet.publicKey))
    ].join('|');
  }

  // The CID of the request's payload (kind 0x02) or input (0x03), sealed to
  // the trustedzone's suite-2 key bound to the request's account, chain, PoX
  // and challenge, through the storage of `record`'s request; nothing of it
  // is held in the held cache. A sealed file above the bound of a file the
  // terms read (checkTerms) is refused before it is stored,
  // requestTerms.LARGE_FILE its text, unless options.allowLargeFiles, where
  // that text is told.
  async sealRequestFile(record, plaintext, kind) {
    const envelope = await sealEnvelope({
      kind,
      publicKey: record.trustedZone.keySet.publicKey,
      keyVersion: record.trustedZone.keySet.keyVersion,
      chainId: record.chainId,
      pox: record.pox,
      plaintext: utf8Bytes(String(plaintext)),
      account: record.account,
      challengeDigest: record.challenge.digest
    });
    const { terms } = record;
    if (envelope.length > terms.fileMaxBytes) {
      if (!terms.settings.allowLargeFiles) throw new TermsRefused(LARGE_FILE, `a sealed file of ${envelope.length} bytes, above ${terms.fileMaxBytes}`);
      this.dispatchECEvent(LARGE_FILE, ECLog.WARNING);
    }
    return record.storage.uploadToIPFS(envelope);
  }

  // The CID and digest (SHA-256 of the stored bytes) of a session input
  // sealed to the trustedzone's suite-2 key as an envelope of `kind` naming
  // `orderId`, through the storage of `record`'s request. An artefact the
  // intake does not take (ipfs.INTAKE_MAX_BYTES) is held in the runner's held
  // cache under heldKey, reported as a warning event and thrown as
  // ipfs.StorageLimitError before any transaction names it; once an IPFS
  // endpoint of the application's own has uploaded it (initializeStorage, or
  // here when one is set), the same plaintext for the same request resolves to
  // the held envelope's CID without a new seal, which new randomness would
  // give a new CID.
  async _sealArtefact(record, plaintext, kind, orderId = 0) {
    const { storage } = record;
    const key = this.heldKey(record, plaintext, kind, orderId);
    const held = await storage.heldEntry(key);
    if (held) {
      if (held.uploaded) return { cid: held.cid, digest: held.digest };
      if (storage.intakeNetwork() === null && storage.isInitialized()) {
        const { uploaded } = await storage.uploadHeld();
        if (uploaded.includes(held.cid)) return { cid: held.cid, digest: held.digest };
      }
      const refused = new ipfsClient.StorageLimitError(held.cid, held.size, storage.intakeLimit(), storage.heldLocation());
      this.dispatchECEvent(refused.message, 2);
      throw refused;
    }
    const envelope = await sealEnvelope({
      kind,
      publicKey: record.trustedZone.keySet.publicKey,
      keyVersion: record.trustedZone.keySet.keyVersion,
      orderId,
      chainId: record.chainId,
      pox: record.pox,
      plaintext: utf8Bytes(String(plaintext)),
      account: record.account,
      challengeDigest: record.challenge.digest
    });
    try {
      return await storage.uploadArtefact(envelope, key);
    } catch (e) {
      if (e instanceof ipfsClient.StorageLimitError) this.dispatchECEvent(e.message, 2);
      throw e;
    }
  }

  // Upload and read through a Kubo RPC API of the application's own (or the
  // public API with a writer token): the runner's storage from now on, which
  // each request it makes names. The blobs the intake did not take and the
  // runner holds in its local cache are uploaded through it at once; resolves
  // to their outcome, { uploaded: [cid], failed: { cid: reason } }.
  async initializeStorage(ipfsAddress, protocol, port, token) {
    const storage = new ipfsClient.Storage(this.clock);
    storage.initialize(ipfsAddress, protocol, port, token);
    this.storage = storage;
    const outcome = await storage.uploadHeld();
    for (const cid of outcome.uploaded) this.dispatchECEvent(`Held blob ${cid} uploaded to the IPFS endpoint`);
    for (const [cid, reason] of Object.entries(outcome.failed)) {
      this.dispatchECEvent(`Held blob ${cid} was not taken by the IPFS endpoint: ${reason}`, 2);
    }
    return outcome;
  }

  // Read through the public API of the payload intake at `baseUrl` and queue
  // a session handle's uploads for its delivery under the network's name in
  // the intake's route (the entry's agentNetwork). No intake serves a network
  // of this release: a run, a session and attachSession with a securelock
  // are refused with it before anything is sent (NO_STORAGE).
  initializePublicIntake(baseUrl = ipfsClient.PUBLIC_INTAKE) {
    const network = this.networkConfig && this.networkConfig.agentNetwork;
    if (!network) {
      throw new Error('initializePublicIntake: this network has no payload intake route');
    }
    const storage = new ipfsClient.Storage(this.clock);
    storage.initializeIntake(network, baseUrl);
    this.storage = storage;
  }

  // use this in order to reset the instance and have a new runner
  static resetInstance() {
    EthernityCloudRunner.instance = null;
  }


  // The network a run names, by the table's keys (enums.ECNetworkTable):
  // ('BLOXBERG', 'TESTNET'), or an -unsafe network such as
  // ('BLOXBERG', 'TESTNET_UNSAFE'), whose trustedzones run without a CAS, with
  // `contracts`, { pox, token }, for a deployment the table does not hold. It
  // sets the default trustedzone and the contracts; the chain stays the one
  // the constructor's word names, and a network of another word or chain is
  // refused. A 1.x word throws, naming the package that serves it.
  async setNetwork(network, type, contracts = undefined) {
    const entry = networkEntry(network, type);
    if (String(ECAddress[entry.networkKey].TESTNET_ADDRESS).toLowerCase() !== String(this.networkAddress).toLowerCase() ||
        (this.entry && this.entry.chainId !== entry.chainId)) {
      throw new Error(`setNetwork: ${entry.name} is not on the chain of this runner's address${this.entry ? ` (${this.entry.name})` : ''}`);
    }
    deploymentOf(entry, contracts);
    this.entry = entry;
    this.contracts = contracts;
    this.initializeContracts();
  }

  // trustedZoneEnclave: the trustedzone the securelock was built against, e.g.
  // etny-nodenithy-testnet for a nodenithy dApp. Default: the one setNetwork()
  // chose, else the network's pynithy trustedzone. A securelock published
  // without a CAS runs on the -unsafe network (setNetwork('BLOXBERG',
  // 'TESTNET_UNSAFE')) against an -unsafe trustedzone, and only there.
  async run(resources, secureLockEnclave, code, nodeAddress = '', trustedZoneEnclave = null, options = {}) {
    // options.inputData: the task's input dataset, a string the payload reads
    // as ___etny_data_set___ (ecld.input). options.v2 and the switches: the
    // settings of the request (requestTerms.settingsOf).
    const inputData = options.inputData == null ? null : options.inputData;
    if (inputData !== null && typeof inputData !== 'string') {
      throw new TypeError('options.inputData must be a string');
    }
    if (this.localMode) {
      this.inputData = inputData;
      this.lastError = null;
      return this.runLocal(code);
    }
    // SERIALIZE concurrent run() calls on this instance: the status, the log
    // and the result a run reports are the runner's, and each call queues
    // and gets its own request, in submission order. For truly parallel tasks
    // use one runner instance per task (or per wallet).
    const previous = this._runQueue || Promise.resolve();
    let release;
    this._runQueue = new Promise((r) => { release = r; });
    const queued = previous !== null && this._runInFlight;
    if (queued) {
      this.dispatchECEvent('Another task is in flight on this runner -- queued; it will get its own order when the current one finishes.');
    }
    await previous.catch(() => {});
    this._runInFlight = true;
    try {
      this.lastError = null;
      return await this._runExclusive(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, { ...options, inputData });
    } finally {
      this._runInFlight = false;
      release();
    }
  }

  /**
   * Start an INTERACTIVE SESSION task and return its handle. Same submission
   * flow and trustedzone selection as run() up to order approval, but the
   * request's input string names a session of suite 2 (v4s:), so the
   * enclaves stay alive for the order duration and take inputs and give
   * outputs as rows of the order's session. Resolves
   * once the order is PROCESSING; use the returned EthernityCloudSession to
   * sendInput / pollOutputs / close. The settings are run()'s.
   */
  async runSession(resources, secureLockEnclave, code, nodeAddress = '', trustedZoneEnclave = null, options = {}) {
    if (this.localMode) throw new Error('Sessions are not available in LOCAL mode');
    const previous = this._runQueue || Promise.resolve();
    let release;
    this._runQueue = new Promise((r) => { release = r; });
    await previous.catch(() => {});
    this._runInFlight = true;
    try {
      const record = await this._submission(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options, true);
      await this.beforeRequest(record);
      await this.createRequest(record, code);
      await this.untilApproved(record);
      this.dispatchECEvent(`Session order ${record.orderId} is processing`);
      return await EthernityCloudSession.create(this, record);
    } catch (error) {
      this.handleError(error);
    } finally {
      this.releaseRequests();
      this._runInFlight = false;
      release();
    }
  }

  /**
   * Reattach to a running session order: seq resumes from the on-chain rows;
   * the request's challenge and result key come from the result key store,
   * found by the challenge CID of the order's image string (field 4). Pass
   * secureLockEnclave to also read the images' key sets so sendInput works
   * from this fresh process, through the IPFS API of the caller's own
   * (NO_STORAGE without one); without it the handle is receive/close-only,
   * and reads through the payload intake's public API where no storage is
   * set (initializePublicIntake).
   */
  async attachSession(orderId, secureLockEnclave = null) {
    if (secureLockEnclave && !(this.storage && this.storage.api)) throw new Error(NO_STORAGE);
    await this.resolveNetworkContext();
    if (!this.storage) this.initializePublicIntake();
    const contract = this.pox.getContract();
    const order = await contract._getOrder(orderId);
    const wallet = await this.pox.getSigner().getAddress();
    if (String(order[0]).toLowerCase() !== String(wallet).toLowerCase()) {
      throw new Error('Order does not belong to this wallet');
    }
    const meta = await contract._getDORequestMetadata(Number(order[2]));
    const { suite, session } = readSuitePrefix(meta[3] || '');
    if (suite !== 2 || !session) {
      throw new Error('Order is not an interactive session of suite 2');
    }
    const challengeCid = String(meta[1] || '').split(':')[4];
    const pointer = ipfsClient.cidPointer(challengeCid);
    if (!pointer || pointer.kind !== 2) {
      throw new Error('The order\'s image string names no challenge line');
    }
    // The trustedzone the order was placed with: field 2 of its image
    // metadata (v3:image:trustedzone:compose:challenge:key).
    const record = this.newRecord({ secureLock: secureLockEnclave, trustedZone: String(meta[1] || '').split(':')[2] || null, session: true });
    await this.requestBinding(record);
    record.challenge = { line: null, cid: challengeCid, digest: pointer.digest };
    record.orderId = Number(orderId);
    record.doRequestId = Number(order[2]);
    if (secureLockEnclave) {
      this.selectTrustedZone(record.trustedZone.name);
      await this.verifyProtocol(record);
      await this.readImages(record);
    }
    return EthernityCloudSession.create(this, record);
  }

  /**
   * Order ids of THIS wallet's session requests still PROCESSING -- running
   * enclaves this wallet can reattach to.
   */
  async listSessions() {
    await this.resolveNetworkContext();
    const contract = this.pox.getContract();
    const wallet = await this.pox.getSigner().getAddress();
    const sessions = [];
    let myOrders;
    try {
      myOrders = await contract._getMyDOOrders({ from: wallet });
    } catch (e) {
      this.dispatchECEvent(`Could not enumerate orders: ${e.message}`, ECLog.WARNING);
      return sessions;
    }
    for (const oid of myOrders) {
      try {
        const order = await contract._getOrder(Number(oid));
        if (Number(order[4]) !== 1) continue;
        const meta = await contract._getDORequestMetadata(Number(order[2]));
        const { suite, session } = readSuitePrefix(meta[3] || '');
        if (suite === 2 && session) sessions.push(Number(oid));
      } catch (e) { /* skip unreadable orders */ }
    }
    return sessions;
  }

  // What a run and a session's submission check before their request, and
  // the record their request starts from: the settings, the code, the input
  // and the storage (refused before anything is read: refuseRequest), the
  // network, the trustedzone, the node asked for, the wait for a node and
  // the wallet's connection.
  async _submission(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options, session) {
    const settings = settingsOf(resources, options, session);
    const inputData = session || options.inputData == null ? null : options.inputData;
    this.refuseRequest(code, inputData);
    // Disambiguate the shared word of the IoTeX and the LitVM testnets from
    // the live provider before any contract call depends on the PoX address.
    await this.resolveNetworkContext();
    this.pox.requireDeployment();
    const trustedZone = this.selectTrustedZone(trustedZoneEnclave);
    this.secureLockEnclave = secureLockEnclave;
    await this.connect();
    return this.newRecord({
      resources, settings, secureLock: secureLockEnclave, trustedZone, node: normalizeNodeAddress(nodeAddress), inputData, session,
      orderWaitSeconds: Number.isFinite(options.orderWaitSeconds) ? options.orderWaitSeconds : DEFAULT_ORDER_WAIT_SECONDS
    });
  }

  async _runExclusive(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options) {
    try {
      // Operator-side failures are resubmitted as a new DO request up to
      // maxRetries times; failures caused by the submitted code never retry.
      this.maxTaskRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 2;
      this.taskRetryDelayMs = Number.isInteger(options.retryDelayMs) ? options.retryDelayMs : 30000;
      const record = await this._submission(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options, false);
      await this.processTask(code, {
        resources, settings: record.settings, secureLock: secureLockEnclave, trustedZone: record.trustedZone.name,
        node: record.requestedNode, inputData: record.inputData, session: false, orderWaitSeconds: record.orderWaitSeconds
      });
    } catch (error) {
      this.handleError(error);
    } finally {
      this.releaseRequests();
    }
  }

}

export default EthernityCloudRunner;
