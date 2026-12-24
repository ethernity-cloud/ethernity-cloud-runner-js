// Reading the chain behind an RPC whose replicas lag one another.
//
// - One block: a judgement takes all its values at one block B. The head is
//   read, then every call names B. A replica that does not hold B raises or
//   answers nothing; that is no answer, and the read is made again at the
//   same B, up to AT_BLOCK_ATTEMPTS times AT_BLOCK_RETRY_SECONDS apart
//   (ChainReads.at), and then NotHeld is thrown for the caller to read again
//   at a new head. An absence is concluded from calls at B alone, never from a
//   log query that finds nothing: a replica behind answers such a query with
//   an empty list.
// - An event is read in the block the state names, in that block alone: a
//   request's strings in getDORequestStamp(id).createdBlock, a result in
//   orderResultAt(orderId).blockNumber. No log, or more than one, is no
//   answer (ChainReads.logAt throws NotHeld).
// - What was read stays: a count or an order's status below one already read
//   is a replica behind and is dropped (Highest).
// - Time is the chain's: the timestamp of B.
//
// requestOf is the effect of an add: whether the request of a wallet that
// names a challenge stands on chain at B.
import { providerMessage } from './utils.js';

// The texts of an RPC's answer for a block a replica does not hold, in lower
// case: geth's and bor's "header not found", Nethermind's and others'.
export const NOT_HELD_TEXTS = ['header not found', 'unknown block', 'block cannot be found', 'block not found'];
export const AT_BLOCK_ATTEMPTS = 5;
export const AT_BLOCK_RETRY_SECONDS = 2;
// How often a wait reads the chain again: the wait for a node's order and its
// approval, for an order's end and its result, for a session's rows, and a
// read of a wait that failed.
export const CHAIN_POLL_SECONDS = 5;
// A field of metadata1 counted from 0 at v3: field 4 is the challenge's CID.
const CHALLENGE_FIELD = 4;

// No answer at the block asked: a replica that does not hold it, an empty
// answer, no log or more than one where one is named.
export class NotHeld extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotHeld';
  }
}

// Whether `error` is the answer of a replica that does not hold the block
// asked: NotHeld (a read of this module that had no answer), an empty answer
// to a call (ethers' BAD_DATA of the value 0x), or a text of NOT_HELD_TEXTS.
export const notHeld = (error) => {
  if (error instanceof NotHeld) return true;
  if (error && error.code === 'BAD_DATA' && error.value === '0x') return true;
  const message = String(providerMessage(error)).toLowerCase();
  return NOT_HELD_TEXTS.some((text) => message.includes(text));
};

// The contract's answer to a read of an id the caller passed: a call that
// reverts with the contract's reason at a block not below the highest head
// the reads read (ChainReads.reverted). It ends the call that made the read.
export class ReadReverted extends Error {
  constructor(reason, block) {
    super(`The contract reverts the read at block ${block}: ${reason}. Nothing was sent.`);
    this.name = 'ReadReverted';
    this.reason = reason;
    this.block = block;
  }
}

// The machine's steady clock, in seconds, and its sleep.
export class Clock {
  // eslint-disable-next-line class-methods-use-this
  now() {
    return performance.now() / 1000;
  }

  // eslint-disable-next-line class-methods-use-this
  sleep(seconds) {
    return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  }
}

const hex = (n) => `0x${BigInt(n).toString(16)}`;

// The reads of one chain through `provider`, with `clock` for the waits
// between tries; `ended()` answers whether the run they are made for has
// ended, after which nothing is read again. `highest` is the number of the
// highest head they read, null before one.
export class ChainReads {
  constructor(provider, clock = new Clock(), ended = () => false) {
    this.provider = provider;
    this.clock = clock;
    this.ended = ended;
    this.highest = null;
  }

  // The block `tag` names (a number, 'latest' or 'finalized') as
  // { number, timestamp, baseFee } (baseFee null on a chain without one);
  // NotHeld where the replica does not hold it.
  async block(tag = 'latest') {
    let block;
    try {
      block = await this.provider.send('eth_getBlockByNumber', [typeof tag === 'number' ? hex(tag) : tag, false]);
    } catch (error) {
      if (notHeld(error)) throw new NotHeld(providerMessage(error));
      throw error;
    }
    if (!block) throw new NotHeld(`no block ${tag}`);
    const number = Number(BigInt(block.number));
    if (tag === 'latest' && (this.highest === null || number > this.highest)) this.highest = number;
    return {
      number,
      timestamp: Number(BigInt(block.timestamp)),
      baseFee: block.baseFeePerGas == null ? null : BigInt(block.baseFeePerGas)
    };
  }

  head() {
    return this.block('latest');
  }

  // The block a lost send is judged at: `depth` blocks below the head, or
  // the finalized block for the depth 'finalized'.
  async judged(depth) {
    if (depth === 'finalized') return (await this.block('finalized')).number;
    return Math.max(0, (await this.head()).number - Number(depth));
  }

  // `read(block)`, made again at the same block while the replica that
  // answers does not hold it, AT_BLOCK_ATTEMPTS times AT_BLOCK_RETRY_SECONDS
  // apart; then NotHeld. Any other error is thrown as it is, at its first
  // try, with `readBlock` the block it was read at.
  async at(block, read) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await read(block);
      } catch (error) {
        if (!notHeld(error)) throw Object.assign(error, { readBlock: block });
        if (attempt === AT_BLOCK_ATTEMPTS || this.ended()) throw new NotHeld(`block ${block}: ${providerMessage(error)}`);
      }
      await this.clock.sleep(AT_BLOCK_RETRY_SECONDS);
    }
  }

  // ReadReverted of `error` where it is a call that reverts with the
  // contract's reason (an ethers CALL_EXCEPTION that carries one), read at a
  // block not below the highest head these reads read; else null: a read at
  // a head a replica behind answered asks again.
  reverted(error) {
    if (!error || error.code !== 'CALL_EXCEPTION' || typeof error.reason !== 'string' || error.reason === '') return null;
    if (typeof error.readBlock !== 'number' || (this.highest !== null && error.readBlock < this.highest)) return null;
    return new ReadReverted(error.reason, error.readBlock);
  }

  // The call of `contract`'s function `name` with `args` at `block` (at).
  call(block, contract, name, ...args) {
    return this.at(block, (number) => contract.getFunction(name).staticCall(...args, { blockTag: number }));
  }

  // The one log of `contract`'s event `name` whose indexed arguments are
  // `topics` in block `block`, decoded; NotHeld where the block holds none
  // of it or more than one.
  async logAt(block, contract, name, ...topics) {
    const logs = await contract.queryFilter(contract.filters[name](...topics), block, block);
    if (logs.length !== 1) throw new NotHeld(`${logs.length} logs of ${name} in block ${block}`);
    return logs[0];
  }

  // The logs of `address` whose topics are `topics` in block `block`, as the
  // RPC answers eth_getLogs (read with provider.send, nothing decoded), made
  // again at the block where the replica does not hold it (at). A replica
  // behind answers an empty list: the caller holds the logs to what the
  // state names.
  logsAt(block, address, topics) {
    return this.at(block, (number) => this.provider.send('eth_getLogs', [{ address, fromBlock: hex(number), toBlock: hex(number), topics }]));
  }

  // The receipt of `hash`, read with provider.send, null where the replica
  // holds none.
  receipt(hash) {
    return this.provider.send('eth_getTransactionReceipt', [hash]);
  }

  // The transaction count of `account` at `tag` (a block number or
  // 'pending'), read with provider.send.
  async count(account, tag) {
    return Number(BigInt(await this.provider.send('eth_getTransactionCount', [account, typeof tag === 'number' ? hex(tag) : tag])));
  }
}

// The highest value read of a count or a status that does not fall: a value
// below it is a replica behind, and the highest stands.
export class Highest {
  constructor() {
    this.value = null;
  }

  keep(value) {
    if (this.value === null || value > this.value) this.value = value;
    return this.value;
  }
}

// [metadata1, metadata2, metadata3, metadata4] of request `id`: its
// DORequestData log in getDORequestStamp(id).createdBlock as read at
// `block`. NotHeld where the stamp or the log is no answer.
export const requestStrings = async (reads, pox, id, block) => {
  const stamp = await reads.call(block, pox, 'getDORequestStamp', id);
  const created = Number(stamp[7]);
  if (created === 0 || created > block) throw new NotHeld(`request ${id} names block ${created}`);
  const log = await reads.logAt(created, pox, 'DORequestData', id);
  return [log.args[1], log.args[2], log.args[3], log.args[4]];
};

// Field 4 of an image string, or null where it has none.
export const challengeOf = (metadata1) => {
  const fields = String(metadata1).split(':');
  return fields.length > CHALLENGE_FIELD ? fields[CHALLENGE_FIELD] : null;
};

// The effect of an add, at `block`: the id of the request, among those from
// `fromId` (the count read before the add) to the count at `block`, whose
// owner is `wallet` and whose image string names `challengeCid`; false once
// every request of `wallet` among them was read and names another. NotHeld
// where a read is no answer: nothing is decided.
export const requestOf = async (reads, pox, wallet, challengeCid, fromId, block) => {
  const count = Number(await reads.call(block, pox, '_getDORequestsCount'));
  for (let id = fromId; id < count; id += 1) {
    const owner = (await reads.call(block, pox, '_getDORequest', id))[0];
    if (String(owner).toLowerCase() !== String(wallet).toLowerCase()) continue;
    if (challengeOf((await requestStrings(reads, pox, id, block))[0]) === challengeCid) return id;
  }
  return false;
};
