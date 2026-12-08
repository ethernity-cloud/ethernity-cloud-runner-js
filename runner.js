import { ethers } from 'ethers';
import * as ipfsClient from './ipfs.js';
import {
  delay,
  formatDate,
  generateClientChallenge,
  generateWallet,
  isAddress,
  isNullOrEmpty,
  normalizeNodeAddress,
  parseTransactionBytes,
  providerMessage,
  queryFilterChunked,
  READ_ATTEMPTS,
  READ_RETRY_MS,
  retryRead,
  waitForReceipt
} from './utils.js';
import { decryptWithPrivateKey, encryptWithCertificate, sha256 } from './crypto.js';
import { resolveWalletContext } from './walletContext.js';
import EtnyContract from './contract/operation/etnyContract.js';
import EcldContract from './contract/operation/ecldContract.js';
import ImageRegistryContract from './contract/operation/imageRegistryContract.js';
import ESRContract from './contract/operation/esrContract.js';
import { StateCache, parseResultEnvelope } from './stateCache.js';
import { EthernityCloudSession } from './session.js';
import contractBloxberg from './contract/abi/etnyAbi.js';
import protocolContractPolygon from './contract/abi/polygonProtocolAbi.js';
import {
  ECEvent,
  ECStatus,
  ECLog,
  ECOrderTaskStatus,
  ZERO_CHECKSUM,
  ECAddress,
  ECError,
  ECNetworkByChainId,
  ECRunner,
  ECPox10TestnetConfig,
  UNSAFE_NETWORK_SUFFIX,
  UNSAFE_TRUSTEDZONE_SUFFIX,
  baseNetworkType,
  hasSeparateProtocol,
  isPox10Testnet,
  networkTypeOf,
  pox10ZoneNetwork,
  resolveNetworkConfig,
  trustedZonesOf,
  taskStatusName,
  isOperatorFaultCode
} from './enums.js';
import PolygonProtocolContract from './contract/operation/polygonProtocolContract.js';
import BloxbergProtocolContract from './contract/operation/bloxbergProtocolContract.js';
import { requestEscrow } from './contract/operation/requestTerms.js';
import { drawTokenFaucet } from './contract/operation/tokenFaucet.js';
import { Buffer } from 'buffer';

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

// The V2 terms of a run, options.v2 of run() and runSession(), as bigints:
// maxPricePerCuHourWei (the most paid per CU-hour, token weis), maxGflops (the
// largest node paid for, in GFLOPS, one CU being 100 GFLOPS; 0 for any node),
// relaysPerHour and gasLevel (1e18 fixed) of the chain fee, and escrowWei, the
// escrow the PoX 2.0 pulls at addDORequestV2 (the work, maxPricePerCuHourWei x
// maxGflops / 100 x the duration's hours, with the pricing's gflopsMaxDefault
// for maxGflops 0, plus the publishers' and the network's fees on it, plus the
// chain fee), which the run approves on the token before the request. Each
// field is a bigint, a string of decimal digits (surrounding whitespace
// allowed) or a safe integer; the empty string, a boolean and a hex string are
// refused. Null when `v2` is not given.
export const V2_TERM_FIELDS = ['maxPricePerCuHourWei', 'maxGflops', 'relaysPerHour', 'gasLevel', 'escrowWei'];
export const v2TermsOf = (v2) => {
  if (v2 === undefined || v2 === null) return null;
  if (typeof v2 !== 'object') throw new TypeError('options.v2 must be an object with the V2 terms');
  const terms = {};
  for (const field of V2_TERM_FIELDS) {
    const value = v2[field];
    let parsed;
    if (typeof value === 'bigint') {
      parsed = value;
    } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
      parsed = BigInt(value.trim());
    } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
      parsed = BigInt(value);
    } else {
      throw new TypeError(`options.v2.${field} must be an integer (a bigint, a decimal string or a safe integer)`);
    }
    if (parsed < 0n) throw new TypeError(`options.v2.${field} must not be negative`);
    terms[field] = parsed;
  }
  if (terms.maxPricePerCuHourWei === 0n) throw new TypeError('options.v2.maxPricePerCuHourWei must be above 0');
  if (terms.escrowWei === 0n) throw new TypeError('options.v2.escrowWei must be above 0');
  return terms;
};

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
    // Optional disambiguator for the ECLD-family testnets (IoTeX / Sepolia /
    // LitVM) that share a token address. When omitted, it is resolved from the
    // wallet provider's chainId in resolveNetworkContext() before the run.
    this.chainId = chainId;
    // Resolve the wallet once (raw privateKey / injected signer / provider, or
    // MetaMask via window.ethereum when no options are given) and share it with
    // every contract so they all talk to the same chain and wallet. We do NOT
    // retain the raw walletOptions on the instance so the private key isn't
    // exposed as an extra, easily-serialisable field on the runner.
    this.walletContext = resolveWalletContext(networkAddress, walletOptions || {});
    this.initializeContracts();
    this.resetState();
    // An explicit encryption public key (or one derived from a raw private key)
    // lets us skip the MetaMask-only eth_getEncryptionPublicKey call.
    if (this.walletContext.encryptionPublicKey) {
      this.publicKey = this.walletContext.encryptionPublicKey;
    }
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

  initializeContracts() {
    const wc = this.walletContext;
    const cfg = resolveNetworkConfig(this.networkAddress, this.chainId);
    if (!cfg) {
      throw new Error('Invalid network address');
    }
    this.networkConfig = cfg;
    // The token the task is paid with: ETNY on the bloxberg family, ECLD on
    // Polygon mainnet/Amoy and the IoTeX / Sepolia / LitVM testnets, named in
    // its messages by the descriptor's tokenName.
    this.tokenContract = cfg.family === 'bloxberg'
      ? new EtnyContract(this.networkAddress, wc, cfg.tokenName)
      : new EcldContract(this.networkAddress, wc, cfg.tokenName);
    // For the shared-token testnets the PoX address isn't known until a
    // chainId is read (resolveNetworkContext); build the protocol contract
    // now only when we already have the address.
    if (cfg.protocolAddress) {
      this.initializeProtocolContract(cfg);
    }
  }

  // The PoX contract of the descriptor and the ABI its result transaction is
  // decoded with. A PoX apart from the token (hasSeparateProtocol: the ecld
  // family, the bloxberg testnet) is an EthernityImplementationV2 at the
  // protocol address, read with the V2 ABI; where the protocol address is the
  // token address (bloxberg mainnet and the bloxberg testnet's PoX 1.0
  // network) the PoX is the token's own proxy, read with the legacy ABI.
  initializeProtocolContract(cfg) {
    const wc = this.walletContext;
    if (hasSeparateProtocol(cfg, this.networkAddress)) {
      this.protocolContract = new PolygonProtocolContract(cfg.protocolAddress, wc);
      this.protocolAbi = protocolContractPolygon.abi;
    } else {
      this.protocolContract = new BloxbergProtocolContract(this.networkAddress, wc);
      this.protocolAbi = contractBloxberg.abi;
    }
  }

  /**
   * Finalise the network descriptor once a provider is available. The ECLD
   * testnets IoTeX / Sepolia / LitVM share a token address, so when no chainId
   * hint was passed to the constructor we read it from the provider and rebuild
   * the protocol contract against the correct PoX address. No-op for networks
   * that were already unambiguously resolved by token address. The network
   * type setNetwork() named is part of the resolution, so a runner
   * setNetwork() put on a PoX 1.0 testnet network stays on it. A runner on a
   * PoX 1.0 testnet network whose wallet is on another chain than the
   * network's (ECNetworkByChainId) is refused here, with both chain ids.
   */
  async resolveNetworkContext() {
    const provisional = this.networkConfig && this.networkConfig.provisional;
    const provider = this.walletContext && this.walletContext.provider;
    if (!provider || !provider.getNetwork) {
      // Nothing to read the chainId from. If the config is already complete
      // (bloxberg / polygon / an explicit chainId), we're fine; otherwise the
      // shared-token testnet cannot be resolved.
      if (provisional) {
        throw new Error(
          'This network shares a token address with other ECLD testnets. Pass the chainId to the EthernityCloudRunner constructor, or supply a { provider } / { rpcUrl } so it can be detected.'
        );
      }
      return;
    }
    let chainId;
    try {
      const net = await provider.getNetwork();
      chainId = net && Number(net.chainId);
    } catch (e) {
      if (provisional) throw e;
      return; // fall back to whatever initializeContracts() resolved
    }
    if (!chainId) {
      if (provisional) throw new Error('Unable to detect chainId to resolve the ECLD testnet.');
      return;
    }
    const current = this.networkConfig;
    if (isPox10Testnet(current)) {
      const expected = ECNetworkByChainId[current.networkKey][current.networkType];
      if (chainId !== expected) {
        throw new Error(
          `${current.networkKey} ${current.networkType} is on chain ${expected} and the wallet is on chain ${chainId}: ` +
          `switch the wallet to chain ${expected}`);
      }
    }
    const cfg = resolveNetworkConfig(this.networkAddress, chainId, this.networkType);
    if (!cfg || cfg.provisional) {
      if (provisional) throw new Error(`Unsupported chainId ${chainId} for this token address.`);
      return;
    }
    this.chainId = chainId;
    // Build/rebuild the protocol contract when we just learned the PoX address
    // (shared-token testnet) or it changed from what the constructor resolved.
    if (!this.protocolContract || cfg.protocolAddress !== this.networkConfig.protocolAddress) {
      this.initializeProtocolContract(cfg);
    }
    this.networkConfig = cfg;
  }

  resetState() {
    this.nodeAddress = '';
    this.requestedNodeAddress = '';
    this.challengeHash = '';
    this.challengeIPFSHash = '';
    this.publicKey = '';
    this.orderId = -1;
    this.order = null;
    this.ordersOffset = -1;
    this.doHash = null;
    this.doRequest = -1;
    this.scriptHash = '';
    this.fileSetHash = '';
    this.inputData = null;
    this.resultTaskCode = null;
    this.resultTaskCodeName = null;
    this.taskHasBeenPickedForApproval = false;
    this.getResultFromOrderRepeats = 1;
    this.orderDeadline = undefined;
    this.resultDeadline = undefined;
    this.secureLockEnclave = null;
    this.trustedZoneImage = null;
    this.runTrustedZoneImage = null;
    this.resources = null;
    this.enclaveImageIPFSHash = '';
    this.enclavePublicKey = '';
    this.enclaveDockerComposeIPFSHash = '';
    this.enclaveDetailsNetwork = null;
    this.enclaveDetailsTrustedZone = null;
    this.enclaveDetailsSecureLock = null;
    // The trustedzone of the runner's last enclave details read on each
    // network: network descriptor -> trustedzone.
    this.enclaveDetailsTrustedZones = new Map();
    // The certificate each image registry answered at the runner's last read
    // of a trustedzone: network descriptor -> (trustedzone -> certificate).
    this.trustedZoneCertificates = new Map();
    this.requestedNodeNetwork = null;
    this.imageRegistryContract = null;
    this.status = ECStatus.DEFAULT;
    this.progress = ECEvent.INIT;
    this.lastError = null;
    this.log = [];
    this.result = null;
    this.logLevel = ECLog.INFO;
    this.running = false;
    this.network = "Bloxberg_Testnet";
    this.v2Terms = null;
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


  // The wallet's token balance against the request's escrow: a V2 request's
  // escrowWei, or a legacy request's taskPrice x validators x duration tokens
  // (requestEscrow), the amount the PoX pulls or requires the balance to
  // cover. The wallet's address is resolved once, before the read: a browser
  // wallet whose account is not connected yet is asked for it here, and a
  // refused request is thrown as it is, asked no second time. The balance is
  // then read up to READ_ATTEMPTS times (utils.retryRead), each failed try a
  // WARNING event; when every try fails the last try's error, which names
  // the token, the wallet and the provider's message
  // (tokenBalance.readTokenBalance), is thrown as it is: a wallet whose
  // balance cannot be read is never reported as empty.
  //
  // On a network whose descriptor carries faucet (the PoX 1.0 testnet
  // networks) a wallet read short of the escrow is funded or told how it is:
  // where the token has a faucet that serves the wallet (faucetServes) the
  // runner draws it (drawFaucet), reads the balance again and judges that
  // read; a wallet still short, and a wallet short on a token without a
  // faucet, is refused with the amount it lacks and where the token comes
  // from (fundingNote). The read after a draw is repeated, up to
  // READ_ATTEMPTS times READ_RETRY_MS apart, while it answers the balance the
  // draw was made at: a replica of a load-balanced RPC answers it until it
  // has the draw's block. No faucet is drawn on a read that failed, nor on
  // any other network.
  async checkWalletBalance() {
    this.dispatchECEvent('Checking wallet balance....');
    const wallet = await this.tokenContract.getSigner().getAddress();
    const readBalance = () => retryRead(() => this.tokenContract.getBalance(wallet), {
      onError: (error, attempt) =>
        this.dispatchECEvent(`Wallet balance read failed (try ${attempt} of ${READ_ATTEMPTS}), retrying: ${error.message}`, ECLog.WARNING)
    });
    let balance = await readBalance();
    if (this.shortOfEscrow(balance) && this.faucetServes(balance)) {
      const before = balance;
      await this.drawFaucet(before);
      for (let attempt = 1; ; attempt += 1) {
        balance = await readBalance();
        if (balance !== before || attempt >= READ_ATTEMPTS) break;
        await delay(READ_RETRY_MS);
      }
    }
    if (!this.shortOfEscrow(balance)) return;
    if (this.v2Terms) {
      throw new Error(`Insufficient wallet balance (${balance} tokens for an escrow of ${ethers.formatEther(this.v2Terms.escrowWei)})`);
    }
    throw new Error(`Insufficient wallet balance (${balance}/${requestEscrow(this.resources)})${this.fundingNote(wallet, balance)}`);
  }

  // Whether `balance`, the wallet's balance in tokens as getBalance reads it,
  // is short of the request's escrow. A V2 request's escrow is a wei figure,
  // compared in wei; a legacy request's is whole tokens, compared with the
  // balance's whole tokens.
  shortOfEscrow(balance) {
    if (this.v2Terms) return ethers.parseEther(String(balance)) < this.v2Terms.escrowWei;
    return parseInt(balance, 10) < requestEscrow(this.resources);
  }

  // Whether the network's token has a faucet that mints to a wallet holding
  // `balance` tokens: the descriptor's faucet names one and the balance is
  // below its threshold.
  faucetServes(balance) {
    const faucet = this.networkConfig && this.networkConfig.faucet;
    return Boolean(faucet) && ethers.parseEther(String(balance)) < ethers.parseEther(String(faucet.below));
  }

  // Draws the faucet of the network's token for the run's wallet, which holds
  // `balance` tokens, and returns once the transaction is mined
  // (tokenFaucet.drawTokenFaucet), reporting the draw as events.
  async drawFaucet(balance) {
    const { tokenName, faucet } = this.networkConfig;
    this.dispatchECEvent(
      `The wallet holds ${balance} ${tokenName}: drawing the ${tokenName} faucet (${faucet.amount} ${tokenName} to a wallet holding less than ${faucet.below})...`
    );
    const hash = await drawTokenFaucet(
      this.tokenContract.contractAddress(),
      this.tokenContract.getSigner(),
      this.tokenContract.getProvider(),
      (sent) => this.dispatchECEvent(`${sent} is pending...`)
    );
    this.dispatchECEvent(`Faucet drawn (${hash}).`);
  }

  // What an "Insufficient wallet balance" error adds on a network whose
  // descriptor carries faucet: the amount `wallet`, holding `balance` tokens,
  // lacks for the request's escrow, and where the token comes from. Empty on
  // every other network. Such a network takes legacy requests alone
  // (selectRequestTerms), so the escrow is requestEscrow's.
  fundingNote(wallet, balance) {
    const cfg = this.networkConfig;
    if (!cfg || cfg.faucet === undefined) return '';
    const escrowWei = ethers.parseEther(String(requestEscrow(this.resources)));
    const lacking = ethers.formatEther(escrowWei - ethers.parseEther(String(balance)));
    return `: ${wallet} lacks ${lacking} ${cfg.tokenName}. ${this.tokenSource()}`;
  }

  // Where the token of a network whose descriptor carries faucet comes from:
  // its faucet and the wallets it serves, or, for a token without one, a
  // transfer from the owner of the network's contracts.
  tokenSource() {
    const { tokenName, faucet, networkKey } = this.networkConfig;
    return faucet
      ? `The ${tokenName} faucet mints ${faucet.amount} ${tokenName} to a wallet holding less than ${faucet.below}, and to no other.`
      : `${tokenName} has no faucet: a wallet receives it by a transfer from the owner of the ${networkKey} ${networkTypeOf(this.networkConfig)} contracts.`;
  }

  // The request terms of this run: the V2 terms of options.v2 (v2TermsOf),
  // or null for a legacy request. V2 terms need a PoX apart from the token
  // (hasSeparateProtocol), the EthernityImplementationV2 whose ABI carries
  // addDORequestV2. A PoX 1.0 testnet network takes none: its PoX is a copy
  // of a mainnet's PoX 1.0, apart from its token or not. Called once the
  // network context is resolved, before the balance read and any
  // transaction.
  selectRequestTerms(v2) {
    const terms = v2TermsOf(v2);
    const cfg = this.networkConfig;
    if (terms && isPox10Testnet(cfg)) {
      throw new Error(`options.v2: ${cfg.networkKey} ${cfg.networkType} is a PoX 1.0 network, whose PoX takes no V2 request`);
    }
    if (terms && !hasSeparateProtocol(this.networkConfig, this.networkAddress)) {
      throw new Error("options.v2: this network's PoX is the token's own proxy and takes no V2 request");
    }
    this.v2Terms = terms;
  }

  // The out-of-service message of this run's protocol contract, or null. A
  // protocol contract class with storageAdmission (PolygonProtocolContract)
  // answers the storage the contract names and whether that storage lists
  // the contract as an allowed caller. The storage refuses every call, reads
  // included, made through a contract it does not list, and its owner takes
  // a contract off the list when another one replaces it: the message names
  // the contract and the storage and advises the release that carries the
  // network's current contract. Null when the storage lists the contract,
  // when its answer cannot be read, and for a class without storageAdmission
  // (BloxbergProtocolContract, the token's own proxy). The one diagnosis of
  // a read the protocol contract fails, which verifyProtocol and
  // nodeCheckFailure share.
  async outOfServiceMessage() {
    const protocol = this.protocolContract;
    const admission = typeof protocol.storageAdmission === 'function' ? await protocol.storageAdmission() : null;
    if (!admission || admission.admitted !== false) return null;
    const address = await protocol.getContract().getAddress();
    return `The protocol contract ${address} is out of service: its storage ${admission.storage} does not list it as an allowed caller, so every call through it is refused. That is the state of a contract another one has replaced: upgrade @ethernity-cloud/runner to a release that carries the network's current contract.`;
  }

  // The protocol check of a run, made before anything is sent: the PoX's
  // _getOrdersCount, a read every PoX generation carries, which a PoX apart
  // from the token (PolygonProtocolContract) answers from the storage it
  // names. A read that answers lets the run go on. A read that fails
  // on a contract its storage does not list (outOfServiceMessage) throws
  // that message at once, with no other try: the run ends before
  // checkAllowance sends an approval for that contract. Any other failure is
  // taken as possibly transient, as checkWalletBalance takes a failed
  // balance read: the read is tried up to READ_ATTEMPTS times, READ_RETRY_MS
  // apart (utils.retryRead), each failed try before the last a WARNING
  // event, and when every try fails the error names the contract and the
  // provider's message (utils.providerMessage). Both errors carry the failed
  // read's error as their cause.
  async verifyProtocol() {
    this.dispatchECEvent('Checking the protocol contract...');
    const contract = this.protocolContract.getContract();
    // One try, as retryRead takes it: null when the order count is read; the
    // out-of-service Error when the read fails on a contract its storage
    // does not list, an answer that ends the tries; any other failure is
    // thrown, to be tried again.
    const read = async () => {
      try {
        await contract._getOrdersCount();
        return null;
      } catch (error) {
        const message = await this.outOfServiceMessage();
        if (!message) throw error;
        return new Error(message, { cause: error });
      }
    };
    let outOfService;
    try {
      outOfService = await retryRead(read, {
        onError: (error, attempt) =>
          this.dispatchECEvent(`Protocol contract read failed (try ${attempt} of ${READ_ATTEMPTS}), retrying: ${providerMessage(error)}`, ECLog.WARNING)
      });
    } catch (error) {
      throw new Error(
        `The protocol contract ${await contract.getAddress()} did not answer the read of its order count (${providerMessage(error)}).`,
        { cause: error }
      );
    }
    if (outOfService) throw outOfService;
  }

  async verifyNodeAddress(nodeAddress) {
    this.dispatchECEvent('Verifying node address...');
    const node = normalizeNodeAddress(nodeAddress);
    if (!await this.isNodeOperatorAddress(node)) {
      throw new Error('Invalid node operator address');
    }
    // The node the caller asked for, '' for any: every DO request of this
    // run, a resubmission included, is pinned to it. nodeAddress is the node
    // of the current order, set from the order once it is approved.
    // requestedNodeNetwork is the network descriptor the node was verified
    // on.
    this.requestedNodeAddress = node;
    this.requestedNodeNetwork = this.networkConfig;
    this.nodeAddress = node;
  }

  // Binds the image registry of the network in effect and reads the enclave
  // details of `secureLockEnclave` from it (getEnclaveDetails, whose answer
  // this returns). A registry that does not answer leaves the runner with
  // the details it holds, which a request of the same network goes on with
  // when they were read for the trustedzone and the securelock in effect
  // (requestEnclaveDetails, esrRead). Details read on another network
  // descriptor (a runner setNetwork() moved between Polygon Amoy's two
  // networks, a wallet that changed chain on a token several networks
  // share) are never used: the call throws, before the allowance step and
  // the request. On a network whose token has a faucet, the balance check
  // that precedes this call in run() and runSession() may have drawn it.
  async initializeImageRegistry(secureLockEnclave) {
    this.dispatchECEvent('Checking image registry...');
    this.secureLockEnclave = secureLockEnclave;
    // Resolve the Image Registry address from the network descriptor so the
    // ECLD-family networks (Amoy/IoTeX/Sepolia/LitVM) hit their own registry
    // rather than falling through the legacy 2-network switch. Bloxberg keeps
    // the same address for pynithy/nodenithy, so PYNITHY is a safe default.
    const registryAddress =
      (this.networkConfig && this.networkConfig.imageRegistry &&
        this.networkConfig.imageRegistry.PYNITHY) || undefined;
    this.imageRegistryContract = new ImageRegistryContract(
      this.networkAddress,
      this.resolveTrustedZoneImage(),
      this.walletContext,
      registryAddress
    );
    const answered = await this.getEnclaveDetails();
    const held = this.enclaveDetailsNetwork;
    if (!answered && held && held !== this.networkConfig) {
      const cfg = this.networkConfig;
      throw new Error(
        `The image registry of ${cfg.networkKey} ${networkTypeOf(cfg)} did not answer the enclave details of ${secureLockEnclave} ` +
        `with the trustedzone ${this.resolveTrustedZoneImage()}, and the details the runner holds were read on ` +
        `${held.networkKey} ${networkTypeOf(held)}: no request is made with the enclave details of another network`);
    }
    return answered;
  }

  // Whether the enclave details the runner holds were read from the image
  // registry of the network in effect for the trustedzone and the securelock
  // in effect.
  enclaveDetailsInEffect() {
    return this.enclaveDetailsNetwork === this.networkConfig &&
      this.enclaveDetailsTrustedZone === this.resolveTrustedZoneImage() &&
      this.enclaveDetailsSecureLock === this.secureLockEnclave;
  }

  // The refusal of a request whose image registry answered the enclave
  // details on a network, or for a trustedzone, that is not the one in
  // effect once the read has ended: a network context resolved while the
  // registry answered (listSessions takes no turn, and a wallet that changed
  // chain resolves to that chain's network) puts the runner on another
  // network, whose PoX the request would go to. `operation` is the name
  // the message starts with ('esrRead'), none for a run or a session start.
  enclaveDetailsReadElsewhere(operation = '') {
    const held = this.enclaveDetailsNetwork;
    const cfg = this.networkConfig;
    const sentence = `image registry of ${held.networkKey} ${networkTypeOf(held)} answered the enclave details of ${this.enclaveDetailsSecureLock} ` +
      `with the trustedzone ${this.enclaveDetailsTrustedZone}, and the network in effect is now ${cfg.networkKey} ${networkTypeOf(cfg)} ` +
      `with the trustedzone ${this.resolveTrustedZoneImage()}: no request is made with the enclave details of another network`;
    return operation ? `${operation}: the ${sentence}` : `The ${sentence}`;
  }

  // The enclave details the request of a run or a session start is made
  // with: the ones the runner holds once the image registry of the network
  // in effect has been read (initializeImageRegistry, which throws for
  // details read on another network when it does not answer), when they
  // were read on the network in effect for the trustedzone and the
  // securelock in effect (enclaveDetailsInEffect), whether the registry
  // answered or not. Otherwise the call throws, before the allowance step
  // and the request: details the registry answered before the network in
  // effect changed are the other network's (enclaveDetailsReadElsewhere);
  // details read for another trustedzone of the network (its -unsafe twin's,
  // the other service type's) carry that trustedzone's certificate, which
  // the trustedzone the request names cannot decrypt with; details read for
  // another securelock name that securelock's image.
  async requestEnclaveDetails(secureLockEnclave) {
    const answered = await this.initializeImageRegistry(secureLockEnclave);
    if (this.enclaveDetailsInEffect()) return;
    if (answered) throw new Error(this.enclaveDetailsReadElsewhere());
    const cfg = this.networkConfig;
    throw new Error(
      `The image registry of ${cfg.networkKey} ${networkTypeOf(cfg)} did not answer the enclave details of ${secureLockEnclave} ` +
      `with the trustedzone ${this.resolveTrustedZoneImage()}, and the runner holds none read for them`);
  }

  async initializeWeb3Connection() {
    await this.tokenContract.initialize();
    if (!await this.handleWeb3Connection()) {
      throw new Error('Unable to connect to Web3');
    }
  }

  async checkAllowance() {
    // A PoX apart from the token (hasSeparateProtocol: the ecld family, the
    // bloxberg testnet) pulls the DO request's escrow from the wallet with
    // transferFrom, so the wallet's allowance for it on the token is raised
    // to the escrow first when it is below it. Bloxberg mainnet's PoX, and
    // that of the bloxberg testnet's PoX 1.0 network, is the token's own
    // proxy and takes the escrow in the request itself.
    if (!hasSeparateProtocol(this.networkConfig, this.networkAddress)) return;
    this.dispatchECEvent('Checking allowance on the current wallet...');
    // The escrow is the exact amount the PoX pulls: a V2 request's escrowWei
    // at addDORequestV2, a legacy request's taskPrice x validators x duration
    // tokens at _addDORequest (requestEscrow). The step is the same code on
    // every network that takes it (tokenAllowance.checkAndSetAllowance),
    // reporting through the events.
    const escrow = this.v2Terms ? ethers.formatEther(this.v2Terms.escrowWei) : String(requestEscrow(this.resources));
    const covered = await this.tokenContract.checkAndSetAllowance(
      this.networkConfig.protocolAddress,
      escrow,
      (message) => this.dispatchECEvent(message)
    );
    if (!covered) {
      throw new Error('Allowance approval failed');
    }
    this.dispatchECEvent('Allowance check completed.');
  }

  async processTask(code) {
    // Failures caused by the submitted code are final results and are never
    // retried. Failures attributable to the node operator (order timeout,
    // unusable operator output, an OPERATOR_FAULT_CODES task code) are retried
    // by submitting a NEW DO request: the contract flips a DO request to
    // BOOKED at first order placement with no reset path, so the request
    // itself cannot be reused; the failed order's escrow is refunded by the
    // validator.
    const maxRetries = Number.isInteger(this.maxTaskRetries) ? this.maxTaskRetries : 2;
    const retryDelayMs = Number.isInteger(this.taskRetryDelayMs) ? this.taskRetryDelayMs : 30000;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.processTaskAttempt(code);
      } catch (e) {
        if (!e.operatorFault || attempt >= maxRetries) throw e;
        this.dispatchECEvent(
          `Operator-side failure: ${e.message}. Resubmitting as a new request (retry ${attempt + 1}/${maxRetries})...`,
          ECLog.WARNING
        );
        await this.cleanup();
        // The PoX pulled the failed request's escrow, the whole allowance
        // checkAllowance set, so the resubmission raises it to the escrow
        // again.
        await this.checkAllowance();
        await delay(retryDelayMs);
      }
    }
  }

  // The image, code and input metadata of the DO request for `code` and the
  // challenge in this.challengeHash, its artefacts sealed and stored
  // (getV3ImageMetadata, getV3CodeMetadata, getV3InputMedata). When one of the
  // three fails (a wallet that gives no encryption key, an artefact the
  // storage refuses), the artefacts the request has sealed so far and queued
  // for an intake are forgotten: no request is made that would deliver them.
  // The three fields hold the CIDs of this request's artefacts, or those of
  // an earlier request of the runner, which are queued no more.
  async requestMetadata(code) {
    try {
      const imageMetadata = await this.getV3ImageMetadata(this.challengeHash);
      const codeMetadata = await this.getV3CodeMetadata(code);
      const inputMetadata = await this.getV3InputMedata();
      return [imageMetadata, codeMetadata, inputMetadata];
    } catch (error) {
      ipfsClient.discardPending([this.challengeIPFSHash, this.scriptHash, this.fileSetHash]);
      throw error;
    }
  }

  async processTaskAttempt(code) {
    this.nodeAddress = this.requestedNodeAddress;
    this.challengeHash = generateClientChallenge();
    const [imageMetadata, codeMetadata, inputMetadata] = await this.requestMetadata(code);
    await this.createDORequest(imageMetadata, codeMetadata, inputMetadata);
    await this.findOrder();
    if (!this.requestedNodeAddress) {
      await this.approveOrder();
    }
    await this.waitforTaskToBeProcessed();
    await this.getOrderResult();
    return this.result != null;
  }

  handleError(error) {
    this.status = ECStatus.ERROR;
    this.dispatchECEvent(error.message);
    throw error;
  }

  // ... (other methods remain the same)

  isMainnet = () => !!(this.networkConfig && this.networkConfig.isMainnet);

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

  // Whether setNetwork() chose an -unsafe network.
  isUnsafe = () => !!this.networkType && this.networkType.endsWith(UNSAFE_NETWORK_SUFFIX);

  // The trustedzone a run uses: the run's own trustedZoneEnclave, else the one
  // setNetwork() chose, else the pynithy variant of the resolved network, else
  // the legacy Bloxberg testnet name. An -unsafe trustedzone runs without a
  // CAS, and runs only on an -unsafe network, which runs no other. A PoX 1.0
  // testnet network and its -unsafe network (the type in effect, TESTNET_POX10
  // or TESTNET_POX10_UNSAFE, AMOY_POX10 or AMOY_POX10_UNSAFE) each run their
  // two trustedzones (ECRunner's *_RUNNER_<type> entries of that type) and no
  // other, and those run on no other network: a run that names one without
  // the other is refused here, before any transaction.
  selectTrustedZone(trustedZoneEnclave) {
    this.runTrustedZoneImage = trustedZoneEnclave || null;
    const name = this.resolveTrustedZoneImage();
    const cfg = this.networkConfig;
    const home = pox10ZoneNetwork(name);
    if (isPox10Testnet(cfg)) {
      const type = this.networkType || cfg.networkType;
      if (!home || home.key !== cfg.networkKey || home.type !== type) {
        const [pynithy, nodenithy] = trustedZonesOf(cfg.networkKey, type);
        throw new Error(
          `${cfg.networkKey} ${type} runs only its PoX 1.0 trustedzones ` +
          `(${pynithy}, ${nodenithy}), and ${name} is not one of them`);
      }
      return;
    }
    if (home) {
      const { tokenAddress } = ECPox10TestnetConfig[home.key];
      throw new Error(
        `${name} is a trustedzone of the PoX 1.0 network ${home.key} ${home.type}: construct the runner with ` +
        `that network's token ${tokenAddress} and name the network with setNetwork('${home.key}', '${home.type}')`);
    }
    const unsafeZone = name.endsWith(UNSAFE_TRUSTEDZONE_SUFFIX);
    if (unsafeZone && !this.isUnsafe()) {
      const key = cfg && cfg.networkKey;
      const twin = !this.isMainnet() && key && ECRunner[key] &&
        ECRunner[key][`PYNITHY_RUNNER_TESTNET${UNSAFE_NETWORK_SUFFIX}`];
      throw new Error(twin
        ? `${name} runs without a CAS: run it on the -unsafe network, setNetwork('${key}', 'TESTNET${UNSAFE_NETWORK_SUFFIX}')`
        : `${name} runs without a CAS, and this network has no -unsafe network`);
    }
    if (!unsafeZone && this.isUnsafe()) {
      throw new Error(
        `${this.network} runs only -unsafe trustedzones, and ${name} is provisioned by a CAS: ` +
        `run it on setNetwork(<network>, '${baseNetworkType(this.networkType)}')`);
    }
  }

  resolveTrustedZoneImage() {
    if (this.runTrustedZoneImage) return this.runTrustedZoneImage;
    if (this.trustedZoneImage) return this.trustedZoneImage;
    const key = this.networkConfig && this.networkConfig.networkKey;
    if (key && ECRunner[key]) {
      const suffix = this.networkConfig.isMainnet ? 'PYNITHY_RUNNER' : `PYNITHY_RUNNER_${networkTypeOf(this.networkConfig)}`;
      if (ECRunner[key][suffix]) return ECRunner[key][suffix];
    }
    return 'etny-pynithy-testnet';
  }

  // The enclave details of the securelock and the trustedzone in effect, read
  // from the bound image registry: the securelock's image and compose hashes
  // and the trustedzone's certificate. True when the registry answers them:
  // the runner holds them from then on, with the network descriptor they
  // were read on, the trustedzone and the securelock they were read for
  // (enclaveDetailsNetwork, enclaveDetailsTrustedZone,
  // enclaveDetailsSecureLock), keeps that trustedzone as the one of its last
  // read on that network (enclaveDetailsTrustedZones) and keeps the
  // certificate under that network and trustedzone (trustedZoneCertificates).
  // All are the ones in effect when the read is made: a network context
  // resolved while the registry answers (listSessions takes no turn) does not
  // change where the answer is kept. False when it does not answer: the
  // details the runner holds stay as they are.
  async getEnclaveDetails() {
    const network = this.networkConfig;
    const trustedZone = this.resolveTrustedZoneImage();
    const secureLock = this.secureLockEnclave;
    const details = await this.imageRegistryContract.getEnclaveDetailsV3(secureLock, VERSION, trustedZone);
    if (!details) return false;
    [this.enclaveImageIPFSHash, this.enclavePublicKey, this.enclaveDockerComposeIPFSHash] = details;
    this.enclaveDetailsNetwork = network;
    this.enclaveDetailsTrustedZone = trustedZone;
    this.enclaveDetailsSecureLock = secureLock;
    this.enclaveDetailsTrustedZones.set(network, trustedZone);
    if (!this.trustedZoneCertificates.has(network)) this.trustedZoneCertificates.set(network, new Map());
    this.trustedZoneCertificates.get(network).set(trustedZone, this.enclavePublicKey);
    this.dispatchECEvent(`ENCLAVE_IMAGE_IPFS_HASH:${this.enclaveImageIPFSHash}`, ECLog.DEBUG);
    this.dispatchECEvent(`ENCLAVE_PUBLIC_KEY:${this.enclavePublicKey}`, ECLog.DEBUG);
    this.dispatchECEvent(`ENCLAVE_DOCKER_COMPOSE_IPFS_HASH:${this.enclaveDockerComposeIPFSHash}`, ECLog.DEBUG);
    return true;
  }

  // The certificate the image registry of `network` answered for
  // `trustedZone` at the runner's last read of that trustedzone there, ''
  // when the runner has read none: what a session handle of that network and
  // trustedzone seals its inputs for, whatever the runner has read since
  // (EthernityCloudSession).
  trustedZoneCertificate(network, trustedZone) {
    const read = this.trustedZoneCertificates.get(network);
    return (read && read.get(trustedZone)) || '';
  }

  // The trustedzone the runner's last enclave details read on `network` was
  // for, null when the runner has read none there, whatever it has read on
  // another network since: the trustedzone a session handle of that network
  // made without one takes (EthernityCloudSession).
  enclaveDetailsTrustedZoneOn(network) {
    return this.enclaveDetailsTrustedZones.get(network) || null;
  }

  // On a network whose descriptor carries faucet (the PoX 1.0 testnet
  // networks): where the token has none, { success: false, message } naming
  // where the token comes from, with no transaction sent; where it has one,
  // the faucet is drawn for a wallet it serves (faucetServes, drawFaucet) and
  // the answer is { success: true }, drawn or not, or { success: false,
  // message } with the provider's message when the draw fails. A balance read
  // that fails is thrown, as on every other network.
  getTokensFromFaucet = async () => {
    if (this.networkConfig && this.networkConfig.faucet !== undefined) {
      if (!this.networkConfig.faucet) return { success: false, message: this.tokenSource() };
      const wallet = await this.tokenContract.getSigner().getAddress();
      const held = await this.tokenContract.getBalance(wallet);
      if (!this.faucetServes(held)) return { success: true };
      try {
        await this.drawFaucet(held);
      } catch (error) {
        return { success: false, message: `The ${this.networkConfig.tokenName} faucet was not drawn: ${providerMessage(error)}` };
      }
      return { success: true };
    }
    const account = this.tokenContract.getCurrentWallet();
    const balance = await this.tokenContract.getBalance(account);
    if (parseInt(balance, 10) <= 100) {
      const tx = await this.tokenContract.getFaucetTokens(account);
      const transactionHash = tx.hash;
      const isProcessed = await this.waitForTransactionToBeProcessed(this.tokenContract, transactionHash);
      if (!isProcessed) {
        return { success: false, message: 'Unable to create request, please check connectivity with Bloxberg node.' };
      }
      return { success: true };
    }
    return { success: true };
  };

  // The revert reason of a mined transaction: its call replayed at its block.
  // eslint-disable-next-line class-methods-use-this
  async getReason(contract, txHash) {
    const provider = contract.getProvider();
    const tx = await provider.getTransaction(txHash);
    if (!tx) {
      return 'Transaction hash not found';
    }
    try {
      await provider.call({ to: tx.to, from: tx.from, data: tx.data, value: tx.value, blockTag: tx.blockNumber });
      return '';
    } catch (e) {
      return (e.reason || e.shortMessage || e.message || '').trim();
    }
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


  async handleWeb3Connection() {
    try {
      // eth_requestAccounts is a MetaMask connection prompt and is only
      // meaningful for window.ethereum. With a raw key / injected signer the
      // account is already known, and a public JsonRpcProvider rejects
      // eth_requestAccounts, so skip it in that case.
      if (!this.walletContext || this.walletContext.usesWindowEthereum) {
        await this.tokenContract.getProvider().send('eth_requestAccounts', []);
      }
      const walletAddress = this.tokenContract.getCurrentWallet();
      return walletAddress !== null && walletAddress !== undefined;
    } catch (e) {
      return false;
    }
  }

  async approveOrder() {
    while (true) {
      try {
        this.dispatchECEvent(`Approving task ${this.orderId}`);

        const tx = await this.protocolContract.approveOrder(this.orderId);
        this.dispatchECEvent(`${tx.hash} is pending...`)
        await this.waitForTransactionToBeProcessed(tx, '_orderApprovedEV');
        this.dispatchECEvent(`Task ${this.orderId} approved successfully!`);
        break;
      }
      catch (e) {
        this.dispatchECEvent(`Failed to approve task ${this.orderId}: ${e.message}`,ECLog.WARNING);
        await delay(1000);
      }
    }
    while (true) {
      try {
        const order = await this.protocolContract.getOrder(this.orderId);
        this.nodeAddress = order.dproc;
        break;
      }
      catch (e) {
        this.dispatchECEvent(`Failed to get nodeAddress for task ${this.orderId}: ${e.message}`,ECLog.WARNING);
        await delay(1000);
      }
    }
    return true;
  }

  waitforTaskToBeProcessed = async () => {
    this.progress = ECEvent.IN_PROGRESS
    this.dispatchECEvent(`Operator ${this.nodeAddress} is processing task ${this.orderId}`);
    // An honest node holds an order at most its duration plus the node agent's
    // own result wait (~62 min); past that the operator is hung or offline and
    // the order will never leave PROCESSING on its own.
    const durationHours = (this.resources && this.resources.duration) || 1;
    const deadline = Date.now() + (durationHours * 3600 + 900) * 1000;
    // The result read is bounded by the same deadline (getResultFromOrder).
    this.orderDeadline = deadline;
    const protocolContract = this.protocolContract.getContract();
    const orderId = parseInt(this.orderId);

    // The node's start, checked when its DP request advertises the started
    // row: the row must name this order within ORDER_START_WINDOW_BLOCKS.
    const dpRequest = Number(this.order && this.order.dpRequest);
    let startWindowEnd = null;
    try {
      const dpMeta = await protocolContract._getDPRequestMetadata(dpRequest);
      if (startedRowAdvertised(dpMeta.metadata4 ?? dpMeta[4])) {
        startWindowEnd = (await this.protocolContract.getProvider().getBlockNumber()) + ORDER_START_WINDOW_BLOCKS;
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
      stopWatching = watchEvent(protocolContract, this.protocolContract.getProvider(), '_orderClosedEV', (orderNumber) => {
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
          const err = new Error(`Order ${this.orderId} was not completed within its duration (operator hung or offline)`);
          err.operatorFault = true;
          throw err;
        }
        try {
          if (!started) {
            const block = await this.protocolContract.getProvider().getBlockNumber();
            const verdict = orderStartVerdict(await this.dpRequestRows(dpRequest), orderId, block, startWindowEnd);
            if (verdict === 'started') {
              started = true;
              this.dispatchECEvent(`Order ${orderId} started on its node`, ECLog.DEBUG);
            } else if (verdict === 'late') {
              const err = new Error(`Order ${this.orderId} was not started by its node within ${ORDER_START_WINDOW_BLOCKS} blocks (operator gone)`);
              err.operatorFault = true;
              throw err;
            }
          }
          const order = await this.protocolContract.getOrder(this.orderId);
          this.dispatchECEvent(`Order:` + inspect(order), ECLog.DEBUG);
          if (parseInt(order.status) == 1) {
            this.dispatchECEvent(`Task ${this.orderId} (request ${this.doRequest}) is still processing...`, ECLog.DEBUG);
            await delay(15000);
          } else {
            this.dispatchECEvent(`Task ${this.orderId} status is ${order.status}, continuing`, ECLog.DEBUG);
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

  getOrderResult = async () => {
    this.dispatchECEvent(`Task ${this.orderId} was successfully processed.`);
    const parsedOrderResult = await this.getResultFromOrder();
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

  async getWalletPublicKey() {
    // Prefer an explicitly provided / derived X25519 encryption key (Web3Auth,
    // raw key, or app-supplied) so we never need the MetaMask-only
    // eth_getEncryptionPublicKey method.
    if (this.walletContext && this.walletContext.encryptionPublicKey) {
      return this.walletContext.encryptionPublicKey;
    }
    // eth_getEncryptionPublicKey only exists on window.ethereum (MetaMask). If we
    // were initialised with a signer/provider (but no raw privateKey to derive
    // from and no explicit encryptionPublicKey), we cannot obtain it. Fail with
    // an actionable message instead of a cryptic "window.ethereum is undefined".
    if (this.walletContext && !this.walletContext.usesWindowEthereum) {
      throw new Error(
        'Cannot obtain the wallet encryption public key: this wallet has no ' +
          'eth_getEncryptionPublicKey. Pass { privateKey } (to derive it) or ' +
          '{ encryptionPublicKey } to EthernityCloudRunner.'
      );
    }
    await this.tokenContract.initialize();
    const account = this.tokenContract.getCurrentWallet();
    // Fall back to MetaMask only when running through window.ethereum.
    const keyB64 = await window.ethereum.request({
      method: 'eth_getEncryptionPublicKey',
      params: [account]
    });
    return Buffer.from(keyB64, 'base64').toString('hex');
  }
  async setPublicKey(publicKey){
    this.publicKey = publicKey;
  }

  async getV3ImageMetadata(challengeHash) {
    // generating encrypted base64 hash of the challenge
    // The encrypted challenge's CID through the configured storage;
    // _sealArtefact throws when the storage does not take it, so the request
    // is never built without one.
    this.challengeIPFSHash = (await this._sealArtefact(challengeHash)).cid;
    this.dispatchECEvent(`Encrypted challenge: ${this.challengeIPFSHash}`);

    const publicKey = this.publicKey ? this.publicKey : await this.getWalletPublicKey();
    // image metadata for v3 format v3:image_ipfs_hash:trustedzone_name:docker_compose_ipfs_hash:client_challenge_ipfs_hash:public_key
    // The trustedzone named here is the one whose certificate sealed the challenge.
    return `${VERSION}:${this.enclaveImageIPFSHash}:${this.resolveTrustedZoneImage()}:${
      this.enclaveDockerComposeIPFSHash
    }:${this.challengeIPFSHash}:${publicKey}`;
  }

  async getV3CodeMetadata(code) {
    // extracting code from all the code cells
    let scriptChecksum = sha256(code);
    // The encrypted code's CID through the configured storage.
    this.scriptHash = (await this._sealArtefact(code)).cid;
    this.dispatchECEvent(`Encrypted code: ${this.scriptHash}`);

    // scriptChecksum = await this.tokenContract.signMessage(scriptChecksum);
    // v3:code_ipfs_hash:code_checksum
    return `${VERSION}:${this.scriptHash}:${scriptChecksum}`;
  }

  async getV3InputMedata() {
    // Interactive sessions mark the request with a 'v3s' version tag -- the
    // trustedzone parses it through the same v3 branch but keeps the
    // enclaves alive for the order duration. A session takes its inputs
    // through sendInput, never an input dataset.
    const version = this._sessionRequest ? `${VERSION}s` : VERSION;
    const inputData = this._sessionRequest ? null : this.inputData;
    if (!inputData) {
      // No-input tasks declare the empty-fileset checksum. ZERO_CHECKSUM is
      // ALREADY sha256("") -- the value the enclave computes for an empty
      // input -- and is declared as-is, not hashed again.
      this.fileSetHash = '';
      return `${version}::${ZERO_CHECKSUM}`;
    }
    // The input dataset is sealed for the trustedzone and stored like the
    // code; the node fetches the CID into the task's input.txt and the
    // trustedzone checks its sha256 against the checksum declared here.
    const inputChecksum = sha256(inputData);
    this.fileSetHash = (await this._sealArtefact(inputData)).cid;
    this.dispatchECEvent(`Encrypted input: ${this.fileSetHash}`);
    // v3:input_ipfs_hash:input_checksum
    return `${version}:${this.fileSetHash}:${inputChecksum}`;
  }


  createDORequest = async (imageMetadata, codeMetadata, inputMetadata) => {
    // The artefacts this request names: its challenge, its code and its
    // input dataset, if any.
    const artefacts = [this.challengeIPFSHash, this.scriptHash];
    if (this.fileSetHash) artefacts.push(this.fileSetHash);
    try {
      this.ordersOffset = Number(await this.protocolContract.getContract()._getOrdersCount());

      this.progress = ECEvent.SENDING;

      this.dispatchECEvent(`Submitting transaction for DO request`);
      // add here call to SC(smart contract)
      // Metadata4 is the node the request is pinned to, the one the caller
      // asked for (requestedNodeAddress) and empty for any node; the zero
      // address there would pin it to 0x0, which no node can place. A request
      // resubmitted after an operator fault is pinned the same way, not to
      // the node that failed the previous one. A run with V2 terms posts
      // through addDORequestV2 (PoX 2.0), the legacy request otherwise.
      const tx = this.v2Terms
        ? await this.protocolContract.addDORequestV2(
          imageMetadata,
          codeMetadata,
          inputMetadata,
          normalizeNodeAddress(this.requestedNodeAddress),
          this.resources,
          this.v2Terms,
        )
        : await this.protocolContract.addDORequest(
          imageMetadata,
          codeMetadata,
          inputMetadata,
          normalizeNodeAddress(this.requestedNodeAddress),
          this.resources,
        );

      this.doHash = tx.hash;

      this.dispatchECEvent(`${this.doHash} is pending...`);

      const isProcessed = await this.waitForTransactionToBeProcessed(tx, '_addDORequestEV');
      this.dispatchECEvent(`${this.doHash} confirmed!`);

      const [ txFrom, requestId ] = isProcessed.result;
      this.doRequest = requestId;

      this.dispatchECEvent(`Request ${this.doRequest} was created successfully.`);
      // The artefacts queued for an intake are delivered now that the request
      // is on chain, to the intake they were queued for.
      await ipfsClient.flushPending(this.doRequest, artefacts);
      // An artefact the held cache carried is referenced on chain now.
      await ipfsClient.releaseHeld(artefacts);

      return true;
    } catch (e) {
      // The artefacts still queued are forgotten: this request delivers none.
      ipfsClient.discardPending(artefacts);
      this.status = ECStatus.ERROR;
      this.dispatchECEvent(`Transaction failed: ${e.message}`);
      throw new Error(`Transaction failed: ${e.message}`);
    }
  }

  findOrder = async () => {
    this.progress = ECEvent.CREATED;
    this.dispatchECEvent(`Waiting for Ethernity CLOUD network... `);
    const protocolContract = this.protocolContract.getContract();
    const doReq = parseInt(this.doRequest);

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
          for (let i = ordersCount - 1; i >= this.ordersOffset; i--) {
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
        orderId = await this.cancelUnclaimedRequest(doReq, waitSeconds);
      }
      this.orderId = orderId;
      this.order = await this.readOrder(orderId);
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
  async readOrder(orderId) {
    const protocolContract = this.protocolContract.getContract();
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
  async dpRequestRows(dpRequest) {
    const contract = this.protocolContract.getContract();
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
  async cancelUnclaimedRequest(doReq, waitSeconds) {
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
    const orderId = await this.orderForRequest(doReq);
    if (orderId >= 0) {
      this.dispatchECEvent(`Request ${doReq} was booked meanwhile (order ${orderId}); continuing with it`);
      return orderId;
    }
    throw new Error(`No node took request ${doReq} within ${waitSeconds} s and it could not be cancelled: ${cancelError.shortMessage || cancelError.message}`);
  }

  // The order placed on a DO request, or -1, scanning the orders placed since
  // the request was created.
  async orderForRequest(doReq) {
    const protocolContract = this.protocolContract.getContract();
    const count = Number(await protocolContract._getOrdersCount());
    for (let i = count - 1; i >= Math.max(0, this.ordersOffset); i--) {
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

  // The enclave-signed result transaction `bytes`, decoded with the ABI of the
  // PoX it was posted to: this runner's, or `protocolAbi` for a session's.
  parseTransactionBytes(bytes, protocolAbi = this.protocolAbi) {
    try {
      const result = parseTransactionBytes(protocolAbi, bytes);
      const arr = result.result.split(':');
      return {
        version: arr[0],
        from: result.from,
        to: result.to,
        chainId: result.chainId,
        orderId: result.orderId,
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
  // signature. `protocolContract` is the PoX the order is on: this runner's,
  // or the one a session was opened on.
  async resultBindingError(transactionResult, protocolContract = this.protocolContract) {
    if (BigInt(transactionResult.orderId) !== BigInt(this.orderId)) {
      return `the result transaction is for order ${transactionResult.orderId}`;
    }
    const protocol = protocolContract.getContract().target;
    if (!transactionResult.to || transactionResult.to.toLowerCase() !== protocol.toLowerCase()) {
      return `the result transaction is addressed to ${transactionResult.to || 'no contract'}, not ${protocol}`;
    }
    const { chainId } = await protocolContract.getProvider().getNetwork();
    const signedFor = BigInt(transactionResult.chainId);
    if (signedFor !== 0n && signedFor !== chainId) {
      return `the result transaction is signed for chain ${signedFor}`;
    }
    return null;
  }

  // The result is read until the order's deadline, which waitforTaskToBeProcessed
  // set, and for at least two minutes after the order closed: a result pinned
  // at close may take that long to reach the endpoint read from.
  resultReadDeadline() {
    return Math.max(this.orderDeadline || 0, Date.now() + 120000);
  }

  // The result of order this.orderId, read from the PoX the order is on and
  // decoded with that PoX's ABI: this runner's protocol contract and ABI for a
  // run, the ones a session was opened on for its close
  // (EthernityCloudSession.close).
  async getResultFromOrder(protocolContract = this.protocolContract, protocolAbi = this.protocolAbi) {
    if (this.resultDeadline === undefined) {
      this.resultDeadline = this.resultReadDeadline();
    }
    try {
      // get the result of the order using the `etnyContract` object
      this.progress = ECEvent.DOWNLOADING;
      this.dispatchECEvent(`Downloading result...`);
      const orderResult = await protocolContract.getResultFromOrder(this.orderId);

      // parse the order result
      const parsedOrderResult = this.parseOrderResult(orderResult);
      if(parsedOrderResult.resultIPFSHash === undefined) {
        return { success: false, operatorFault: true, message: 'Task processing failed, no IPFS hash returned' };
      }

      this.dispatchECEvent(`Downloading: ${parsedOrderResult.resultIPFSHash}`);
      this.progress = ECEvent.VERIFYING;
      // parse the transaction bytes of the order result
      const transactionResult = this.parseTransactionBytes(parsedOrderResult.transactionBytes, protocolAbi);

      const bindingError = await this.resultBindingError(transactionResult, protocolContract);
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

      // generate a wallet address using the `challengeHash` and `transactionResult.enclaveChallenge`
      const wallet = generateWallet(this.challengeHash, transactionResult.enclaveChallenge);
      // check if the generated wallet address matches the `transactionResult.from` address
      if (!wallet || wallet !== transactionResult.from) {
        return { success: false, operatorFault: true, message: 'Integrity check failed, signer wallet address is wrong.' };
      }

      // get the result value from IPFS using the `parsedOrderResult.resultIPFSHash`
      const ipfsResult = await ipfsClient.getFromIPFS(parsedOrderResult.resultIPFSHash, this.resultDeadline);
      // decrypt data
      this.dispatchECEvent(`Validating proof...`);
      const currentWalletAddress = this.tokenContract.getCurrentWallet();
      const decryptedData = await decryptWithPrivateKey(
        ipfsResult,
        currentWalletAddress,
        this.walletContext ? this.walletContext.privateKey : null
      );

      if (!decryptedData.success) {
        // Not an operator fault: the common cause is a wrong client key, and
        // auto-resubmitting would spend gas without changing the outcome.
        return { success: false, message: 'Could not decrypt the order result.' };
      }

      // update the loading message to show the result value
      //this.dispatchECEvent(`Result value: ${decryptedData.data}`);
      // calculate the SHA-256 checksum of the result value
      const ipfsResultChecksum = sha256(decryptedData.data);
      // check if the calculated checksum matches the `transactionResult.checksum`
      if (ipfsResultChecksum !== transactionResult.checksum) {
        return { success: false, operatorFault: true, message: 'Integrity check failed, checksum of the order result is wrong.' };
      }

      
      return {
        success: true,
        contractAddress: this.tokenContract.contractAddress(),
        inputTransactionHash: this.doHash,
        orderId: this.orderId,
        imageHash: `${this.enclaveImageIPFSHash}:${this.secureLockEnclave}`,
        scriptHash: this.scriptHash,
        fileSetHash: this.fileSetHash,
        resultHash: parsedOrderResult.resultIPFSHash,
        resultTaskCode: transactionResult.taskCodeString,
        resultTaskCodeInt: Number(transactionResult.taskCode),
        resultValue: ipfsResult,
        result: decryptedData.data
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
      if (Date.now() >= this.resultDeadline) {
        return { success: false, message: `The result could not be read before the order's deadline: ${ex.message}` };
      }
      await delay(5000);
      this.getResultFromOrderRepeats += 1;
      // eslint-disable-next-line no-return-await
      return await this.getResultFromOrder(protocolContract, protocolAbi);
    }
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
  } = {}) {
    if (!key) throw new Error('esrRead requires a key');
    this._esrWalletMemo = this._esrWalletMemo || {};
    let wallet = enclaveWallet || this._esrWalletMemo[this.secureLockEnclave || ''];

    let checkedOnChain = false;
    const cache = this._getStateCache();
    if (!force && cache && wallet && registryAddress) {
      const entry = cache.get(wallet, key);
      if (entry) {
        try {
          const esr = new ESRContract(registryAddress, walletContext);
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
    // The task is submitted in this runner's turn (_takeTurn) and prepared on
    // the network in effect, with the securelock, the node and the trustedzone
    // of the runner's last request, so that the request holds nothing of a
    // network or a trustedzone the runner was on before a setNetwork():
    //
    //  - the trustedzone is judged for the network (selectTrustedZone);
    //  - the enclave details are read again from the network's image
    //    registry, and the read goes on only when the details the runner
    //    holds after it were read on the network in effect for this
    //    trustedzone and this securelock (enclaveDetailsInEffect), whether
    //    the registry answered or not: a registry that does not answer is
    //    passed over when the details held were read for them, and ends the
    //    read when they were not, or when the runner holds none; details the
    //    registry answered before the network in effect changed end it too
    //    (enclaveDetailsReadElsewhere);
    //  - the node the last request was pinned to is verified when it was
    //    verified on another network, and not read again when it was
    //    verified on this one (requestedNodeNetwork);
    //  - the wallet's balance and the PoX are checked and the allowance is
    //    raised for the PoX, as run() does (_runExclusive).
    //
    // A runner that has made no request holds no securelock, which ends the
    // read too. Each of these ends comes before the balance check, whose
    // faucet draw on a network with one is the first transaction a read can
    // send.
    const code = readCode || `esrFetch('${key}')`;
    const endTurn = await this._takeTurn();
    let structured;
    try {
      if (!this.secureLockEnclave) {
        throw new Error("esrRead: the runner holds no securelock; its task runs the securelock of the runner's last request, so run a task first");
      }
      await this.resolveNetworkContext();
      this.initializeDefaultStorage();
      this.selectTrustedZone(this.runTrustedZoneImage);
      const answered = await this.initializeImageRegistry(this.secureLockEnclave);
      if (!this.enclaveDetailsInEffect()) {
        if (answered) throw new Error(this.enclaveDetailsReadElsewhere('esrRead'));
        const cfg = this.networkConfig;
        throw new Error(
          `esrRead: the image registry of ${cfg.networkKey} ${networkTypeOf(cfg)} did not answer the enclave details of ` +
          `${this.secureLockEnclave} with the trustedzone ${this.resolveTrustedZoneImage()}, and the runner holds none read for them`);
      }
      if (this.requestedNodeNetwork !== this.networkConfig) await this.verifyNodeAddress(this.requestedNodeAddress);
      await this.checkWalletBalance();
      await this.verifyProtocol();
      await this.initializeWeb3Connection();
      await this.checkAllowance();
      await this.processTask(code);
      structured = this.getStructuredResult();
    } finally {
      endTurn();
    }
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

  reset = () => {
    this.orderId = -1;
    this.doHash = null;
    this.doRequest = -1;
    this.challengeIPFSHash = '';
    this.scriptHash = '';
    this.fileSetHash = '';
    this.interval = null;
    this.getResultFromOrderRepeats = 1;
    this.orderDeadline = undefined;
    this.resultDeadline = undefined;
    this.taskHasBeenPickedForApproval = false;
  };

  cleanup = async () => {
    this.reset();
    const contract = this.protocolContract.getContract();
    await contract.removeAllListeners();
  };

  // Why the read of a node's DP requests failed, for the event and the error:
  // the out-of-service message when the PoX's storage does not list it as an
  // allowed caller (outOfServiceMessage); for any other failure the
  // contract's address and the provider's message (utils.providerMessage:
  // ethers reports "missing revert data" for an RPC error answer it reads no
  // revert data from and for a browser wallet's rejection, and keeps the
  // provider's own message in the error's info.error).
  nodeCheckFailure = async (error) => {
    const outOfService = await this.outOfServiceMessage();
    if (outOfService) return outOfService;
    const address = await this.protocolContract.getContract().getAddress();
    return `Could not verify the node address: the protocol contract ${address} did not answer the read of the node's requests (${providerMessage(error)}).`;
  };

  isNodeOperatorAddress = async (nodeAddress) => {
    if (isNullOrEmpty(nodeAddress)) return true;
    if (isAddress(nodeAddress)) {
      let isNode;
      try {
        isNode = await this.protocolContract.isNodeOperator(nodeAddress);
      } catch (error) {
        const message = await this.nodeCheckFailure(error);
        this.status = ECStatus.ERROR;
        this.dispatchECEvent(message);
        throw new Error(message, { cause: error });
      }
      if (!isNode) {
        this.status = ECStatus.ERROR;
        this.dispatchECEvent('Introduced address is not a valid node operator address.');
        throw new Error('Introduced address is not a valid node operator address.');
      }
      return true;
    }
    this.status = ECStatus.ERROR;
    this.dispatchECEvent('Introduced address is not a valid wallet address.');
    throw new Error('Introduced address is not a valid wallet address.');
  };

  // eslint-disable-next-line class-methods-use-this
  // The CID and ciphertext digest of an artefact (challenge, code, input,
  // session input) sealed for the enclave's certificate, through the
  // configured storage. An artefact the intake does not take
  // (ipfs.INTAKE_MAX_BYTES) is held in the runner's held cache under the key
  // of its plaintext and the enclave key, reported as a warning event and
  // thrown as ipfs.StorageLimitError before any transaction names it; once an
  // IPFS endpoint of the application's own has uploaded it (initializeStorage,
  // or here when one is set), the same plaintext sealed for the same enclave
  // resolves to the held ciphertext's CID without a new seal, which a new
  // nonce would give a new CID. `cfg` is the network the artefact is for and
  // `certificate` the trustedzone certificate it is sealed for: this runner's,
  // or the ones a session was opened with; an artefact the storage in effect
  // does not take for that network (storageRefusal) is refused here, before
  // it is sealed and before any transaction names it. Through the intake the
  // artefact is queued for the route of that network (its agentNetwork),
  // whichever network the intake was set for. A runner without a network
  // descriptor (LOCAL mode) has no network to judge the storage for, and its
  // artefact goes under the intake's own route.
  async _sealArtefact(plaintext, cfg = this.networkConfig, certificate = this.enclavePublicKey) {
    const refusal = cfg ? this.storageRefusal(cfg) : null;
    if (refusal) throw new Error(refusal);
    const key = `${sha256(String(plaintext))}|${sha256(String(certificate))}`;
    const held = await ipfsClient.heldEntry(key);
    if (held) {
      if (held.uploaded) return { cid: held.cid, digest: held.digest };
      if (ipfsClient.intakeNetwork() === null && ipfsClient.isInitialized()) {
        const { uploaded } = await ipfsClient.uploadHeld();
        if (uploaded.includes(held.cid)) return { cid: held.cid, digest: held.digest };
      }
      const refused = new ipfsClient.StorageLimitError(held.cid, held.size, ipfsClient.intakeLimit(), ipfsClient.heldLocation());
      this.dispatchECEvent(refused.message, 2);
      throw refused;
    }
    const ciphertext = await encryptWithCertificate(String(plaintext), certificate);
    try {
      return await ipfsClient.uploadArtefact(ciphertext, key, cfg ? cfg.agentNetwork : undefined);
    } catch (e) {
      if (e instanceof ipfsClient.StorageLimitError) this.dispatchECEvent(e.message, 2);
      throw e;
    }
  }

  // Upload and read through a Kubo RPC API of the application's own (or the
  // public API with a writer token). The blobs the intake did not take and the
  // runner holds in its local cache are uploaded through it at once; resolves
  // to their outcome, { uploaded: [cid], failed: { cid: reason } }.
  async initializeStorage(ipfsAddress, protocol, port, token) {
    ipfsClient.initialize(ipfsAddress, protocol, port, token);
    const outcome = await ipfsClient.uploadHeld();
    for (const cid of outcome.uploaded) this.dispatchECEvent(`Held blob ${cid} uploaded to the IPFS endpoint`);
    for (const [cid, reason] of Object.entries(outcome.failed)) {
      this.dispatchECEvent(`Held blob ${cid} was not taken by the IPFS endpoint: ${reason}`, 2);
    }
    return outcome;
  }

  // Upload through the bootnode's payload intake at `baseUrl` and read through
  // its public API: artefact CIDs are computed locally and the bytes are
  // delivered once the DO request is on chain. The intake becomes the storage
  // of the process, and every run on a network with a route (a descriptor
  // with agentNetwork, which only the networks the intake serves carry)
  // delivers through it under its own network's route (_sealArtefact). Taken
  // on such a network alone.
  initializePublicIntake(baseUrl = ipfsClient.PUBLIC_INTAKE) {
    const network = this.networkConfig && this.networkConfig.agentNetwork;
    if (!network) {
      throw new Error('initializePublicIntake: this network has no payload intake route');
    }
    ipfsClient.initializeIntake(network, baseUrl);
  }

  // The storage a run uses when none is set in the process: the bootnode's
  // public payload intake, which serves the networks whose descriptor carries
  // an agent network name (enums.js ECNetworkConfig). On every other network
  // the run is refused here, before any transaction, until the storage is
  // configured: the application's own Kubo RPC API, or the public API with
  // its writer token (its add is closed without one); an intake does not
  // serve it (storageRefusal). A storage that is set, by an
  // initializeStorage() or initializePublicIntake() call or by an earlier run
  // of any runner, stays: an IPFS API is used as it was set, and through an
  // intake each run delivers under the route of its own network. Called once
  // the network context is resolved, which the network's route needs.
  initializeDefaultStorage() {
    const refusal = this.storageRefusal();
    if (refusal) throw new Error(refusal);
    if (ipfsClient.isInitialized()) return;
    this.initializePublicIntake();
  }

  // Why the storage in effect takes no artefact of the network `cfg` (this
  // runner's when not given), or null when it takes them. The storage is the
  // process's (ipfs.js), whichever runner set it: an IPFS API of the
  // application's own serves every network; the bootnode's intake takes an
  // artefact under the route of the network whose request names it, so a
  // network with a route (a descriptor with agentNetwork) is served by any
  // storage, and a network without one by an IPFS API alone, not by an
  // intake and not while no storage is set. Judged at the start of every run
  // (initializeDefaultStorage) and for every artefact (_sealArtefact).
  storageRefusal(cfg = this.networkConfig) {
    if (cfg && cfg.agentNetwork) return null;
    const intake = ipfsClient.intakeNetwork() !== null;
    if (ipfsClient.isInitialized() && !intake) return null;
    const network = cfg && cfg.networkKey
      ? `${cfg.networkKey} ${networkTypeOf(cfg)}`
      : 'This network';
    const inEffect = intake ? ', and the storage in effect is the payload intake' : '';
    return `${network} has no payload intake route${inEffect}: configure the storage before submitting a task, with ` +
      "initializeStorage('http://127.0.0.1:5001') for your own Kubo RPC API, or " +
      `initializeStorage('${ipfsClient.PUBLIC_INTAKE}', undefined, undefined, token) for the public API ` +
      'with your writer token.';
  }

  // use this in order to reset the instance and have a new runner
  static resetInstance() {
    EthernityCloudRunner.instance = null;
  }


  // This runner's turn in its queue of operations. A run (run), a session
  // start (runSession), an attach (attachSession), the task of a state read
  // (esrRead) and a network change made while any of them is queued or in
  // flight (setNetwork) each take one, and each has the runner to itself from
  // its first step to its last. run, runSession, attachSession and setNetwork
  // take the turn in the call, before their first await, so their turns come
  // in the order of the calls; esrRead takes it when its task starts, after
  // its cache check. The turn resolves, once every operation that took one
  // before it has ended, to the function that ends it. _turns counts the
  // turns taken and not ended.
  _takeTurn() {
    const previous = this._runQueue || Promise.resolve();
    let release;
    this._runQueue = new Promise((r) => { release = r; });
    this._turns = (this._turns || 0) + 1;
    const end = () => {
      this._turns -= 1;
      release();
    };
    return previous.then(() => end, () => end);
  }

  // The network a run names, by ECRunner's keys: ('BLOXBERG', 'TESTNET'),
  // ('BLOXBERG', 'MAINNET'), an -unsafe network such as
  // ('BLOXBERG', 'TESTNET_UNSAFE'), whose trustedzones run without a CAS, or
  // a PoX 1.0 testnet network, ('BLOXBERG', 'TESTNET_POX10') and
  // ('POLYGON', 'AMOY_POX10'), and their -unsafe networks,
  // ('BLOXBERG', 'TESTNET_POX10_UNSAFE') and ('POLYGON', 'AMOY_POX10_UNSAFE').
  // It sets the default trustedzone; the chain stays the one the
  // constructor's address resolved, and a network of another chain is
  // refused.
  //
  // A PoX 1.0 testnet network and its -unsafe network are named on a runner
  // constructed with their token (ECPox10TestnetConfig) and on no other.
  // Where that token is also the PoX 2.0 network's (Polygon Amoy), naming
  // either puts the runner on their PoX and image registry, and naming
  // ('POLYGON', 'TESTNET') or its -unsafe network afterwards puts it back on
  // theirs. A runner whose token only a PoX 1.0 testnet network is paid with
  // (the bloxberg testnet's) is on that network from its construction and
  // takes the name of that network and of its -unsafe network alone.
  //
  // With no operation queued or in flight on this runner the name applies in
  // the call. With one, it takes its turn in the queue (_takeTurn): the
  // operations called before it run to their end on the network they started
  // on, the ones called after it run on the network it names, and the promise
  // resolves, or rejects with the refusal, when its turn has come. Its turn
  // ends whatever it does: when the dispatch of its event throws, the promise
  // rejects with that error, the name is not applied, and the turn is ended
  // when it comes. A session handle keeps the PoX it was opened on
  // (EthernityCloudSession).
  async setNetwork(network, type) {
    if (!this._turns) {
      this._applyNetwork(network, type);
      return;
    }
    const turn = this._takeTurn();
    let endTurn = null;
    try {
      this.dispatchECEvent(`setNetwork(${network}, ${type}) takes effect once the operations in flight on this runner have ended.`);
      endTurn = await turn;
      this._applyNetwork(network, type);
    } finally {
      if (endTurn) endTurn();
      else turn.then((end) => end());
    }
  }

  // setNetwork's change, made while the runner is in no operation.
  _applyNetwork(network, type) {
    const key = network.toUpperCase();
    const kind = type.toUpperCase();
    const trustedZone = ECRunner[key] &&
      ECRunner[key][kind === 'MAINNET' ? 'PYNITHY_RUNNER' : `PYNITHY_RUNNER_${kind}`];
    if (!trustedZone) {
      throw new Error(`setNetwork: ${network} ${type} is not a network this runner knows`);
    }
    const cfg = this.networkConfig;
    if (cfg && cfg.networkKey && (cfg.networkKey !== key || cfg.isMainnet !== (kind === 'MAINNET'))) {
      throw new Error(
        `setNetwork: ${network} ${type} is not on the chain of this runner's address ` +
        `(${cfg.networkKey} ${networkTypeOf(cfg)})`);
    }
    const pox10 = ECPox10TestnetConfig[key];
    const pox10Kind = Boolean(pox10) && pox10.networkType === baseNetworkType(kind);
    const named = resolveNetworkConfig(this.networkAddress, this.chainId, kind);
    if (pox10Kind && !named) {
      throw new Error(
        `setNetwork: ${network} ${type} is paid with the token ${pox10.tokenAddress}: ` +
        'construct the runner with that address');
    }
    if (!pox10Kind && isPox10Testnet(named)) {
      throw new Error(
        `setNetwork: ${network} ${type} is not the network of this runner's address ` +
        `(${named.networkKey} ${named.networkType})`);
    }
    if (named && named !== cfg) {
      this.networkConfig = named;
      this.initializeProtocolContract(named);
    }
    this.network = `${network.toLowerCase()}_${kind}`;
    this.networkType = kind;
    this.trustedZoneImage = trustedZone;
  }

  async checkNetwork() {
    try {
      // checking network
      const networkName = await this.tokenContract.getNetworkName();
      const expected = this.networkConfig && this.networkConfig.networkName;
      if (expected && networkName !== expected) {
        this.status = ECStatus.ERROR;
        const label = (this.networkConfig.networkKey || expected).toString();
        this.dispatchECEvent(`Please switch Web3 network and use ${label}!`);
        throw new Error(`Please switch Web3 network and use ${label}!`);
      }
      return networkName === expected;
    } catch (e) {
      this.status = ECStatus.ERROR;
      this.dispatchECEvent(
        `Error while connecting web3 client: ${e.message}`,
      );
      throw new Error(
        `Error while connecting web3 client: ${e.message}`,
      );
      return false;
    }
  }

  // trustedZoneEnclave: the trustedzone the securelock was built against, e.g.
  // etny-nodenithy-testnet for a nodenithy dApp. Default: the one setNetwork()
  // chose, else the network's pynithy trustedzone. A securelock published
  // without a CAS runs on an -unsafe network (setNetwork('BLOXBERG',
  // 'TESTNET_UNSAFE'), setNetwork('BLOXBERG', 'TESTNET_POX10_UNSAFE')) against
  // an -unsafe trustedzone of that network, and only there.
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
      this.resources = resources;
      this.inputData = inputData;
      this.lastError = null;
      return this.runLocal(code);
    }
    // SERIALIZE concurrent run() calls on this instance. Task state
    // (doRequest, orderId, order, result, ...) lives on the instance, so two
    // interleaved runs would track the SAME order, fail each other's
    // integrity checks against the wrong result, and collide on the wallet's
    // transaction nonce (TRANSACTION_REPLACED). Each extra call queues and
    // gets its own order, in submission order. For truly parallel tasks use
    // one runner instance per task (or per wallet). The queue is the runner's
    // one queue of operations (_takeTurn): a setNetwork() called while this
    // run is queued or in flight applies after it, so the run uses the
    // network selected when it was called from its first step to its last.
    // The turn ends whatever the run does: when the dispatch of the queued
    // event throws, the run rejects with that error and its turn is ended
    // when it comes.
    const turn = this._takeTurn();
    let endTurn = null;
    try {
      if (this._runInFlight) {
        this.dispatchECEvent('Another task is in flight on this runner -- queued; it will get its own order when the current one finishes.');
      }
      endTurn = await turn;
      this._runInFlight = true;
      this.inputData = inputData;
      this.lastError = null;
      return await this._runExclusive(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options);
    } finally {
      if (endTurn) {
        this.v2Terms = null;
        this._runInFlight = false;
        endTurn();
      } else {
        turn.then((end) => end());
      }
    }
  }

  /**
   * Start an INTERACTIVE SESSION task and return its handle. Same submission
   * flow and trustedzone selection as run() up to order approval, but the
   * request carries the v3s session marker so the enclaves stay alive for the
   * order duration and stream inputs/outputs through the on-chain metadata
   * channels. Resolves
   * once the order is PROCESSING; use the returned EthernityCloudSession to
   * sendInput / pollOutputs / close. options.v2 posts the request with V2
   * terms (v2TermsOf) as run() does.
   */
  async runSession(resources, secureLockEnclave, code, nodeAddress = '', trustedZoneEnclave = null, options = {}) {
    if (this.localMode) throw new Error('Sessions are not available in LOCAL mode');
    const endTurn = await this._takeTurn();
    this._runInFlight = true;
    try {
      this.resources = resources;
      this.inputData = null;
      await this.resolveNetworkContext();
      this.selectRequestTerms(options.v2);
      this.initializeDefaultStorage();
      this.selectTrustedZone(trustedZoneEnclave);
      await this.checkWalletBalance();
      await this.verifyProtocol();
      await this.verifyNodeAddress(nodeAddress);
      await this.requestEnclaveDetails(secureLockEnclave);
      await this.initializeWeb3Connection();
      await this.checkAllowance();
      this.challengeHash = generateClientChallenge();
      this._sessionRequest = true;
      let metadata;
      try {
        metadata = await this.requestMetadata(code);
      } finally {
        this._sessionRequest = false;
      }
      await this.createDORequest(...metadata);
      await this.findOrder();
      if (!this.requestedNodeAddress) {
        await this.approveOrder();
      }
      this.dispatchECEvent(`Session order ${this.orderId} is processing`);
      return await EthernityCloudSession.create(this, this.orderId, this.resolveTrustedZoneImage());
    } catch (error) {
      this.handleError(error);
    } finally {
      this.v2Terms = null;
      this._runInFlight = false;
      endTurn();
    }
  }

  /**
   * Reattach to a running session order -- STATELESS: seq resumes from the
   * on-chain rows, output decryption uses the wallet key. Pass
   * secureLockEnclave to also re-resolve the enclave certificate so
   * sendInput works from this fresh process; without it the handle is
   * receive/close-only, unless the runner holds the certificate it read on
   * this network for the order's trustedzone. The attach takes this runner's
   * turn (_takeTurn): the order is read, and the handle opened, on the
   * network selected when it was called.
   */
  async attachSession(orderId, secureLockEnclave = null) {
    const endTurn = await this._takeTurn();
    try {
      await this.resolveNetworkContext();
      this.initializeDefaultStorage();
      const contract = this.protocolContract.getContract();
      const order = await contract._getOrder(orderId);
      const wallet = this.tokenContract.getCurrentWallet();
      if (String(order[0]).toLowerCase() !== String(wallet).toLowerCase()) {
        throw new Error('Order does not belong to this wallet');
      }
      const meta = await contract._getDORequestMetadata(Number(order[2]));
      if (String(meta[3] || '').split(':')[0] !== 'v3s') {
        throw new Error('Order is not an interactive session');
      }
      // The trustedzone the order was placed with: field 2 of its image
      // metadata (v3:image:trustedzone:compose:challenge:key).
      const trustedZone = String(meta[1] || '').split(':')[2] || null;
      if (secureLockEnclave) {
        this.selectTrustedZone(trustedZone);
        await this.initializeImageRegistry(secureLockEnclave);
      }
      return await EthernityCloudSession.create(this, Number(orderId), secureLockEnclave ? this.resolveTrustedZoneImage() : trustedZone);
    } finally {
      endTurn();
    }
  }

  /**
   * Order ids of THIS wallet's session requests still PROCESSING -- running
   * enclaves this wallet can reattach to.
   */
  async listSessions() {
    await this.resolveNetworkContext();
    const contract = this.protocolContract.getContract();
    const wallet = this.tokenContract.getCurrentWallet();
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
        if (String(meta[3] || '').split(':')[0] === 'v3s') {
          sessions.push(Number(oid));
        }
      } catch (e) { /* skip unreadable orders */ }
    }
    return sessions;
  }

  async _runExclusive(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options) {
    try {
      this.resources = resources;
      // Operator-side failures are resubmitted as a new DO request up to
      // maxRetries times; failures caused by the submitted code never retry.
      this.maxTaskRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 2;
      this.taskRetryDelayMs = Number.isInteger(options.retryDelayMs) ? options.retryDelayMs : 30000;
      this.orderWaitSeconds = Number.isFinite(options.orderWaitSeconds) ? options.orderWaitSeconds : DEFAULT_ORDER_WAIT_SECONDS;
      // Disambiguate shared-token ECLD testnets (IoTeX/Sepolia/LitVM) from the
      // live provider before any contract call depends on the PoX address.
      await this.resolveNetworkContext();
      this.selectRequestTerms(options.v2);
      this.initializeDefaultStorage();
      this.selectTrustedZone(trustedZoneEnclave);
      await this.checkWalletBalance();
      await this.verifyProtocol();
      await this.verifyNodeAddress(nodeAddress);
      await this.requestEnclaveDetails(secureLockEnclave);
      await this.initializeWeb3Connection();
      await this.checkAllowance();
      await this.processTask(code);
    } catch (error) {
      this.handleError(error);
    }
  }

}

export default EthernityCloudRunner;
