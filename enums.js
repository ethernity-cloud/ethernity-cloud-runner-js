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
  43: 'TERMINATED'
};

// Name for a task code, tolerant of codes newer than this runner.
export const taskStatusName = (code) => {
  const n = parseInt(code, 10);
  return ECOrderTaskStatus[n] !== undefined ? ECOrderTaskStatus[n] : `UNKNOWN_${code}`;
};

// Task codes attributed to the node operator rather than the submitted code:
// the node did not relay signed state commits (37), withheld session input or
// output rows (39), or was provisioned by a CAS whose self-attestation failed
// the ValidatorRegistry checks (40). The escrow for such orders is refunded by
// the validator, so resubmitting the same task as a new DO request is safe and
// is what the runner's retry does. 38 (per-run commit cap) is a dApp-side
// fault and is not refunded.
export const OPERATOR_FAULT_CODES = [37, 39, 40];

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
    TESTNET: 8995,
    TESTNET_POX10: 8995,
    MAINNET: 8995
  },
  POLYGON: {
    TESTNET: 80002,
    AMOY_POX10: 80002,
    MAINNET: 137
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

export const ECNetworkByChainIdDictionary = {
  8995: 'bloxberg',
  80002: 'amoy',
  137: 'matic',
  4690: 'iotex',
  11155111: 'sepolia',
  4441: 'litvm'
};

// An -unsafe network: a network type ending in _UNSAFE, with the chain and
// contracts of the type it is named after and the trustedzones that run without
// a CAS, whose names end in -unsafe. The runner runs an -unsafe trustedzone only
// on an -unsafe network, chosen with setNetwork(), and no other trustedzone there.
export const UNSAFE_NETWORK_SUFFIX = '_UNSAFE';
export const UNSAFE_TRUSTEDZONE_SUFFIX = '-unsafe';

// A PoX 1.0 testnet network: a copy of the mainnet's PoX 1.0 contracts on the
// testnet's chain, beside the testnet's PoX 2.0 network (the type TESTNET).
// The runner uses it as it uses the mainnet it copies. Its type is TESTNET_POX10
// under BLOXBERG and AMOY_POX10 under POLYGON; its descriptor is its entry of
// ECPox10TestnetConfig, and its trustedzones are the *_RUNNER_<type> entries of
// ECRunner, which run on no other network. Each has an -unsafe network, the
// type <type>_UNSAFE (TESTNET_POX10_UNSAFE, AMOY_POX10_UNSAFE): the same
// descriptor, with the trustedzones of the *_RUNNER_<type>_UNSAFE entries of
// ECRunner, which run without a CAS and on no other network.
export const ECNetwork = {
  BLOXBERG: {
    TESTNET: 'Bloxberg TESTNET',
    TESTNET_UNSAFE: 'Bloxberg TESTNET_UNSAFE',
    TESTNET_POX10: 'Bloxberg TESTNET_POX10',
    TESTNET_POX10_UNSAFE: 'Bloxberg TESTNET_POX10_UNSAFE',
    MAINNET: 'Bloxberg MAINNET'
  },
  POLYGON: {
    TESTNET: 'Polygon TESTNET',
    TESTNET_UNSAFE: 'Polygon TESTNET_UNSAFE',
    AMOY_POX10: 'Polygon AMOY_POX10',
    AMOY_POX10_UNSAFE: 'Polygon AMOY_POX10_UNSAFE',
    MAINNET: 'Polygon MAINNET'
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

export const ECRunner = {
  BLOXBERG: {
    PYNITHY_RUNNER_TESTNET: 'etny-pynithy-testnet',
    NODENITHY_RUNNER_TESTNET: 'etny-nodenithy-testnet',
    PYNITHY_RUNNER_TESTNET_UNSAFE: 'etny-pynithy-testnet-unsafe',
    NODENITHY_RUNNER_TESTNET_UNSAFE: 'etny-nodenithy-testnet-unsafe',
    PYNITHY_RUNNER_TESTNET_POX10: 'etny-pynithy-testnet-pox10',
    NODENITHY_RUNNER_TESTNET_POX10: 'etny-nodenithy-testnet-pox10',
    PYNITHY_RUNNER_TESTNET_POX10_UNSAFE: 'etny-pynithy-testnet-pox10-unsafe',
    NODENITHY_RUNNER_TESTNET_POX10_UNSAFE: 'etny-nodenithy-testnet-pox10-unsafe',
    PYNITHY_RUNNER: 'etny-pynithy',
    NODENITHY_RUNNER: 'etny-nodenithy'
  },
  POLYGON: {
    PYNITHY_RUNNER_TESTNET: 'ecld-pynithy-amoy',
    NODENITHY_RUNNER_TESTNET: 'ecld-nodenithy-amoy',
    PYNITHY_RUNNER_TESTNET_UNSAFE: 'ecld-pynithy-amoy-unsafe',
    NODENITHY_RUNNER_TESTNET_UNSAFE: 'ecld-nodenithy-amoy-unsafe',
    PYNITHY_RUNNER_AMOY_POX10: 'ecld-pynithy-amoy-pox10',
    NODENITHY_RUNNER_AMOY_POX10: 'ecld-nodenithy-amoy-pox10',
    PYNITHY_RUNNER_AMOY_POX10_UNSAFE: 'ecld-pynithy-amoy-pox10-unsafe',
    NODENITHY_RUNNER_AMOY_POX10_UNSAFE: 'ecld-nodenithy-amoy-pox10-unsafe',
    PYNITHY_RUNNER: 'ecld-pynithy',
    NODENITHY_RUNNER: 'ecld-nodenithy'
  },
  IOTEX: {
    PYNITHY_RUNNER_TESTNET: 'ecld-pynithy-iotex-testnet',
    NODENITHY_RUNNER_TESTNET: 'ecld-nodenithy-iotex-testnet'
  },
  SEPOLIA: {
    PYNITHY_RUNNER_TESTNET: 'ecld-pynithy-ethereum-sepolia',
    NODENITHY_RUNNER_TESTNET: 'ecld-nodenithy-ethereum-sepolia',
    PYNITHY_RUNNER_TESTNET_UNSAFE: 'ecld-pynithy-ethereum-sepolia-unsafe',
    NODENITHY_RUNNER_TESTNET_UNSAFE: 'ecld-nodenithy-ethereum-sepolia-unsafe'
  },
  LITVM: {
    PYNITHY_RUNNER_TESTNET: 'ecld-pynithy-litvm-testnet',
    NODENITHY_RUNNER_TESTNET: 'ecld-nodenithy-litvm-testnet',
    PYNITHY_RUNNER_TESTNET_UNSAFE: 'ecld-pynithy-litvm-testnet-unsafe',
    NODENITHY_RUNNER_TESTNET_UNSAFE: 'ecld-nodenithy-litvm-testnet-unsafe'
  }
};

// Shared image-registry contract for the whole ECLD family (Polygon + all
// EVM testnets deployed from pox-smart-contract). Bloxberg keeps its own.
const ECLD_IMAGE_REGISTRY = '0x689f3806874d3c8A973f419a4eB24e6fBA7E830F';

export const ECAddress = {
  BLOXBERG: {
    // TESTNET_ADDRESS is the tETNY token: the legacy proxy, which is also the
    // PoX of the orders placed through it and is not served by the PoX 2.0.
    // TESTNET_PROTOCOL_ADDRESS is the testnet's PoX, the PoX 2.0
    // implementation of pox-smart-contract-litvm deployed
    // 2026-11-18, whose compute figures are whole GFLOPS, on the
    // EthernityCloudStorage 0xEE3aAa1A7a8C00BeBBb5DfC570F80f6FA12a968d of
    // 2026-11-14; its erc20Address() is the token, and it pulls a DO request's
    // escrow from the client with transferFrom, so the client approves it on
    // the token before the request (runner.checkAllowance). MAINNET_ADDRESS is
    // the ETNY token and the mainnet's PoX in one proxy.
    // TESTNET_POX10_ADDRESS is the testnet's PoX 1.0 network: a copy of the
    // mainnet proxy deployed 2026-11-21, the PoX and its own token (tE10,
    // "PoX10 Test ETNY") in one contract.
    TESTNET_ADDRESS: '0x02882F03097fE8cD31afbdFbB5D72a498B41112c',
    TESTNET_PROTOCOL_ADDRESS: '0x830c781F0352050343211B6BFA83600B3e77647C',
    TESTNET_POX10_ADDRESS: '0x69A7bEB5Da2d3dA711d52E491D71e51296b08745',
    MAINNET_ADDRESS: '0x549A6E06BB2084100148D50F51CF77a3436C3Ae7',
    // The testnet reads ECImageRegistryV3, where its trustedzones and the
    // securelocks published against them are registered: the deployment of
    // 2026-10-06, whose securelock names belong to their publishers. The PoX
    // 1.0 network reads a copy of the mainnet's registry.
    IMAGE_REGISTRY: {
      PYNITHY: {
        TESTNET_ADDRESS: '0xa372a6e1Eb7Fcf343AF6b91E809b900C55001CD1',
        TESTNET_POX10_ADDRESS: '0x7dBC1b591cc3b7136D863bc7430C6Db50E929665',
        MAINNET_ADDRESS: '0x15D73a742529C3fb11f3FA32EF7f0CC3870ACA31'
      },
      NODENITHY: {
        TESTNET_ADDRESS: '0xa372a6e1Eb7Fcf343AF6b91E809b900C55001CD1',
        TESTNET_POX10_ADDRESS: '0x7dBC1b591cc3b7136D863bc7430C6Db50E929665',
        MAINNET_ADDRESS: '0x15D73a742529C3fb11f3FA32EF7f0CC3870ACA31'
      }
    }
  },
  POLYGON: {
    // TESTNET_ADDRESS is the ERC-20 token (tECLD) contract; TESTNET_PROTOCOL_ADDRESS
    // is the PoX protocol contract. Testnet = Polygon Amoy (Mumbai is sunset).
    // The protocol is the PoX 2.0 implementation deployed 2026-11-18,
    // whose compute figures are whole GFLOPS, on the storage and token of the
    // implementations 1.1 0xB8f46D2B943fFbe2A061Ae8be087ef5055AD96A3
    // and 0x1579b37C5a69ae02dDd23263A2b1318DE66a27C3 (a DO request is escrowed
    // by the implementation it was posted through, so only this one is served);
    // its erc20Address() is the token below. The image registry is the
    // ECImageRegistryV3 of 2026-10-28.
    // AMOY_POX10_PROTOCOL_ADDRESS is the PoX of Amoy's PoX 1.0 network: a
    // copy of the mainnet PoX deployed 2026-11-21 on a storage of its own
    // (0x20B9fDBDF3BA99A4FA2e73413AB6f928B73d6734), paid in the token at
    // TESTNET_ADDRESS, with a copy of the mainnet's image registry. That
    // network has no address of its own to construct a runner with: the token
    // is the PoX 2.0 network's (ECPox10TestnetConfig).
    TESTNET_ADDRESS: '0x9927809B61122B2af3f3b3A3303875e0687b8eE3',
    TESTNET_PROTOCOL_ADDRESS: '0xd1182deA61CDa785C320cdBE5888EaC4178cAAF2',
    AMOY_POX10_PROTOCOL_ADDRESS: '0x9Aad82557c84c11C4031382d8Bf2cacF8f256a02',
    MAINNET_ADDRESS: '0xc6920888988cAcEeA7ACCA0c96f2D65b05eE22Ba',
    MAINNET_PROTOCOL_ADDRESS: '0x439945BE73fD86fcC172179021991E96Beff3Cc4',
    IMAGE_REGISTRY: {
      PYNITHY: {
        TESTNET_ADDRESS: '0x0C0f52ebd72cd2d2cBe94F385c9e23cec528b706',
        AMOY_POX10_ADDRESS: '0xa2EE2a9118d0011AF05a6196c862D37d8c29F8eC',
        MAINNET_ADDRESS: ECLD_IMAGE_REGISTRY
      },
      NODENITHY: {
        TESTNET_ADDRESS: '0x0C0f52ebd72cd2d2cBe94F385c9e23cec528b706',
        AMOY_POX10_ADDRESS: '0xa2EE2a9118d0011AF05a6196c862D37d8c29F8eC',
        MAINNET_ADDRESS: ECLD_IMAGE_REGISTRY
      }
    }
  },
  IOTEX: {
    // ECLD-family token shared across the EVM testnets.
    TESTNET_ADDRESS: '0x95Aa17fCFaAB75e8ed7d7DF218045795dCeB9c50',
    TESTNET_PROTOCOL_ADDRESS: '0xD56385A97413Ed80E28B1b54A193b98F2C49c975',
    IMAGE_REGISTRY: {
      PYNITHY: { TESTNET_ADDRESS: '0xa7467A6391816be9367a1cC52E0ef0c15FfE3cCC' },
      NODENITHY: { TESTNET_ADDRESS: '0xa7467A6391816be9367a1cC52E0ef0c15FfE3cCC' }
    }
  },
  SEPOLIA: {
    // Ethereum Sepolia: the PoX is the EthernityImplementationV2 1.1 of
    // 2026-10-14, the one Sepolia's CAS set validates orders on; the token is
    // that family's own tECLD (the previous family's 0x95Aa17fC... is the
    // address IoTeX and LitVM still use), and the image registry is the
    // ECImageRegistryV3 of the same day.
    TESTNET_ADDRESS: '0x2E27677fb67531eb09134fE331C27899f87ADe10',
    TESTNET_PROTOCOL_ADDRESS: '0x798975F9FdD90A21Cb11Ac26F1377e1542c58f9c',
    IMAGE_REGISTRY: {
      PYNITHY: { TESTNET_ADDRESS: '0xa7E43a269E3307cf9d246b07df2B89CAA1b4C42F' },
      NODENITHY: { TESTNET_ADDRESS: '0xa7E43a269E3307cf9d246b07df2B89CAA1b4C42F' }
    }
  },
  LITVM: {
    // LitVM LiteForge: the PoX is the EthernityImplementationV2 1.1 of
    // 2026-10-11, the one LitVM's CAS set validates orders on; the token and
    // the image registry are the Sepolia-family deployments on chain 4441.
    TESTNET_ADDRESS: '0x95Aa17fCFaAB75e8ed7d7DF218045795dCeB9c50',
    TESTNET_PROTOCOL_ADDRESS: '0xE35991de1f2A435e29E70406FA2781b1AffCb168',
    // The ECImageRegistryV3 of 2026-10-12.
    IMAGE_REGISTRY: {
      PYNITHY: { TESTNET_ADDRESS: '0xAf8Ce29103E1f59feDD49688ff070Ffc2346AF1D' },
      NODENITHY: { TESTNET_ADDRESS: '0xAf8Ce29103E1f59feDD49688ff070Ffc2346AF1D' }
    }
  }
};

export const ECNetworkName = {
  BLOXBERG: 'bloxberg',
  AMOY: 'amoy',
  POLYGON: 'matic',
  IOTEX: 'iotex',
  SEPOLIA: 'sepolia',
  LITVM: 'litvm',
  OTHER: 'other'
};

export const ECNetworkNameDictionary = {
  [ECAddress.BLOXBERG.MAINNET_ADDRESS]: 'bloxberg',
  [ECAddress.BLOXBERG.TESTNET_ADDRESS]: 'bloxberg',
  [ECAddress.BLOXBERG.TESTNET_POX10_ADDRESS]: 'bloxberg',
  [ECAddress.POLYGON.MAINNET_ADDRESS]: 'matic',
  [ECAddress.POLYGON.TESTNET_ADDRESS]: 'amoy',
  [ECAddress.IOTEX.TESTNET_ADDRESS]: 'iotex',
  [ECAddress.SEPOLIA.TESTNET_ADDRESS]: 'sepolia',
  [ECAddress.LITVM.TESTNET_ADDRESS]: 'litvm'
};

export const ECNetworkName1Dictionary = {
  [ECAddress.BLOXBERG.MAINNET_ADDRESS]: 'BLOXBERG',
  [ECAddress.BLOXBERG.TESTNET_ADDRESS]: 'BLOXBERG',
  [ECAddress.BLOXBERG.TESTNET_POX10_ADDRESS]: 'BLOXBERG',
  [ECAddress.POLYGON.MAINNET_ADDRESS]: 'POLYGON',
  [ECAddress.POLYGON.TESTNET_ADDRESS]: 'AMOY',
  [ECAddress.IOTEX.TESTNET_ADDRESS]: 'IOTEX',
  [ECAddress.SEPOLIA.TESTNET_ADDRESS]: 'SEPOLIA',
  [ECAddress.LITVM.TESTNET_ADDRESS]: 'LITVM'
};

// ---------------------------------------------------------------------------
// Network resolver
//
// Historically the runner branched on `networkAddress` (the ERC-20 token
// address) with 2-network switch statements (Bloxberg / Polygon). Adding the
// ECLD-family EVM testnets (Amoy / IoTeX / Sepolia / LitVM) makes that
// unmaintainable, so every network is described once, here, keyed by its token
// address. `resolveNetworkConfig(networkAddress)` returns that descriptor and
// the runner/contracts consume it instead of hardcoding pairs.
//
//   family:          'bloxberg' (the ETNY token, EtnyContract) or 'ecld' (the
//                    ECLD token, EcldContract): the token contract the task is
//                    paid with.
//   tokenName:       the token's name in the runner's messages (tETNY, ETNY,
//                    tECLD, ECLD), as the Python runner's TOKEN_NAME names it;
//                    tE10, the token's symbol, on the bloxberg testnet's PoX
//                    1.0 network.
//   protocolAddress: the PoX contract. Equal to the token address where the
//                    PoX is the token's own proxy (bloxberg mainnet and the
//                    bloxberg testnet's PoX 1.0 network), read with the
//                    legacy ABI; otherwise an EthernityImplementationV2
//                    apart from the token (the ecld family, the bloxberg
//                    testnet), read with the V2 ABI, which pulls a DO request's
//                    escrow with transferFrom and is approved on the token
//                    before the request (hasSeparateProtocol,
//                    runner.checkAllowance).
//   imageRegistry:   { PYNITHY, NODENITHY } on-chain Image Registry addresses.
//   isMainnet:       production network (CAS attestation, real funds).
//   networkName:     short name returned by getNetworkName() (chain-id dict).
//   agentNetwork:    the network's name in the node agent (mvp-pox-node
//                    config.py), which is its segment of the bootnode's payload
//                    intake route, POST /payload/<agentNetwork>/<doRequestId>/<cid>.
//                    Carried only by the networks the public intake serves in
//                    this release: the Bloxberg testnet, Polygon Amoy, LitVM
//                    LiteForge and Ethereum Sepolia (each with its -unsafe twin,
//                    which the intake takes under the same route). A run on a
//                    descriptor without it has no default storage and is refused
//                    before any transaction until initializeStorage() is called
//                    (runner.initializeDefaultStorage).
//
// The descriptors of the PoX 1.0 testnet networks (ECPox10TestnetConfig) also
// carry:
//   networkType:     the type setNetwork() names the network by,
//                    TESTNET_POX10 under BLOXBERG and AMOY_POX10 under POLYGON.
//                    A descriptor without it is of the type MAINNET or TESTNET
//                    by isMainnet (networkTypeOf).
//   tokenAddress:    the token the network is paid with, which is the address
//                    a runner on the network is constructed with.
//   faucet:          how a wallet short of a request's escrow gets the token
//                    (runner.checkWalletBalance, runner.getTokensFromFaucet).
//                    { below, amount }, in tokens, where the token's faucet()
//                    mints `amount` to a caller holding less than `below` and
//                    nothing to any other caller: the runner draws it. null
//                    where the token has no faucet(): the wallet is funded by
//                    a transfer from the owner of the network's contracts.
// ---------------------------------------------------------------------------
export const ECNetworkConfig = {
  [ECAddress.BLOXBERG.TESTNET_ADDRESS]: {
    family: 'bloxberg',
    tokenName: 'tETNY',
    protocolAddress: ECAddress.BLOXBERG.TESTNET_PROTOCOL_ADDRESS,
    imageRegistry: {
      PYNITHY: ECAddress.BLOXBERG.IMAGE_REGISTRY.PYNITHY.TESTNET_ADDRESS,
      NODENITHY: ECAddress.BLOXBERG.IMAGE_REGISTRY.NODENITHY.TESTNET_ADDRESS
    },
    isMainnet: false,
    networkName: 'bloxberg',
    networkKey: 'BLOXBERG',
    agentNetwork: 'bloxberg_testnet'
  },
  [ECAddress.BLOXBERG.MAINNET_ADDRESS]: {
    family: 'bloxberg',
    tokenName: 'ETNY',
    protocolAddress: ECAddress.BLOXBERG.MAINNET_ADDRESS,
    imageRegistry: {
      PYNITHY: ECAddress.BLOXBERG.IMAGE_REGISTRY.PYNITHY.MAINNET_ADDRESS,
      NODENITHY: ECAddress.BLOXBERG.IMAGE_REGISTRY.NODENITHY.MAINNET_ADDRESS
    },
    isMainnet: true,
    networkName: 'bloxberg',
    networkKey: 'BLOXBERG'
  },
  [ECAddress.POLYGON.MAINNET_ADDRESS]: {
    family: 'ecld',
    tokenName: 'ECLD',
    protocolAddress: ECAddress.POLYGON.MAINNET_PROTOCOL_ADDRESS,
    imageRegistry: {
      PYNITHY: ECAddress.POLYGON.IMAGE_REGISTRY.PYNITHY.MAINNET_ADDRESS,
      NODENITHY: ECAddress.POLYGON.IMAGE_REGISTRY.NODENITHY.MAINNET_ADDRESS
    },
    isMainnet: true,
    networkName: 'matic',
    networkKey: 'POLYGON'
  },
  [ECAddress.POLYGON.TESTNET_ADDRESS]: {
    family: 'ecld',
    tokenName: 'tECLD',
    protocolAddress: ECAddress.POLYGON.TESTNET_PROTOCOL_ADDRESS,
    imageRegistry: {
      PYNITHY: ECAddress.POLYGON.IMAGE_REGISTRY.PYNITHY.TESTNET_ADDRESS,
      NODENITHY: ECAddress.POLYGON.IMAGE_REGISTRY.NODENITHY.TESTNET_ADDRESS
    },
    isMainnet: false,
    networkName: 'amoy',
    networkKey: 'POLYGON',
    agentNetwork: 'polygon_amoy'
  }
};

// IOTEX and LITVM share the same tECLD address (0x95Aa17fC..., Sepolia's too
// until its family of 2026-10-14), so these testnets cannot be keyed by token
// address alone. They are resolved by (chainId) at runtime; see
// resolveNetworkConfig. Their descriptors:
export const ECEcldTestnetConfig = {
  4690: {
    family: 'ecld',
    tokenName: 'tECLD',
    protocolAddress: ECAddress.IOTEX.TESTNET_PROTOCOL_ADDRESS,
    imageRegistry: {
      PYNITHY: ECAddress.IOTEX.IMAGE_REGISTRY.PYNITHY.TESTNET_ADDRESS,
      NODENITHY: ECAddress.IOTEX.IMAGE_REGISTRY.NODENITHY.TESTNET_ADDRESS
    },
    isMainnet: false,
    networkName: 'iotex',
    networkKey: 'IOTEX'
  },
  11155111: {
    family: 'ecld',
    tokenName: 'tECLD',
    protocolAddress: ECAddress.SEPOLIA.TESTNET_PROTOCOL_ADDRESS,
    imageRegistry: {
      PYNITHY: ECAddress.SEPOLIA.IMAGE_REGISTRY.PYNITHY.TESTNET_ADDRESS,
      NODENITHY: ECAddress.SEPOLIA.IMAGE_REGISTRY.NODENITHY.TESTNET_ADDRESS
    },
    isMainnet: false,
    networkName: 'sepolia',
    networkKey: 'SEPOLIA',
    agentNetwork: 'ethereum_sepolia'
  },
  4441: {
    family: 'ecld',
    tokenName: 'tECLD',
    protocolAddress: ECAddress.LITVM.TESTNET_PROTOCOL_ADDRESS,
    imageRegistry: {
      PYNITHY: ECAddress.LITVM.IMAGE_REGISTRY.PYNITHY.TESTNET_ADDRESS,
      NODENITHY: ECAddress.LITVM.IMAGE_REGISTRY.NODENITHY.TESTNET_ADDRESS
    },
    isMainnet: false,
    networkName: 'litvm',
    networkKey: 'LITVM',
    agentNetwork: 'litvm_liteforge'
  }
};

// The ERC-20 token address shared by the ECLD-family testnets deployed from
// pox-smart-contract by the same wallet (IoTeX / LitVM; Sepolia's too until its
// family of 2026-10-14). It cannot be mapped to a single network, so it
// resolves to a provisional descriptor until a chainId is known.
export const ECLD_SHARED_TESTNET_TOKEN = ECAddress.IOTEX.TESTNET_ADDRESS;

// Provisional descriptor for the shared-token ECLD testnets before the chainId
// is known. Enough to build the token contract (EcldContract) in the sync
// constructor; the protocol/registry are finalised by resolveNetworkContext().
const ECLD_PROVISIONAL_CONFIG = {
  family: 'ecld',
  tokenName: 'tECLD',
  protocolAddress: undefined,
  imageRegistry: { PYNITHY: undefined, NODENITHY: undefined },
  isMainnet: false,
  networkName: undefined,
  networkKey: undefined,
  provisional: true
};

// The PoX 1.0 testnet networks, by ECRunner key: on the bloxberg testnet a
// copy of bloxberg mainnet's PoX 1.0 contracts, on Polygon Amoy a copy of
// Polygon mainnet's, both deployed 2026-11-21. Each is described as the
// mainnet it copies is: the bloxberg copy's PoX is its own token, read with
// the legacy ABI; the Amoy copy's PoX is apart from its token, read with the
// V2 ABI and approved on the token before a request. Neither carries an
// agentNetwork.
//
// The bloxberg copy's token (tE10) is its own, so the token address names the
// network. The Amoy copy is paid in the test ECLD the Amoy PoX 2.0 network of
// ECNetworkConfig is paid in, on the same chain, so neither the token address
// nor the chain id tells the two apart: a runner constructed with that token
// is on the PoX 2.0 network until setNetwork('POLYGON', 'AMOY_POX10') names
// this one (resolveNetworkConfig).
//
// The -unsafe network of each, setNetwork('BLOXBERG', 'TESTNET_POX10_UNSAFE')
// and setNetwork('POLYGON', 'AMOY_POX10_UNSAFE'), has its entry's descriptor:
// the same chain, PoX, token and V1 image registry, on which its trustedzones
// (ECRunner's *_RUNNER_<type>_UNSAFE entries) are registered with
// certificates they sign themselves from their measurement.
export const ECPox10TestnetConfig = {
  BLOXBERG: {
    family: 'bloxberg',
    tokenName: 'tE10',
    tokenAddress: ECAddress.BLOXBERG.TESTNET_POX10_ADDRESS,
    protocolAddress: ECAddress.BLOXBERG.TESTNET_POX10_ADDRESS,
    imageRegistry: {
      PYNITHY: ECAddress.BLOXBERG.IMAGE_REGISTRY.PYNITHY.TESTNET_POX10_ADDRESS,
      NODENITHY: ECAddress.BLOXBERG.IMAGE_REGISTRY.NODENITHY.TESTNET_POX10_ADDRESS
    },
    isMainnet: false,
    networkName: 'bloxberg',
    networkKey: 'BLOXBERG',
    networkType: 'TESTNET_POX10',
    faucet: null
  },
  POLYGON: {
    family: 'ecld',
    tokenName: 'tECLD',
    tokenAddress: ECAddress.POLYGON.TESTNET_ADDRESS,
    protocolAddress: ECAddress.POLYGON.AMOY_POX10_PROTOCOL_ADDRESS,
    imageRegistry: {
      PYNITHY: ECAddress.POLYGON.IMAGE_REGISTRY.PYNITHY.AMOY_POX10_ADDRESS,
      NODENITHY: ECAddress.POLYGON.IMAGE_REGISTRY.NODENITHY.AMOY_POX10_ADDRESS
    },
    isMainnet: false,
    networkName: 'amoy',
    networkKey: 'POLYGON',
    networkType: 'AMOY_POX10',
    faucet: { below: 100, amount: 1000 }
  }
};

// Whether `cfg` is the descriptor of a PoX 1.0 testnet network: an entry of
// ECPox10TestnetConfig.
export const isPox10Testnet = (cfg) => Object.values(ECPox10TestnetConfig).includes(cfg);

// The PoX 1.0 testnet network paid with the token at `tokenAddress`, or
// undefined; with `networkType`, the one of that type among them.
const pox10ConfigOf = (tokenAddress, networkType) =>
  Object.values(ECPox10TestnetConfig).find((cfg) =>
    cfg.tokenAddress === tokenAddress && (networkType === undefined || cfg.networkType === networkType));

// The network type a descriptor is named by in setNetwork(): its networkType
// (a PoX 1.0 testnet network), else MAINNET or TESTNET by isMainnet.
export const networkTypeOf = (cfg) => cfg.networkType || (cfg.isMainnet ? 'MAINNET' : 'TESTNET');

// The network type an -unsafe type is named after (`type` without
// UNSAFE_NETWORK_SUFFIX), and any other type as it is.
export const baseNetworkType = (type) =>
  (typeof type === 'string' && type.endsWith(UNSAFE_NETWORK_SUFFIX) ? type.slice(0, -UNSAFE_NETWORK_SUFFIX.length) : type);

// The two trustedzones ECRunner names under `key` for the network type
// `type`: [pynithy, nodenithy].
export const trustedZonesOf = (key, type) =>
  [ECRunner[key][`PYNITHY_RUNNER_${type}`], ECRunner[key][`NODENITHY_RUNNER_${type}`]];

// { key, type } of the PoX 1.0 testnet network, or of its -unsafe network,
// whose trustedzone `trustedZone` is: the ECRunner key and the network type
// (TESTNET_POX10, TESTNET_POX10_UNSAFE, AMOY_POX10, AMOY_POX10_UNSAFE).
// Undefined for the trustedzone of any other network.
export const pox10ZoneNetwork = (trustedZone) => {
  for (const [key, cfg] of Object.entries(ECPox10TestnetConfig)) {
    for (const type of [cfg.networkType, `${cfg.networkType}${UNSAFE_NETWORK_SUFFIX}`]) {
      if (trustedZonesOf(key, type).includes(trustedZone)) return { key, type };
    }
  }
  return undefined;
};

// The ECRunner key of the PoX 1.0 testnet network whose trustedzone, or whose
// -unsafe network's trustedzone, `trustedZone` is, or undefined for the
// trustedzone of any other network.
export const pox10NetworkOf = (trustedZone) => {
  const home = pox10ZoneNetwork(trustedZone);
  return home && home.key;
};

/**
 * Resolve a network descriptor from the token `networkAddress`, optionally
 * disambiguated by `chainId` for the ECLD-family testnets that share a token
 * address (IoTeX / LitVM). Sepolia's token is its own since 2026-10-14 and
 * names its descriptor directly. When the shared token is used without a
 * chainId, returns a provisional ECLD descriptor (protocol/registry unresolved)
 * so the token contract can still be built; call again with a chainId to get the
 * full descriptor. Returns undefined for genuinely unknown networks.
 *
 * `networkType` is the type setNetwork() named, if any. The type of a PoX 1.0
 * testnet network (an entry of ECPox10TestnetConfig carries it), and the type
 * of its -unsafe network, resolve the network of that type paid with the
 * token (undefined when the token pays for none), whatever else the token and
 * the chain id name; every other type, and none, resolves as the token and
 * the chain id do. A token only a PoX 1.0 testnet network is paid with names
 * that network without a type.
 */
export function resolveNetworkConfig(networkAddress, chainId, networkType) {
  const baseType = baseNetworkType(networkType);
  if (Object.values(ECPox10TestnetConfig).some((cfg) => cfg.networkType === baseType)) {
    return pox10ConfigOf(networkAddress, baseType);
  }
  if (chainId && ECEcldTestnetConfig[chainId]) return ECEcldTestnetConfig[chainId];
  const direct = ECNetworkConfig[networkAddress];
  if (direct) return direct;
  if (networkAddress === ECAddress.SEPOLIA.TESTNET_ADDRESS) return ECEcldTestnetConfig[ECNetworkByChainId.SEPOLIA.TESTNET];
  if (networkAddress === ECLD_SHARED_TESTNET_TOKEN) return ECLD_PROVISIONAL_CONFIG;
  return pox10ConfigOf(networkAddress);
}

// Whether the descriptor's PoX is a contract apart from the token at
// `tokenAddress`. Such a PoX is an EthernityImplementationV2 (the ecld family,
// the bloxberg testnet's PoX 2.0 deployed 2026-11-18): it pulls a DO request's
// escrow from the client with transferFrom, so the runner approves it on the
// token before the request and reads it with the V2 ABI. Where the PoX is the
// token's own proxy (bloxberg mainnet and the bloxberg testnet's PoX 1.0
// network) the request takes the escrow in the same call and the proxy is
// read with the legacy ABI. False while the protocol address is unresolved (a
// shared-token testnet before its chainId is known).
export const hasSeparateProtocol = (cfg, tokenAddress) =>
  Boolean(cfg && cfg.protocolAddress && tokenAddress) &&
  cfg.protocolAddress.toLowerCase() !== String(tokenAddress).toLowerCase();

export const ZERO_CHECKSUM = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export const ECError = {
  PARSE_ERROR: 'EtnyParseError',
  IPFS_DOWNLOAD_ERROR: 'ECIPFSDownloadError',
  // No node placed an order on the DO request within the wait; the request
  // was cancelled and its escrow returned.
  NO_NODE: 'ECNoNodeError'
};


export const  ECLog = {
    ERROR: 1,
    WARNING: 2,
    INFO: 3,
    DEBUG: 4,
};
