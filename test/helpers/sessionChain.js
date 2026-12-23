// A stand-in of a PoX 2.0 session for EthernityCloudSession: the session
// contract (sessionOf, the SessionStarted, OutputRow and InputRow logs,
// addInput) and a provider (the block number, the receipts of addInput), for
// order `orderId` started at block `startBlock` with `taskWallet` and
// `attestation`.
import { ethers } from 'ethers';
import { EthernityCloudSession } from '../../session.js';
import { KeyRing, MemoryResultKeyStore } from '../../resultKeyStore.js';
import { pointerCid } from '../../ipfs.js';
import { proofKey } from '../../proofTags.js';

export const sessionChain = ({ orderId, taskWallet, attestation, startBlock = 100 }) => {
  const logs = { SessionStarted: [], OutputRow: [], InputRow: [] };
  const state = { block: startBlock, started: false, inputPosition: 0, outputPosition: 0 };
  const log = (name, args) => logs[name].push({ blockNumber: state.block, args });
  const chain = {
    logs,
    state,
    // CID -> the bytes served under it.
    objects: {},
    start() {
      state.started = true;
      log('SessionStarted', { orderId: BigInt(orderId), taskWallet, attestation });
    },
    // An output row at the next position, its signature `signature`.
    output(row, signature) {
      state.block += 1;
      log('OutputRow', { orderId: BigInt(orderId), position: BigInt(state.outputPosition), row: ethers.hexlify(row), signature });
      state.outputPosition += 1;
    },
    contract: {
      filters: {
        SessionStarted: (o) => ({ name: 'SessionStarted', orderId: BigInt(o) }),
        OutputRow: (o) => ({ name: 'OutputRow', orderId: BigInt(o) }),
        InputRow: (o) => ({ name: 'InputRow', orderId: BigInt(o) })
      },
      sessionOf: async () => ({ taskWallet: state.started ? taskWallet : ethers.ZeroAddress, startBlock: BigInt(startBlock) }),
      queryFilter: async (filter, from, to) =>
        logs[filter.name].filter((l) => l.args.orderId === filter.orderId && l.blockNumber >= from && l.blockNumber <= to),
      addInput: Object.assign(async (o, row) => {
        state.block += 1;
        log('InputRow', { orderId: BigInt(o), position: BigInt(state.inputPosition), row: ethers.hexlify(row) });
        state.inputPosition += 1;
        return { hash: `0x${String(state.block).padStart(64, '0')}` };
      }, { estimateGas: async () => 100000n })
    },
    provider: {
      getBlockNumber: async () => state.block,
      send: async () => ({ status: '0x1', blockNumber: `0x${state.block.toString(16)}`, logs: [] })
    }
  };
  return chain;
};

// A session of `chain` for order `orderId` whose runner holds the
// trustedzone's key `keyPem`, the request's binding on chain 31337 at `pox`,
// its challenge `challenge` and its result key's `seed`; the order is
// processing for an hour, and an object is served as `chain.objects` holds
// it.
export const sessionOn = async (chain, { orderId, pox, keyPem, challenge, seed = new Uint8Array(32), challengeDigest = new Uint8Array(32).fill(9) }) => {
  const binding = { chainId: 31337n, pox, account: '0xF79648481c486406F0872401bDCfdA2d6152a6E1' };
  // The request's keys, kept not sealed under its challenge CID and found
  // through the ring by that CID.
  const cid = pointerCid(2, challengeDigest);
  const ring = new KeyRing({ store: new MemoryResultKeyStore(), seal: 'none', account: binding.account, holdsKey: true, sign: async () => { throw new Error('no signature is asked'); } });
  await ring.keep(cid, { clientChallenge: challenge, seed });
  const events = [];
  const record = {
    ...binding,
    orderId,
    challenge: { line: null, cid, digest: challengeDigest },
    secureLock: { name: null, imageHash: null, compose: null },
    trustedZone: { name: null, imageHash: null, keySet: null, certificate: keyPem },
    storage: null,
    poxContract: {
      getProvider: () => chain.provider,
      getContract: () => ({ _getOrder: async () => [binding.account, '0x', 1n, 1n, 1n] })
    }
  };
  const runner = {
    dispatchECEvent: (message) => events.push(message),
    keysOf: (r) => ring.find(r.challenge.cid)
  };
  const session = new EthernityCloudSession(runner, record);
  session.sessions = chain.contract;
  session.proofKey = await proofKey(challenge);
  session.resultSeed = seed;
  session._fetchObject = async (cid) => chain.objects[cid] ?? null;
  session.deadline = Date.now() + 3600 * 1000;
  session.doReq = 1;
  session.inputSeq = await session._countMyInputs();
  return { session, runner, events };
};
