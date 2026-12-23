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
  READ_RETRY_MS,
  waitForReceipt
} from './utils.js';
import { sha256 } from './crypto.js';
import { bytesToHex, utf8Bytes } from './suite2Crypto.js';
import { KIND, challengeLine, challengeLineRefs, sealEnvelope } from './suite2Envelope.js';
import { challengeBlob } from './challengeBlob.js';
import { newResultKey, openResult } from './resultSeal.js';
import { KeyRing, mayLose, openResultKeyStore, resultKeySeal } from './resultKeyStore.js';

export { configureResultKeyStore, openResultKeyStore } from './resultKeyStore.js';
export { KeySetRefusedError } from './keySet.js';
import { inputString, payloadString, readSuitePrefix } from './suitePrefix.js';
import { proofKey, v6tCheck } from './proofTags.js';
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
import { PARAM_GFLOPS_MAX, PARAM_GFLOPS_MAX_DEFAULT, PARAM_MAX_ORDER_HOURS, REGISTRY_ABI } from './contract/abi/poxAbi.js';
import { ChainReads, Clock } from './chainReads.js';
import { Sender, runEnded } from './sends.js';
import {
  CLAIMS_ON, NO_COMMITS, QUOTE_PAGE, QUOTE_PAGE_DEFAULT, T3, TermsReads, TermsRefused, addTerms, addedBy, bidOfQuote,
  blockAtTime, epcUnits, escrowOf, fileMaxBytes, recordsText, settingsOf
} from './requestTerms.js';
import PolygonProtocolContract from './contract/operation/polygonProtocolContract.js';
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
// How long findOrder waits for a node to place an order on the DO request
// before it cancels the request; run() takes options.orderWaitSeconds. A mainnet
// node defers a request by up to (registered nodes / 25) blocks to spread orders.
export const DEFAULT_ORDER_WAIT_SECONDS = 1800;
const ORDER_WAIT_TIMED_OUT = Symbol('order wait timed out');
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
    this.protocolContract = deployment ? new PolygonProtocolContract(deployment.pox, wc) : null;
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
  // session's. checkTerms fills the terms the PoX's reads give.
  newRecord({ resources = null, settings = null, secureLock = null, trustedZone = null, node = '', inputData = null, session = false } = {}) {
    return {
      storage: this.storage,
      poxContract: this.pox || null,
      resources,
      settings,
      terms: null,
      session,
      inputData,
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

  // One attempt of a task, its request recorded in `record`.
  async processTaskAttempt(record, code) {
    await this.verifyProtocol(record);
    await this.readImages(record);
    await this.checkTerms(record);
    record.clientChallenge = generateClientChallenge();
    const imageMetadata = await this.getV3ImageMetadata(record);
    const codeMetadata = await this.getV3CodeMetadata(record, code);
    const inputMetadata = await this.getV3InputMedata(record);
    await this.createDORequest(record, imageMetadata, codeMetadata, inputMetadata);
    await this.findOrder(record);
    if (!record.requestedNode) {
      await this.approveOrder(record);
    }
    await this.waitforTaskToBeProcessed(record);
    await this.getOrderResult(record);
    return this.result != null;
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

  // Waits for `tx` to be mined and returns { receipt, result }, result being
  // the arguments of the protocolEvent it emitted. The receipt is polled by
  // utils.waitForReceipt: a reverted transaction ends the wait with an error,
  // a read the provider fails is retried.
  async waitForTransactionToBeProcessed(tx, protocolEvent) {
    this.dispatchECEvent(`TX:` + inspect(tx), ECLog.DEBUG);
    const txReceipt = await waitForReceipt(this.protocolContract.getProvider(), tx.hash, {
      iface: this.protocolContract.getContract().interface,
      onError: (e) => this.dispatchECEvent('Transaction not confirmed yet: ' + e.message, ECLog.WARNING),
    });
    this.dispatchECEvent(`RECEIPT:` + inspect(txReceipt), ECLog.DEBUG);
    const event = txReceipt.logs.find((log) => log.eventName === protocolEvent);
    if (!event) {
      throw new Error(`transaction ${txReceipt.hash} emitted no ${protocolEvent}`);
    }
    this.dispatchECEvent(`EVENTS:` + inspect(event.args), ECLog.DEBUG);
    return { receipt: txReceipt, result: event.args };
  }


  async approveOrder(record) {
    while (true) {
      try {
        this.dispatchECEvent(`Approving task ${record.orderId}`);

        const tx = await this.protocolContract.approveOrder(record.orderId);
        this.dispatchECEvent(`${tx.hash} is pending...`)
        await this.waitForTransactionToBeProcessed(tx, '_orderApprovedEV');
        this.dispatchECEvent(`Task ${record.orderId} approved successfully!`);
        break;
      }
      catch (e) {
        this.dispatchECEvent(`Failed to approve task ${record.orderId}: ${e.message}`,ECLog.WARNING);
        await delay(1000);
      }
    }
    while (true) {
      try {
        const order = await this.protocolContract.getOrder(record.orderId);
        record.node = order.dproc;
        break;
      }
      catch (e) {
        this.dispatchECEvent(`Failed to get nodeAddress for task ${record.orderId}: ${e.message}`,ECLog.WARNING);
        await delay(1000);
      }
    }
    return true;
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
    if (stored !== cid) throw new Error(`the storage named the challenge line ${stored}, not ${cid}`);
    this.dispatchECEvent(`Sealed challenge: ${cid}`);
    return `${VERSION}:${record.secureLock.imageHash}:${record.trustedZone.name}:${record.secureLock.compose}:${cid}:`;
  }

  // The payload string, v4:<CID>:<SHA-256 of the code>, the code sealed as a
  // payload (kind 0x02).
  async getV3CodeMetadata(record, code) {
    const scriptChecksum = sha256(code);
    record.codeCid = (await this._sealArtefact(record, code, KIND.payload)).cid;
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
    record.inputCid = (await this._sealArtefact(record, record.inputData, KIND.input)).cid;
    this.dispatchECEvent(`Sealed input: ${record.inputCid}`);
    return inputString({ cid: record.inputCid, checksum: inputChecksum });
  }


  createDORequest = async (record, imageMetadata, codeMetadata, inputMetadata) => {
    try {
      record.countBefore = Number(await this.protocolContract.getContract()._getOrdersCount());

      this.progress = ECEvent.SENDING;

      this.dispatchECEvent(`Submitting transaction for DO request`);
      // Metadata4 is the node the request is pinned to, the one the caller
      // asked for and empty for any node; the zero address there would pin it
      // to 0x0, which no node can place. A request resubmitted after an
      // operator fault is pinned the same way, not to the node that failed
      // the previous one. A run with V2 terms posts through addDORequestV2
      // (PoX 2.0), the legacy request otherwise.
      const tx = record.terms
        ? await this.protocolContract.addDORequestV2(
          imageMetadata,
          codeMetadata,
          inputMetadata,
          normalizeNodeAddress(record.requestedNode),
          record.resources,
          record.terms,
        )
        : await this.protocolContract.addDORequest(
          imageMetadata,
          codeMetadata,
          inputMetadata,
          normalizeNodeAddress(record.requestedNode),
          record.resources,
        );

      record.addHash = tx.hash;

      this.dispatchECEvent(`${record.addHash} is pending...`);

      const isProcessed = await this.waitForTransactionToBeProcessed(tx, '_addDORequestEV');
      this.dispatchECEvent(`${record.addHash} confirmed!`);

      const [, requestId] = isProcessed.result;
      record.doRequestId = requestId;

      this.dispatchECEvent(`Request ${record.doRequestId} was created successfully.`);
      // With the intake, the artefacts this request names (its challenge,
      // code and input dataset, if any) are delivered now that the request is
      // on chain.
      const artefacts = [record.challenge.cid, record.codeCid];
      if (record.inputCid) artefacts.push(record.inputCid);
      await record.storage.flushPending(record.doRequestId, artefacts);
      // An artefact the held cache carried is referenced on chain now.
      await record.storage.releaseHeld(artefacts);

      return true;
    } catch (e) {
      this.status = ECStatus.ERROR;
      this.dispatchECEvent(`Transaction failed: ${e.message}`);
      throw new Error(`Transaction failed: ${e.message}`);
    }
  }

  findOrder = async (record) => {
    this.progress = ECEvent.CREATED;
    this.dispatchECEvent(`Waiting for Ethernity CLOUD network... `);
    const protocolContract = this.protocolContract.getContract();
    const doReq = parseInt(record.doRequestId);

    // EVENT-FIRST: watch _orderPlacedEV(_orderNumber, _doRequestId,
    // _dpRequestId) and resolve within a few seconds of OUR request's order
    // being placed. The event has no indexed params, so we read all
    // placements and match the request id in the handler.
    let resolveFound;
    const viaEvent = new Promise((resolve) => { resolveFound = resolve; });
    const eventHandler = (orderNumber, doRequestId, _dpRequestId) => {
      if (parseInt(doRequestId) === doReq) {
        this.dispatchECEvent(`_orderPlacedEV: order ${orderNumber} for request ${doReq}`, ECLog.DEBUG);
        resolveFound(parseInt(orderNumber));
      }
    };
    const stopWatching = watchEvent(protocolContract, this.protocolContract.getProvider(), '_orderPlacedEV', eventHandler);

    // CATCH-UP: a log query over the recent past covers the race where the
    // placement fired before the listener attached -- no struct scanning. It
    // goes through queryFilterChunked, so no single eth_getLogs call spans
    // more than the 3000 blocks the Zeeve RPC of the LiteForge testnet allows.
    (async () => {
      try {
        const current = await this.protocolContract.getProvider().getBlockNumber();
        const filter = protocolContract.filters._orderPlacedEV();
        const logs = await queryFilterChunked(protocolContract, filter, Math.max(0, current - 300), current);
        for (const lg of logs) {
          if (parseInt(lg.args._doRequestId) === doReq) {
            this.dispatchECEvent(`_orderPlacedEV (catch-up): order ${lg.args._orderNumber} for request ${doReq}`, ECLog.DEBUG);
            resolveFound(parseInt(lg.args._orderNumber));
            return;
          }
        }
      } catch (e) {
        this.dispatchECEvent(`Catch-up log query failed: ${e.message}`, ECLog.DEBUG);
      }
    })();

    // POLL FALLBACK, grace-delayed: the struct scan only starts if the event
    // path has stayed silent past the grace window, so a healthy RPC resolves
    // purely on logs and the scan never runs.
    const POLL_GRACE_MS = 30000;
    let stopPolling = false;
    const viaPoll = (async () => {
      const graceEnd = Date.now() + POLL_GRACE_MS;
      while (!stopPolling && Date.now() < graceEnd) {
        await delay(500);
      }
      while (!stopPolling) {
        try {
          const ordersCount = Number(await protocolContract._getOrdersCount());
          this.dispatchECEvent(`Orders count: ${ordersCount}`, ECLog.DEBUG);
          for (let i = ordersCount - 1; i >= record.countBefore; i--) {
            if (stopPolling) return -1;
            const order = await protocolContract._getOrder(i);
            if (parseInt(order.doRequest) === doReq) {
              this.dispatchECEvent(`Found order ${i} for request ${doReq} (poll)`, ECLog.DEBUG);
              return i;
            }
          }
          await delay(2000);
        } catch (e) {
          this.dispatchECEvent(`Failed to find order: ` + e.message, ECLog.WARNING);
          await delay(2000);
        }
      }
      return -1;
    })();

    // DEADLINE: a request no node takes within orderWaitSeconds is cancelled
    // (cancelUnclaimedRequest), so its escrow does not stay locked behind an
    // order nobody approves.
    const waitSeconds = Number.isFinite(this.orderWaitSeconds) ? this.orderWaitSeconds : DEFAULT_ORDER_WAIT_SECONDS;
    let deadlineTimer;
    const viaDeadline = new Promise((resolve) => {
      deadlineTimer = setTimeout(() => resolve(ORDER_WAIT_TIMED_OUT), waitSeconds * 1000);
    });

    try {
      let orderId = await Promise.race([viaEvent, viaPoll, viaDeadline]);
      if (orderId === ORDER_WAIT_TIMED_OUT) {
        stopPolling = true;
        stopWatching();
        orderId = await this.cancelUnclaimedRequest(doReq, waitSeconds, record.countBefore);
      }
      record.orderId = orderId;
      record.order = await this.readOrder(record, orderId);
      this.progress = ECEvent.ORDER_PLACED;
      this.dispatchECEvent(`Connected! (order ${orderId}, request ${doReq})`);
      return true;
    } finally {
      clearTimeout(deadlineTimer);
      stopPolling = true;
      stopWatching();
    }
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

  // The DO request had no order after the wait: cancel it, which returns its
  // escrow, and fail the task with ECError.NO_NODE. The contract refuses the
  // cancel once a node has booked the request; the order that node placed is
  // then returned and the task goes on with it.
  async cancelUnclaimedRequest(doReq, waitSeconds, from = 0) {
    this.dispatchECEvent(`No node took request ${doReq} within ${waitSeconds} s; cancelling it`, ECLog.WARNING);
    let cancelError;
    try {
      const tx = await this.protocolContract.cancelDORequest(doReq);
      this.dispatchECEvent(`${tx.hash} is pending...`);
      const receipt = await waitForReceipt(this.protocolContract.getProvider(), tx.hash);
      if (receipt.status === 1) {
        this.dispatchECEvent(`Request ${doReq} cancelled; its escrow is returned`);
        const err = new Error(`No node took request ${doReq} within ${waitSeconds} s; the request was cancelled and its escrow returned`);
        err.code = ECError.NO_NODE;
        throw err;
      }
      cancelError = new Error(`cancel transaction ${tx.hash} failed`);
    } catch (e) {
      if (e.code === ECError.NO_NODE) throw e;
      cancelError = e;
    }
    const orderId = await this.orderForRequest(doReq, from);
    if (orderId >= 0) {
      this.dispatchECEvent(`Request ${doReq} was booked meanwhile (order ${orderId}); continuing with it`);
      return orderId;
    }
    throw new Error(`No node took request ${doReq} within ${waitSeconds} s and it could not be cancelled: ${cancelError.shortMessage || cancelError.message}`);
  }

  // The order placed on a DO request, or -1, scanning the orders from `from`,
  // the count read before the request was created.
  async orderForRequest(doReq, from = 0) {
    const protocolContract = this.protocolContract.getContract();
    const count = Number(await protocolContract._getOrdersCount());
    for (let i = count - 1; i >= Math.max(0, from); i--) {
      const order = await protocolContract._getOrder(i);
      if (parseInt(order.doRequest) === doReq) return i;
    }
    return -1;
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
      // the order's head with the transaction's target and signer and the
      // body's SHA-256. A result that fails is refused as a failed signer
      // check is.
      const tagWhy = await v6tCheck(transactionResult.result, await proofKey(secrets.challenge), {
        chainId: record.chainId,
        pox: transactionResult.to,
        orderId: record.orderId,
        taskWallet: transactionResult.from
      });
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

  // The CID and digest (SHA-256 of the stored bytes) of an artefact sealed to
  // the trustedzone's suite-2 key as an envelope of `kind` (a payload or an
  // input bound to the request's account, chain, PoX and challenge; a session
  // input naming `orderId`), through the storage of `record`'s request. An
  // artefact the intake does not take (ipfs.INTAKE_MAX_BYTES) is held in the
  // runner's held cache under heldKey, reported as a warning event and thrown
  // as ipfs.StorageLimitError before any transaction names it; once an IPFS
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
    const storage = new ipfsClient.Storage();
    storage.initialize(ipfsAddress, protocol, port, token);
    this.storage = storage;
    const outcome = await storage.uploadHeld();
    for (const cid of outcome.uploaded) this.dispatchECEvent(`Held blob ${cid} uploaded to the IPFS endpoint`);
    for (const [cid, reason] of Object.entries(outcome.failed)) {
      this.dispatchECEvent(`Held blob ${cid} was not taken by the IPFS endpoint: ${reason}`, 2);
    }
    return outcome;
  }

  // Upload through the bootnode's payload intake and read through its public
  // API: artefact CIDs are computed locally and the bytes are delivered once
  // the DO request is on chain. Routed by the network descriptor's
  // agentNetwork, which only the networks the intake serves carry.
  initializePublicIntake(baseUrl = ipfsClient.PUBLIC_INTAKE) {
    const network = this.networkConfig && this.networkConfig.agentNetwork;
    if (!network) {
      throw new Error('initializePublicIntake: this network has no payload intake route');
    }
    const storage = new ipfsClient.Storage();
    storage.initializeIntake(network, baseUrl);
    this.storage = storage;
  }

  // The storage a run uses when the application configured none before run():
  // the bootnode's payload intake, routed by the network descriptor's agent
  // network name, which only the networks the intake serves carry (enums.js
  // ECNetworkConfig). On every other network the run is refused here, before
  // any transaction, until the storage is configured: the application's own
  // Kubo RPC API, or the public API with its writer token (its add is closed
  // without one). An initializeStorage() or initializePublicIntake() call
  // before run() takes precedence. Called once the network context is
  // resolved, which the intake's network name needs.
  initializeDefaultStorage() {
    if (this.storage) return;
    const cfg = this.networkConfig;
    if (!(cfg && cfg.agentNetwork)) {
      const network = cfg ? cfg.name : 'This network';
      throw new Error(
        `${network} has no payload intake route: configure the storage before submitting a task, with ` +
          "initializeStorage('http://127.0.0.1:5001') for your own Kubo RPC API, or " +
          `initializeStorage('${ipfsClient.PUBLIC_INTAKE}', undefined, undefined, token) for the public API ` +
          'with your writer token.'
      );
    }
    this.initializePublicIntake();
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
    // as ___etny_data_set___ (ecld.input). options.v2: the V2 terms of the
    // request (v2TermsOf); the request is then posted through the PoX 2.0's
    // addDORequestV2 and the token allowance raised to its exact escrow.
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
   * sendInput / pollOutputs / close. options.v2 posts the request with V2
   * terms (v2TermsOf) as run() does.
   */
  async runSession(resources, secureLockEnclave, code, nodeAddress = '', trustedZoneEnclave = null, options = {}) {
    if (this.localMode) throw new Error('Sessions are not available in LOCAL mode');
    const previous = this._runQueue || Promise.resolve();
    let release;
    this._runQueue = new Promise((r) => { release = r; });
    await previous.catch(() => {});
    this._runInFlight = true;
    try {
      const record = await this._submission(resources, secureLockEnclave, nodeAddress, trustedZoneEnclave, options, true);
      await this.verifyProtocol(record);
      await this.readImages(record);
      await this.checkTerms(record);
      record.clientChallenge = generateClientChallenge();
      const imageMetadata = await this.getV3ImageMetadata(record);
      const codeMetadata = await this.getV3CodeMetadata(record, code);
      const inputMetadata = await this.getV3InputMedata(record);
      await this.createDORequest(record, imageMetadata, codeMetadata, inputMetadata);
      await this.findOrder(record);
      if (!record.requestedNode) {
        await this.approveOrder(record);
      }
      this.dispatchECEvent(`Session order ${record.orderId} is processing`);
      return await EthernityCloudSession.create(this, record);
    } catch (error) {
      this.handleError(error);
    } finally {
      this._runInFlight = false;
      release();
    }
  }

  /**
   * Reattach to a running session order: seq resumes from the on-chain rows;
   * the request's challenge and result key come from the result key store,
   * found by the challenge CID of the order's image string (field 4). Pass
   * secureLockEnclave to also read the images' key sets so sendInput works
   * from this fresh process; without it the handle is receive/close-only.
   */
  async attachSession(orderId, secureLockEnclave = null) {
    await this.resolveNetworkContext();
    this.initializeDefaultStorage();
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
  // the record their request starts from: the settings (refused before
  // anything is read), the network, the storage, the trustedzone, the node
  // asked for and the wallet's connection.
  async _submission(resources, secureLockEnclave, nodeAddress, trustedZoneEnclave, options, session) {
    const settings = settingsOf(resources, options, session);
    // Disambiguate the shared word of the IoTeX and the LitVM testnets from
    // the live provider before any contract call depends on the PoX address.
    await this.resolveNetworkContext();
    this.pox.requireDeployment();
    this.initializeDefaultStorage();
    const trustedZone = this.selectTrustedZone(trustedZoneEnclave);
    this.secureLockEnclave = secureLockEnclave;
    await this.connect();
    return this.newRecord({ resources, settings, secureLock: secureLockEnclave, trustedZone, node: normalizeNodeAddress(nodeAddress), inputData: options.inputData || null, session });
  }

  async _runExclusive(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options) {
    try {
      // Operator-side failures are resubmitted as a new DO request up to
      // maxRetries times; failures caused by the submitted code never retry.
      this.maxTaskRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 2;
      this.taskRetryDelayMs = Number.isInteger(options.retryDelayMs) ? options.retryDelayMs : 30000;
      this.orderWaitSeconds = Number.isFinite(options.orderWaitSeconds) ? options.orderWaitSeconds : DEFAULT_ORDER_WAIT_SECONDS;
      const record = await this._submission(resources, secureLockEnclave, nodeAddress, trustedZoneEnclave, options, false);
      await this.processTask(code, {
        resources, settings: record.settings, secureLock: secureLockEnclave, trustedZone: record.trustedZone.name,
        node: record.requestedNode, inputData: record.inputData, session: false
      });
    } catch (error) {
      this.handleError(error);
    }
  }

}

export default EthernityCloudRunner;
