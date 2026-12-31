// A whole PoX 2.0 deployment on the stand-in chain (chainStandIn.js): the
// token, the PoX, the pricing, the reader, the matching and its reader, the
// image registry, the approvals contract, the state registry, the
// validators' registry and key store, with the images and key sets of
// key-set.json; and a runner of the bloxberg testnet on it whose key the
// program holds, its clock the test's.
import { ethers } from 'ethers';
import { Chain, Revert, TestClock } from './chainStandIn.js';
import { poxModel, stateRegistryModel, tokenModel } from './poxModels.js';
import { APPROVALS_ABI, MATCHING_ABI, MATCH_READER_ABI, PRICING_ABI, READER_ABI, REGISTRY_ABI } from '../../contract/abi/poxAbi.js';
import { KEY_STORE_ABI, VALIDATOR_REGISTRY_KEY_STORE_ABI, keySetRecordName } from '../../keySet.js';
import EthernityCloudRunner from '../../runner.js';
import { ECAddress } from '../../enums.js';

export const KEY = `0x${'11'.repeat(32)}`;
export const WALLET = new ethers.Wallet(KEY).address;
export const POX = ECAddress.BLOXBERG.TESTNET_PROTOCOL_ADDRESS;
export const TOKEN = ECAddress.BLOXBERG.TESTNET_ADDRESS;
const at = (n) => ethers.getAddress(`0x${n.repeat(40)}`);
export const NAMED = {
  imageRegistry: at('a'), stateRegistry: at('b'), approvals: at('c'), matching: at('d'), pricing: at('e'), reader: at('f'),
  reservationBroker: at('9')
};
export const MATCH_READER = at('8');
export const VALIDATOR_REGISTRY = at('7');
export const KEY_STORE = at('6');
export const SECURELOCK = 'demo';
export const TRUSTEDZONE = 'etny-pynithy-testnet-pox20';
export const IMAGE_CID = 'bafkreisecurelockimageofthetestworldxxxxxxxxxxxxxxxxxxxxxxx';
export const ZONE_CID = 'bafkreitrustedzoneimageofthetestworldxxxxxxxxxxxxxxxxxxxxxx';
export const COMPOSE_CID = 'QmComposeOfTheTestWorld';

// The pricing's params(): gflopsMax 6,400, maxOrderHours 168 and
// gflopsMaxDefault 400, the figures of the bloxberg testnet's deployment of
// 2026-12-22.
export const PARAMS = [10n ** 15n, 10n ** 16n, 5000n, 1n, 1n, 1n, 1, 1, 100, 6400, 3600, 168, 24, 0n, 3600, 10, 24, 400];

const model = (abi, state, views, sends = {}) => ({ iface: new ethers.Interface(abi), state, views, sends });

// A parameter set of the matching: claims `claims`, fileMaxBytes `fileMax`,
// the limit of a final result in seconds `limit` (limitSeconds, above 0 as
// in every set of the chain: by default the bloxberg testnet's row of
// result-fields.json v6.limits.networks), the run's allowance `allowance`
// ([seconds, blocks]: by default those of the first set of the bloxberg
// testnet's deployment of 2026-12-22), in force from `effectAt`.
export const parameterSet = ({ effectAt = 0, claims = false, fileMax = 104857600, startTimeout = 900, limit = 600, allowance = [600, 10] } = {}) => {
  const set = Array(40).fill(0);
  set[0] = effectAt;
  set[1] = claims;
  set[18] = startTimeout;
  set[30] = 20971520;
  set[31] = fileMax;
  set[32] = limit;
  [set[36], set[37]] = allowance;
  return set;
};

// The escrow the PoX takes for an add: the work of the bid over the ceiling
// or the pricing's default, the fees of 5, 2 and the publishers' per cent,
// and the chain fee of the world for the add's terms, a session's where its
// input string names one (world.chainFeeOf).
const escrowOfAdd = (world) => (args, s, ctx) => {
  const [, maxGflops, duration, , bid, relaysPerHour, gasLevel, commits, newKeys, , , metadata3] = args;
  const gflops = BigInt(maxGflops) || BigInt(ctx.model(NAMED.pricing).state.params[17]);
  const work = (BigInt(bid) * gflops * BigInt(duration)) / 100n;
  const [t, sl] = world.publisherFees;
  const chainFee = world.chainFeeOf(relaysPerHour, duration, gasLevel, String(metadata3).startsWith('v4s:'), commits, newKeys);
  return work + (work * 5n) / 100n + (work * 2n) / 100n + (work * BigInt(t)) / 100n + (work * BigInt(sl)) / 100n + chainFee;
};

// `chainId` and `pox`: the chain and the PoX's address, the runner given
// them as the deployment's contracts where the PoX is not the bloxberg
// testnet's.
export const runnerWorld = ({ keySets, matching = true, version = '2.0', token = TOKEN, suites = 2, chainId = 8995, pox: poxAddress = POX } = {}) => {
  const clock = new TestClock();
  const chain = new Chain(clock, chainId);
  const world = { clock, chain, publisherFees: [10, 0], chainFee: 10n ** 15n, sessionFee: 10n ** 14n, relayFee: 10n ** 13n, price: 5n * 10n ** 18n };
  // The chain fee of a request's terms: chainFee, and sessionFee more for a
  // session's request and relayFee more for each row an hour buys. Each
  // asking of chainFeeOf is kept in chainFeesAsked as [relaysPerHour, hours,
  // gasLevel, session, commits, newKeys].
  world.chainFeeOf = (relaysPerHour, hours, gasLevel, session, commits, newKeys) =>
    world.chainFee + (session ? world.sessionFee : 0n) + BigInt(relaysPerHour) * world.relayFee;
  world.chainFeesAsked = [];
  const tokenModelOf = chain.deploy(TOKEN, tokenModel());
  tokenModelOf.state.balances[WALLET.toLowerCase()] = 10n ** 24n;
  const named = { ...NAMED, matching: matching ? NAMED.matching : ethers.ZeroAddress };
  const pox = chain.deploy(poxAddress, poxModel({ address: poxAddress, token, escrow: escrowOfAdd(world), version, suites, named }));
  Object.assign(pox.views, {
    NETWORK_FEE_PERCENT: () => 5,
    VALIDATOR_FEE_PERCENT: () => 2,
    publisherFees: () => world.publisherFees,
    chainFeeOf: (s, [relaysPerHour, hours, gasLevel, session, commits, newKeys]) => {
      world.chainFeesAsked.push([Number(relaysPerHour), Number(hours), BigInt(gasLevel), Boolean(session), Number(commits), Number(newKeys)]);
      return [world.chainFeeOf(relaysPerHour, hours, gasLevel, session, commits, newKeys), 0n, 21000n];
    },
    recordOf: (s, [node]) => (s.nodes && s.nodes[node.toLowerCase()] ? s.nodes[node.toLowerCase()].record : [0n, 0, 0, 0, false, 0, ethers.ZeroHash, []]),
    nodeTermsOf: (s, [node]) => (s.nodes && s.nodes[node.toLowerCase()] ? s.nodes[node.toLowerCase()].terms : [false, false, 0, 0, false, 0n, 0, false])
  });
  world.pricing = chain.deploy(NAMED.pricing, model(PRICING_ABI, { params: PARAMS, baseFee: false }, { params: (s) => [s.params], hasBaseFee: (s) => s.baseFee }));
  // The reader: its quote, each order's settlementOf from `settlements`,
  // which a test fills, for an order no test filled zeros with the outcome 4
  // of an order of the PoX that was rejected, else 0 (the PoX's reader's
  // answer of an order it does not hold), and cheapestOffer over
  // the PoX's offers as PoxReader.cheapestOffer reads them: among DP
  // requests fromId to fromId + count - 1 (or the last), the AVAILABLE one
  // whose every resource is at least the ask's and whose GFLOPS are at most
  // maxGflops (0: any), the lowest tip, between equal tips the lowest id;
  // zeros where none is.
  world.reader = chain.deploy(NAMED.reader, model(READER_ABI, { settlements: {} }, {
    quote: () => [world.price, 0n, 0n, 0n, 0n, 0n, 0n, PARAMS],
    settlementOf: (s, [id], ctx) => {
      const order = ctx.model(poxAddress).state.orders[Number(id)];
      return s.settlements[Number(id)] || [0, 0n, 0n, 0n, 0n, order && order.outcome === 4 ? 4 : 0];
    },
    cheapestOffer: (s, [fromId, count, ask, maxGflops], ctx) => {
      const { offers } = ctx.model(poxAddress).state;
      let best = [0n, 0n, 0];
      for (let id = Number(fromId); id < Math.min(Number(fromId) + Number(count), offers.length); id += 1) {
        const { resources, tip, available } = offers[id];
        if (!available || resources.some((have, i) => have < Number(ask[i]))) continue;
        if (Number(maxGflops) && resources[6] > Number(maxGflops)) continue;
        if (best[2] === 0 || tip < best[1]) best = [BigInt(id), tip, resources[6]];
      }
      return best;
    }
  }));
  if (matching) {
    chain.deploy(NAMED.matching, model(MATCHING_ABI, { claims: false, sets: [parameterSet()], marked: {}, banned: {} }, {
      claimsOn: (s) => s.claims,
      imageHealth: (s, [key]) => [0, 0, 0, 0, Boolean(s.marked[key])],
      nodeStanding: (s, [node]) => [0, 0, s.banned[node.toLowerCase()] || 0],
      parameterSetCount: (s) => s.sets.length,
      parameterSet: (s, [i]) => [s.sets[Number(i)]],
      reader: () => MATCH_READER
    }));
    chain.deploy(MATCH_READER, model(MATCH_READER_ABI, { minBid: 4n * 10n ** 18n }, {
      bidQuoteFor: (s) => [1, s.minBid, 0n, 0, 0n, true]
    }));
  }
  const images = keySets ? keySets.vectors.images : null;
  // The registry's images: the securelock's and the trustedzone's newest;
  // the key set of each image by its CID (keySetOf); the builds of a
  // trustedzone's name in their list's order, [CID, certificate] each.
  chain.deploy(NAMED.imageRegistry, model(REGISTRY_ABI, {
    records: { [IMAGE_CID]: [1, 7, true, 2, false, 0, ethers.ZeroHash, ethers.ZeroHash] },
    epc: { [IMAGE_CID]: 2 },
    image: [IMAGE_CID, 'image certificate', COMPOSE_CID],
    zone: [ZONE_CID, images ? 'zone certificate' : '', ''],
    keySetOf: images ? { [IMAGE_CID]: images.securelock.value, [ZONE_CID]: images.trustedzone.value } : {},
    builds: {},
    sessions: images ? { securelock: images.securelock.session, trustedzone: images.trustedzone.session } : { securelock: '', trustedzone: '' }
  }, {
    imageRecords: (s, [cid]) => [s.records[cid] || [0, 0, false, 0, false, 0, ethers.ZeroHash, ethers.ZeroHash]],
    imageEpcUnits: (s, [cid]) => s.epc[cid] || 0,
    imageKeySet: (s, [cid]) => (cid === s.image[0] && s.keySetOf[cid] ? s.keySetOf[cid] : '0x'),
    trustedZoneImageKeySet: (s, [cid]) => (cid !== s.image[0] && s.keySetOf[cid] ? s.keySetOf[cid] : '0x'),
    trustedZoneVersionsHash: (s, [name, , index]) => {
      const build = (s.builds[name] || [])[Number(index)];
      if (!build) throw new Revert('');
      return build[0];
    },
    getTrustedZoneImageCertPublicKey: (s, [cid]) => {
      const build = Object.values(s.builds).flat().find(([hash]) => hash === cid);
      return build ? build[1] : '';
    },
    getImageSession: (s) => s.sessions.securelock,
    getTrustedZoneImageSession: (s) => s.sessions.trustedzone,
    getLatestImageVersionPublicKey: (s, [name]) => {
      if (name !== SECURELOCK) throw new Revert('Image not found');
      return s.image;
    },
    getLatestTrustedZoneImageCertPublicKey: (s, [name]) => {
      if (name !== TRUSTEDZONE) throw new Revert('Image not found');
      return s.zone;
    }
  }));
  world.approvals = chain.deploy(NAMED.approvals, model(APPROVALS_ABI, { held: {} }, {
    registry: () => VALIDATOR_REGISTRY,
    verdictHeld: (s, [id]) => Boolean(s.held[Number(id)])
  }));
  world.stateRegistry = chain.deploy(NAMED.stateRegistry, stateRegistryModel(NAMED.stateRegistry));
  chain.deploy(VALIDATOR_REGISTRY, model(VALIDATOR_REGISTRY_KEY_STORE_ABI, {}, { keyStore: () => KEY_STORE }));
  const records = {};
  if (images) {
    records[keySetRecordName(images.securelock.session)] = images.securelock.record;
    records[keySetRecordName(images.trustedzone.session)] = images.trustedzone.record;
  }
  chain.deploy(KEY_STORE, model(KEY_STORE_ABI, { records }, {
    identityKey: (s, [name]) => {
      const r = s.records[name];
      return r ? [r.version, r.key, 1] : [0, '0x', 0];
    }
  }));
  chain.mine();
  chain.every = 5;
  world.provider = chain.provider();
  const contracts = poxAddress === POX ? {} : { contracts: { pox: poxAddress, token: TOKEN } };
  world.runner = new EthernityCloudRunner(TOKEN, { privateKey: KEY, provider: world.provider, ...contracts });
  world.runner.clock = clock;
  // Each event the runner dispatches is recorded as [message, level] and
  // goes on to its log and its listeners.
  world.events = [];
  const dispatch = world.runner.dispatchECEvent;
  world.runner.dispatchECEvent = (message, level, lines) => {
    world.events.push([message, level]);
    dispatch(message, level, lines);
  };
  world.pox = pox;
  return world;
};
