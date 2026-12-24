// The state registry of a PoX 2.0 network: the EnclaveStateRegistry its PoX
// names (stateRegistryAddress()), one registry a PoX, read through
// chainReads.ChainReads on the runner's own provider, every read at one
// block.
//
// A state of a wallet (a securelock's ESR wallet) and a key is the kind and
// the digest of its pointer, its version and the block of its last commit
// (getState): a key never committed answers kind 0, a zero digest, version 0
// and block 0. The pointer's CID is rebuilt from its kind and digest
// (ipfs.stateCid). A key is keccak256 of its UTF-8 text. Each commit of a key
// logs StateCommitted with the version it leaves and the block of the key's
// commit before it (previousKeyBlock, 0 for the key's first), so the key's
// commits are read back one block at a time from getState's committedBlock:
// a block a state or a commit names holds a commit of the key, and an answer
// that holds none is no answer (chainReads.NotHeld), never an absence.
import { ethers } from 'ethers';
import { NotHeld } from './chainReads.js';
import { STATE_REGISTRY_ABI } from './contract/abi/poxAbi.js';
import { stateCid } from './ipfs.js';

const REGISTRY = new ethers.Interface(STATE_REGISTRY_ABI);
const STATE_COMMITTED = REGISTRY.getEvent('StateCommitted').topicHash;

// The bytes32 the registry keys a state of `key` under: keccak256 of its
// UTF-8 text, as TextEncoder writes it (a lone surrogate, which no UTF-8 text
// holds, as U+FFFD), so that no key ends a read.
export const keyHash = (key) => ethers.keccak256(new TextEncoder().encode(key));

// Why a PoX whose stateRegistryAddress() is the zero address is not read for
// a state.
export const NO_STATE_REGISTRY = (pox) => `The PoX ${pox} names no state registry: its stateRegistryAddress() is the zero address until setStateRegistry links one. No state is read.`;

// A PoX that names no state registry: no state is read, and the read is not
// made again.
export class NoStateRegistry extends Error {
  constructor(pox) {
    super(NO_STATE_REGISTRY(pox));
    this.name = 'NoStateRegistry';
  }
}

// The state registry of the contracts `named` the PoX `pox` names (by the
// record's keys, runner.verifyProtocol), in its EIP-55 form;
// NoStateRegistry where it is the zero address.
export const registryAddress = (named, pox) => {
  const address = ethers.getAddress(named.stateRegistry);
  if (address === ethers.ZeroAddress) throw new NoStateRegistry(pox);
  return address;
};

export class StateRegistry {
  // The reads of the state registry at `address` through `reads` (a
  // ChainReads).
  constructor(reads, address) {
    this.reads = reads;
    this.address = ethers.getAddress(address);
    this.contract = new ethers.Contract(this.address, STATE_REGISTRY_ABI, reads.provider);
  }

  // The state of (`wallet`, `key`) at `block`: { kind, digest, version,
  // committedBlock, cid }, the version and the block bigints, the digest
  // 0x and 64 hex digits, the CID of the pointer null for kind 0. The wallet
  // is 0x and 40 hex digits of either case, read in lower case.
  async state(block, wallet, key) {
    const [kind, digest, version, committed] = await this.reads.call(block, this.contract, 'getState', wallet.toLowerCase(), keyHash(key));
    const k = Number(kind);
    return { kind: k, digest, version: BigInt(version), committedBlock: BigInt(committed), cid: k === 0 ? null : stateCid(k, digest) };
  }

  // The commits of (`wallet`, `key`) in `block`, the highest version first,
  // each { kind, digest, cid, version, previousKeyBlock, block }: the
  // StateCommitted logs of the registry in that block under the wallet and
  // the key's hash, read as the RPC answers eth_getLogs. An answer that
  // holds none of them is NotHeld and is made again at the block as
  // ChainReads.at makes a read again.
  async commits(block, wallet, key) {
    const topics = [STATE_COMMITTED, ethers.zeroPadValue(wallet, 32), keyHash(key)];
    const logs = await this.reads.at(block, async (number) => {
      const found = await this.reads.provider.send('eth_getLogs', [{
        address: this.address, fromBlock: ethers.toQuantity(number), toBlock: ethers.toQuantity(number), topics
      }]);
      if (!found || found.length === 0) throw new NotHeld(`no StateCommitted log of the key in block ${number}`);
      return found;
    });
    return logs.map((log) => {
      const { args } = REGISTRY.parseLog(log);
      const kind = Number(args.kind);
      return {
        kind, digest: args.digest, cid: stateCid(kind, args.digest), version: BigInt(args.version), previousKeyBlock: BigInt(args.previousKeyBlock),
        block: Number(BigInt(log.blockNumber))
      };
    }).sort((a, b) => (a.version === b.version ? 0 : a.version < b.version ? 1 : -1));
  }
}
