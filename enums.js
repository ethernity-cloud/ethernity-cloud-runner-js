export const ECStatus = {
  ERROR: 'Error',
  SUCCESS: 'Success',
  DEFAULT: 'Running'
};

export const ECEvent = {
  INIT: 'Encrypting task',
  SENDING: "Sending task",
  CREATED: 'Waiting for network',
  ORDER_PLACED: 'Approving',
  IN_PROGRESS: 'In Progress',
  DOWNLOADING: 'Downloading result',
  VERIFYING: 'Decrypting result',
  FINISHED: 'Finished'
};

export const ECOrderTaskStatus = {
  0: 'SUCCESS',
  1: 'SYSTEM_ERROR',
  2: 'KEY_ERROR',
  3: 'SYNTAX_WARNING',
  4: 'BASE_EXCEPTION',
  5: 'PAYLOAD_NOT_DEFINED',
  6: 'PAYLOAD_CHECKSUM_ERROR',
  7: 'INPUT_CHECKSUM_ERROR',
  // Extended diagnostics emitted by newer enclave builds (canonical registry:
  // the trustedzone TaskStatus enum, etny_exec.py and task_status.js). 20-36
  // and 38 are customer-side outcomes; 37, 39 and 40 are node-side faults the
  // validator refunds, listed in OPERATOR_FAULT_CODES below; 41 and 42 are a
  // session's handover outcomes and 43 a plain task's termination, asserted by
  // the trustedzone alone and refunded by nobody.
  20: 'SIGNATURE_ERROR',
  21: 'SYNTAX_ERROR',
  22: 'MEMORY_ERROR',
  23: 'NAME_ERROR',
  24: 'TYPE_ERROR',
  25: 'VALUE_ERROR',
  26: 'INDEX_ERROR',
  27: 'ATTRIBUTE_ERROR',
  28: 'IMPORT_ERROR', // serverless backend failed to import inside the enclave
  29: 'OS_ERROR',
  30: 'ZERO_DIVISION_ERROR',
  31: 'RUNTIME_ERROR',
  32: 'CONFIG_ERROR', // required enclave config value empty in the sealed image
  33: 'EXECUTION_TIMEOUT',
  34: 'ESR_GAS_LIMIT_EXCEEDED', // ESR state commits would exceed the per-order relayed-gas budget
  35: 'SECURITY_VIOLATION', // a state commit was authorized under a caller other than the task
                           // submitter (the in-enclave ownership check was bypassed); set by the
                           // securelock and/or the trustedzone re-adjudication
  36: 'ESR_NONCE_VIOLATION', // a commit's idempotency nonce was already used -- duplicate suppressed
  37: 'ESR_RELAY_TIMEOUT', // signed state commits did not land on the registry -- node relay failure; refundable
  38: 'ESR_COMMIT_LIMIT_EXCEEDED', // more than 256 state commits in one run (per-run cap); dApp fault, no refund
  39: 'SESSION_RELAY_FAULT', // the node withheld session input delivery or failed to relay; refundable
  // The CAS that provisioned the enclave presented a quote the enclave could
  // not bind to its own injected environment; the enclave terminated the
  // order for refund.
  40: 'CAS_ATTESTATION_FAULT',
  // A reserved order's session handed over at its window's switch; the session
  // continues on the successor's own order (a new order id on the same
  // request). The trustedzone signs the code from the outputs it holds at the
  // switch, whichever control (close or transfer) it wrote: 41 when every input
  // it forwarded has its output, 42 when the input in hand, and any forwarded
  // behind it, went unanswered when the securelock stopped.
  41: 'SERVICE_TRANSFERRED',
  42: 'SERVICE_TRANSFER_FORCED',
  // A plain task ended by orderTerminatedAt while still running: the result is
  // the securelock's when it arrived inside the idle tail, else empty.
  43: 'TERMINATED',
  // The file the node handed the trustedzone as the request's payload (45)
  // or input (46) is not the one the request names and does not open as the
  // request's: the node's, signed over the empty text
  // (spec/suite2-envelope.json binding.ends).
  45: 'PAYLOAD_DELIVERY_FAULT',
  46: 'INPUT_DELIVERY_FAULT'
};

// Name for a task code, tolerant of codes newer than this runner.
export const taskStatusName = (code) => {
  const n = parseInt(code, 10);
  return ECOrderTaskStatus[n] !== undefined ? ECOrderTaskStatus[n] : `UNKNOWN_${code}`;
};

// Task codes attributed to the node operator rather than the submitted code:
// the node did not relay signed state commits (37), withheld session input or
// output rows (39), was provisioned by a CAS whose self-attestation failed
// the ValidatorRegistry checks (40), or handed the trustedzone another file
// than the request's payload (45) or input (46). The escrow for such orders is
// refunded by the validator, so resubmitting the same task as a new DO request
// is safe and is what the runner's retry does. 38 (per-run commit cap) is a
// dApp-side fault and is not refunded.
export const OPERATOR_FAULT_CODES = [37, 39, 40, 45, 46];

export const isOperatorFaultCode = (code) => OPERATOR_FAULT_CODES.includes(parseInt(code, 10));

export const ECOrderTaskStatusCode = {
  SUCCESS: 'SUCCESS',
  SYSTEM_ERROR: 'SYSTEM_ERROR',
  KEY_ERROR: 'KEY_ERROR',
  SYNTAX_WARNING: 'SYNTAX_WARNING',
  BASE_EXCEPTION: 'BASE_EXCEPTION',
  PAYLOAD_NOT_DEFINED: 'PAYLOAD_NOT_DEFINED',
  PAYLOAD_CHECKSUM_ERROR: 'PAYLOAD_CHECKSUM_ERROR',
  INPUT_CHECKSUM_ERROR: 'INPUT_CHECKSUM_ERROR'
};

export const ECNetworkByChainId = {
  BLOXBERG: {
    TESTNET: 8995
  },
  POLYGON: {
    TESTNET: 80002
  },
  IOTEX: {
    TESTNET: 4690
  },
  SEPOLIA: {
    TESTNET: 11155111
  },
  LITVM: {
    TESTNET: 4441
  }
};

// An -unsafe network: a network type ending in _UNSAFE, with the chain of the
// type it is named after and the trustedzones that run without a CAS, whose
// names end in -unsafe. The runner runs an -unsafe trustedzone only on an
// -unsafe network, chosen with setNetwork(), and no other trustedzone there.
export const UNSAFE_NETWORK_SUFFIX = '_UNSAFE';
export const UNSAFE_TRUSTEDZONE_SUFFIX = '-unsafe';

export const ECNetwork = {
  BLOXBERG: {
    TESTNET: 'Bloxberg TESTNET',
    TESTNET_UNSAFE: 'Bloxberg TESTNET_UNSAFE'
  },
  POLYGON: {
    TESTNET: 'Polygon TESTNET',
    TESTNET_UNSAFE: 'Polygon TESTNET_UNSAFE'
  },
  IOTEX: {
    TESTNET: 'IoTeX TESTNET'
  },
  SEPOLIA: {
    TESTNET: 'Sepolia TESTNET',
    TESTNET_UNSAFE: 'Sepolia TESTNET_UNSAFE'
  },
  LITVM: {
    TESTNET: 'LitVM TESTNET',
    TESTNET_UNSAFE: 'LitVM TESTNET_UNSAFE'
  }
};

// The trustedzones of the PoX 2.0 line, by network: the pynithy one, the
// runner's default, and the nodenithy one, which a dApp built on it names;
// each -unsafe network's twins.
export const ECRunner = {
  BLOXBERG: {
    PYNITHY_RUNNER_TESTNET: 'etny-pynithy-testnet-pox20',
    NODENITHY_RUNNER_TESTNET: 'etny-nodenithy-testnet-pox20',
    PYNITHY_RUNNER_TESTNET_UNSAFE: 'etny-pynithy-testnet-pox20-unsafe',
    NODENITHY_RUNNER_TESTNET_UNSAFE: 'etny-nodenithy-testnet-pox20-unsafe'
  },
  POLYGON: {
    PYNITHY_RUNNER_TESTNET: 'ecld-pynithy-amoy-pox20',
    NODENITHY_RUNNER_TESTNET: 'ecld-nodenithy-amoy-pox20',
    PYNITHY_RUNNER_TESTNET_UNSAFE: 'ecld-pynithy-amoy-pox20-unsafe',
    NODENITHY_RUNNER_TESTNET_UNSAFE: 'ecld-nodenithy-amoy-pox20-unsafe'
  },
  IOTEX: {
    PYNITHY_RUNNER_TESTNET: 'ecld-pynithy-iotex-testnet-pox20',
    NODENITHY_RUNNER_TESTNET: 'ecld-nodenithy-iotex-testnet-pox20'
  },
  SEPOLIA: {
    PYNITHY_RUNNER_TESTNET: 'ecld-pynithy-ethereum-sepolia-pox20',
    NODENITHY_RUNNER_TESTNET: 'ecld-nodenithy-ethereum-sepolia-pox20',
    PYNITHY_RUNNER_TESTNET_UNSAFE: 'ecld-pynithy-ethereum-sepolia-pox20-unsafe',
    NODENITHY_RUNNER_TESTNET_UNSAFE: 'ecld-nodenithy-ethereum-sepolia-pox20-unsafe'
  },
  LITVM: {
    PYNITHY_RUNNER_TESTNET: 'ecld-pynithy-litvm-testnet-pox20',
    NODENITHY_RUNNER_TESTNET: 'ecld-nodenithy-litvm-testnet-pox20',
    PYNITHY_RUNNER_TESTNET_UNSAFE: 'ecld-pynithy-litvm-testnet-pox20-unsafe',
    NODENITHY_RUNNER_TESTNET_UNSAFE: 'ecld-nodenithy-litvm-testnet-pox20-unsafe'
  }
};

// The words a runner names its network by, the constructor's first argument:
// each TESTNET_ADDRESS names that network's testnet (the IoTeX and the LitVM
// testnets share one, told apart by the constructor's chain id or the
// provider's). TESTNET_PROTOCOL_ADDRESS is the PoX of the network's PoX 2.0
// deployment, null where this release holds none. A MAINNET_ADDRESS names a
// network of the PoX 1.x contracts, which this release does not serve
// (POX10_PACKAGE).
export const ECAddress = {
  BLOXBERG: {
    // The token tETNY of the bloxberg testnet's deployment of 2026-12-22,
    // whose PoX is TESTNET_PROTOCOL_ADDRESS.
    TESTNET_ADDRESS: '0x02882F03097fE8cD31afbdFbB5D72a498B41112c',
    TESTNET_PROTOCOL_ADDRESS: '0x692De5b4AB4f782a97CCBf795903824710D4DB71',
    MAINNET_ADDRESS: '0x549A6E06BB2084100148D50F51CF77a3436C3Ae7'
  },
  POLYGON: {
    TESTNET_ADDRESS: '0x9927809B61122B2af3f3b3A3303875e0687b8eE3',
    TESTNET_PROTOCOL_ADDRESS: null,
    MAINNET_ADDRESS: '0xc6920888988cAcEeA7ACCA0c96f2D65b05eE22Ba'
  },
  IOTEX: {
    TESTNET_ADDRESS: '0x95Aa17fCFaAB75e8ed7d7DF218045795dCeB9c50',
    TESTNET_PROTOCOL_ADDRESS: null
  },
  SEPOLIA: {
    TESTNET_ADDRESS: '0x2E27677fb67531eb09134fE331C27899f87ADe10',
    TESTNET_PROTOCOL_ADDRESS: null
  },
  LITVM: {
    TESTNET_ADDRESS: '0x95Aa17fCFaAB75e8ed7d7DF218045795dCeB9c50',
    TESTNET_PROTOCOL_ADDRESS: null
  }
};

// What a 1.x word names: the package that serves the PoX 1.x contracts.
export const POX10_PACKAGE = 'npm install @ethernity-cloud/runner@1';

// The error of a word of a network of the PoX 1.x contracts.
export const pox10Error = (name, type) =>
  new Error(`${name} ${type} is a network of the PoX 1.x contracts, which this release does not serve: ${POX10_PACKAGE} installs the release that does.`);

// The networks of the PoX 2.0 release, by name and type. An entry holds:
//   name             its name and type, as the runner's messages give it.
//   chainId, rpcUrl  its chain and the RPC a private key is bound to.
//   tokenName        the token's name in the runner's messages.
//   pox, token       the PoX and the token of the network's deployment, null
//                    where this release holds none (a run there takes
//                    walletOptions.contracts or setNetwork's contracts).
//   trustedZone      the pynithy trustedzone, a run's default.
//   specName         the network's name in pox-smart-contract-litvm's
//                    gas-table.json, null for a network it names no row of.
//   contractBlocks   whether its contracts count its own blocks ('own') or
//                    its parent chain's ('parent'): contract-blocks.json
//                    networks.
//   readingDepth     the blocks below the head at which a lost send is
//                    judged, or 'finalized' for the block the RPC names so
//                    (contract-blocks.json readingDepth).
//   runAllowance     the seconds and the blocks a program may start after
//                    its order's start was recorded (result-fields.json
//                    v6.run.networks, else v6.run.unlisted).
//   eip1559          whether a send of a key the program holds is of type 2;
//   gasPriceWei      else its gas price;
//   maxFeePerGasGwei the fee ceiling of a type-2 send where neither
//                    setMaxFeePerGas() nor ECLD_MAX_FEE_PER_GAS names one;
//   priorityFeeGwei  the priority fee of a type-2 send.
//   faucetBelow      the token balance, in whole tokens, below which the
//                    token's faucet() gives (null: at any balance).
//   agentNetwork     the network's name in the route of the bootnode's
//                    payload intake (initializePublicIntake).
// An -unsafe entry takes its chain's figures and holds no deployment.
const BLOXBERG_TESTNET = {
  name: 'BLOXBERG TESTNET',
  chainId: 8995,
  rpcUrl: 'https://bloxberg.ethernity.cloud',
  tokenName: 'tETNY',
  pox: ECAddress.BLOXBERG.TESTNET_PROTOCOL_ADDRESS,
  token: ECAddress.BLOXBERG.TESTNET_ADDRESS,
  trustedZone: ECRunner.BLOXBERG.PYNITHY_RUNNER_TESTNET,
  specName: 'bloxberg_testnet',
  contractBlocks: 'own',
  readingDepth: 8,
  runAllowance: { seconds: 600, blocks: 10 },
  eip1559: false,
  gasPriceWei: 2000000n,
  maxFeePerGasGwei: 0,
  priorityFeeGwei: 0,
  faucetBelow: null,
  agentNetwork: 'bloxberg_testnet'
};

const AMOY = {
  name: 'POLYGON TESTNET',
  chainId: 80002,
  rpcUrl: 'https://polygon-amoy-bor-rpc.publicnode.com',
  tokenName: 'tECLD',
  pox: ECAddress.POLYGON.TESTNET_PROTOCOL_ADDRESS,
  token: null,
  trustedZone: ECRunner.POLYGON.PYNITHY_RUNNER_TESTNET,
  specName: 'amoy',
  contractBlocks: 'own',
  readingDepth: 'finalized',
  runAllowance: { seconds: 360, blocks: 180 },
  eip1559: true,
  gasPriceWei: 0n,
  // The ceiling of 500 gwei admits a base fee up to 425.45 gwei: maxFeePerGas
  // is the base fee and a tenth of it, plus the priority fee of 32 gwei.
  maxFeePerGasGwei: 500,
  priorityFeeGwei: 32,
  faucetBelow: 100,
  agentNetwork: 'polygon_amoy'
};

const IOTEX_TESTNET = {
  name: 'IOTEX TESTNET',
  chainId: 4690,
  rpcUrl: 'https://babel-api.testnet.iotex.io',
  tokenName: 'tECLD',
  pox: ECAddress.IOTEX.TESTNET_PROTOCOL_ADDRESS,
  token: null,
  trustedZone: ECRunner.IOTEX.PYNITHY_RUNNER_TESTNET,
  specName: null,
  contractBlocks: 'own',
  readingDepth: 'finalized',
  runAllowance: { seconds: 360, blocks: 0 },
  eip1559: true,
  gasPriceWei: 0n,
  maxFeePerGasGwei: 1500,
  priorityFeeGwei: 1,
  faucetBelow: null,
  agentNetwork: null
};

const SEPOLIA_TESTNET = {
  name: 'SEPOLIA TESTNET',
  chainId: 11155111,
  rpcUrl: 'https://ethereum-sepolia-rpc.publicnode.com',
  tokenName: 'tECLD',
  pox: ECAddress.SEPOLIA.TESTNET_PROTOCOL_ADDRESS,
  token: null,
  trustedZone: ECRunner.SEPOLIA.PYNITHY_RUNNER_TESTNET,
  specName: 'sepolia',
  contractBlocks: 'own',
  readingDepth: 'finalized',
  runAllowance: { seconds: 360, blocks: 20 },
  eip1559: true,
  gasPriceWei: 0n,
  maxFeePerGasGwei: 15,
  priorityFeeGwei: 1,
  faucetBelow: null,
  agentNetwork: 'ethereum_sepolia'
};

const LITVM_TESTNET = {
  name: 'LITVM TESTNET',
  chainId: 4441,
  // Hosted by Zeeve; its eth_getLogs serves at most 3000 blocks a call
  // (utils.LOG_RANGE_BLOCKS).
  rpcUrl: 'https://rpc.testnet.liteforge.zeeve.net/',
  tokenName: 'tECLD',
  pox: ECAddress.LITVM.TESTNET_PROTOCOL_ADDRESS,
  token: null,
  trustedZone: ECRunner.LITVM.PYNITHY_RUNNER_TESTNET,
  specName: 'litvm_liteforge',
  contractBlocks: 'parent',
  readingDepth: 8,
  runAllowance: { seconds: 360, blocks: 0 },
  eip1559: true,
  gasPriceWei: 0n,
  maxFeePerGasGwei: 2,
  priorityFeeGwei: 0,
  faucetBelow: null,
  agentNetwork: 'litvm_liteforge'
};

// The twin of `entry`: its chain's figures, no deployment, the -unsafe
// trustedzone.
const unsafeTwin = (entry, trustedZone) => ({
  ...entry,
  name: `${entry.name}${UNSAFE_NETWORK_SUFFIX}`,
  pox: null,
  token: null,
  trustedZone
});

export const ECNetworkTable = {
  BLOXBERG: {
    TESTNET: BLOXBERG_TESTNET,
    TESTNET_UNSAFE: unsafeTwin(BLOXBERG_TESTNET, ECRunner.BLOXBERG.PYNITHY_RUNNER_TESTNET_UNSAFE)
  },
  POLYGON: {
    TESTNET: AMOY,
    TESTNET_UNSAFE: unsafeTwin(AMOY, ECRunner.POLYGON.PYNITHY_RUNNER_TESTNET_UNSAFE)
  },
  IOTEX: {
    TESTNET: IOTEX_TESTNET
  },
  SEPOLIA: {
    TESTNET: SEPOLIA_TESTNET,
    TESTNET_UNSAFE: unsafeTwin(SEPOLIA_TESTNET, ECRunner.SEPOLIA.PYNITHY_RUNNER_TESTNET_UNSAFE)
  },
  LITVM: {
    TESTNET: LITVM_TESTNET,
    TESTNET_UNSAFE: unsafeTwin(LITVM_TESTNET, ECRunner.LITVM.PYNITHY_RUNNER_TESTNET_UNSAFE)
  }
};

// The entry of network `name` and `type`, in any case. A 1.x word
// (MAINNET) throws pox10Error; a name or a type the table does not hold
// throws its own error.
export const networkEntry = (name, type) => {
  const key = String(name).toUpperCase();
  const kind = String(type).toUpperCase();
  if (kind === 'MAINNET' && (key === 'BLOXBERG' || key === 'POLYGON')) throw pox10Error(key, kind);
  const entry = ECNetworkTable[key] && ECNetworkTable[key][kind];
  if (!entry) throw new Error(`${name} ${type} is not a network of this release`);
  return { ...entry, networkKey: key, type: kind };
};

// The network a constructor's word names: { entry } of the testnet whose
// TESTNET_ADDRESS it is, the shared word of the IoTeX and LitVM testnets
// told apart by `chainId`; { provisional: true } for the shared word without
// a chain id; null for a word the table does not hold. A 1.x word throws
// pox10Error.
export const resolveNetworkWord = (networkAddress, chainId) => {
  const word = String(networkAddress || '').toLowerCase();
  for (const key of ['BLOXBERG', 'POLYGON']) {
    if (word === ECAddress[key].MAINNET_ADDRESS.toLowerCase()) throw pox10Error(key, 'MAINNET');
  }
  const keys = Object.keys(ECAddress).filter((key) => ECAddress[key].TESTNET_ADDRESS.toLowerCase() === word);
  if (keys.length === 0) return null;
  const chosen = keys.length === 1 ? keys[0] : keys.find((key) => ECNetworkTable[key].TESTNET.chainId === Number(chainId));
  if (!chosen) return chainId ? null : { provisional: true };
  return { entry: networkEntry(chosen, 'TESTNET') };
};

export const ZERO_CHECKSUM = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export const ECError = {
  PARSE_ERROR: 'EtnyParseError',
  IPFS_DOWNLOAD_ERROR: 'ECIPFSDownloadError',
  // No node placed an order on the DO request within the wait; the request
  // was cancelled and its escrow is in the wallet's balance inside the PoX.
  NO_NODE: 'ECNoNodeError',
  // The runner was closed (close()): no further send, and the wait ended.
  CLOSED: 'ECClosedError'
};


export const  ECLog = {
    ERROR: 1,
    WARNING: 2,
    INFO: 3,
    DEBUG: 4,
};
