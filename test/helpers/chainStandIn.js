// A stand-in of a chain behind an ethers provider: contracts as models over
// a state kept for each block, a pool, blocks made by the test's clock,
// replicas that lag or hold no block past one, and the JSON-RPC answers a
// node gives (header not found, nonce too low, replacement transaction
// underpriced, a revert with its reason). The test's clock advances only
// while the code under test sleeps; nothing waits in real time.
import { ethers } from 'ethers';

const coder = ethers.AbiCoder.defaultAbiCoder();
const hex = (n) => `0x${BigInt(n).toString(16)}`;

// The bytes of a string that is no UTF-8 text: those of `before`, the byte
// 0xff, and those of `after`.
export const noText = (before, after = '') => ethers.getBytes(ethers.concat([ethers.toUtf8Bytes(before), '0xff', ethers.toUtf8Bytes(after)]));

// { topics, data } of the log of `iface`'s event `name` with `args`, as a
// contract logs it. A string given as its bytes (a Uint8Array) is encoded as
// those bytes: the ABI encodes a string as its bytes.
const logOf = (iface, name, args) => {
  const event = iface.getEvent(name);
  const isBytes = event.inputs.map((input, i) => input.type === 'string' && args[i] instanceof Uint8Array);
  const { topics } = iface.encodeEventLog(event, args.map((value, i) => (isBytes[i] ? '' : value)));
  const logged = event.inputs.map((input, i) => i).filter((i) => !event.inputs[i].indexed);
  return { topics, data: coder.encode(logged.map((i) => (isBytes[i] ? 'bytes' : event.inputs[i])), logged.map((i) => args[i])) };
};

// A revert of a model with `reason`.
export class Revert extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

// The steady clock of a test, in seconds: sleep() advances it and runs each
// of `waits` (functions of the new time) and the chain's own blocks.
export class TestClock {
  constructor(start = 1000) {
    this.at = start;
    this.waits = [];
    this.slept = [];
    this.chain = null;
  }

  now() {
    return this.at;
  }

  async sleep(seconds) {
    this.slept.push(seconds);
    this.at += seconds;
    for (const wait of this.waits) wait(this.at);
    if (this.chain) this.chain.tick(this.at);
    await Promise.resolve();
  }
}

// A replica: `lag` blocks behind the head, or holding no block past
// `frozen`; `emptyLogs`, a log query answered empty; `emptyRanges`, a log
// query over more than one block answered empty; `logsOf`, where set, the
// answer of a log query of the logs it found; `hidesPool`, a pending count
// that leaves the pool out; `passesOn`, a call at a block past its top
// answered on the state of its top, in place of the error of a block it does
// not hold.
export class Replica {
  constructor() {
    this.lag = 0;
    this.frozen = null;
    this.emptyLogs = false;
    this.emptyRanges = false;
    this.logsOf = null;
    this.hidesPool = false;
    this.passesOn = false;
  }
}

// The reads behindSends has a replica behind answer: every one but a
// receipt's and a transaction's.
const BEHIND_READS = new Set(['eth_getBlockByNumber', 'eth_blockNumber', 'eth_call', 'eth_estimateGas', 'eth_getLogs', 'eth_getTransactionCount']);

export class Chain {
  constructor(clock, chainId = 8995, baseFee = null) {
    this.clock = clock;
    clock.chain = this;
    this.chainId = chainId;
    this.baseFee = baseFee;
    this.models = new Map();
    // Block n's { timestamp, baseFee, states: Map(address -> state), nonces, logs, receipts }.
    this.blocks = [];
    this.pool = new Map();
    this.transactions = new Map();
    this.receipts = new Map();
    this.nonces = new Map();
    this.replicas = [new Replica(), new Replica()];
    this.route = () => 0;
    this.served = [];
    this.sent = [];
    this.refusals = [];
    this.lostAnswers = 0;
    this.sendHooks = [];
    // Functions of the next block's context ({ block, timestamp, emit }),
    // each run once at the start of that block, before its transactions.
    this.actions = [];
    this.hiddenTransactions = false;
    // A function of each block made that holds a transaction, given its
    // number and its receipts.
    this.mined = () => {};
    // Seconds between the blocks the clock makes; null for none.
    this.every = null;
    this.lastAuto = clock.now();
    this.snapshot([], []);
  }

  get head() {
    return this.blocks.length - 1;
  }

  deploy(address, model) {
    this.models.set(address.toLowerCase(), model);
    this.blocks[this.head].states.set(address.toLowerCase(), structuredClone(model.state));
    return model;
  }

  model(address) {
    return this.models.get(address.toLowerCase());
  }

  snapshot(logs, receipts) {
    const states = new Map([...this.models].map(([address, model]) => [address, structuredClone(model.state)]));
    this.blocks.push({ timestamp: Math.floor(this.clock.now()), baseFee: this.baseFee, states, nonces: new Map(this.nonces), logs, receipts });
  }

  tick(now) {
    if (this.every === null) return;
    while (now - this.lastAuto >= this.every) {
      this.lastAuto += this.every;
      this.mine();
    }
  }

  // A call of `model`'s function `name` with `args` by `from`, on the live
  // state, a transaction's at `gasPrice` (its maxFeePerGas or its gas price;
  // null for a call): its result, or a Revert.
  execute(address, data, from, emitted, gasPrice = null) {
    const model = this.model(address);
    if (!model) throw new Revert('no contract');
    const parsed = model.iface.parseTransaction({ data });
    const ctx = {
      from: String(from).toLowerCase(),
      gasPrice,
      chain: this,
      timestamp: Math.floor(this.clock.now()),
      block: this.head + 1,
      emit: (name, args) => {
        emitted.push({ address: ethers.getAddress(address), ...logOf(model.iface, name, args) });
      },
      model: (other) => this.model(other)
    };
    const fn = model.sends[parsed.name] || model.views[parsed.name];
    if (!fn) throw new Revert(`no function ${parsed.name}`);
    const result = fn(model.state, [...parsed.args], ctx);
    return model.iface.encodeFunctionResult(parsed.fragment, result === undefined ? [] : (Array.isArray(result) ? result : [result]));
  }

  // Mines `count` blocks: each takes, sender by sender, the pool's
  // transaction at the sender's nonce.
  mine(count = 1) {
    for (let i = 0; i < count; i += 1) {
      const logs = [];
      const receipts = [];
      const number = this.head + 1;
      for (const action of this.actions.splice(0)) {
        action({
          block: number,
          timestamp: Math.floor(this.clock.now()),
          emit: (address, name, args) => {
            const { data, topics } = logOf(this.model(address).iface, name, args);
            const hash = ethers.id(`action ${number} ${logs.length}`);
            logs.push({ address: ethers.getAddress(address), topics, data, blockNumber: hex(number), transactionHash: hash, logIndex: hex(logs.length), transactionIndex: '0x0', blockHash: ethers.toBeHex(number, 32), removed: false });
          }
        });
      }
      let progressed = true;
      while (progressed) {
        progressed = false;
        for (const [hash, tx] of [...this.pool]) {
          if ((this.nonces.get(tx.sender) || 0) !== tx.nonce) continue;
          if (tx.maxFee !== null && this.baseFee !== null && tx.maxFee < this.baseFee) continue;
          this.pool.delete(hash);
          const saved = new Map([...this.models].map(([address, model]) => [address, structuredClone(model.state)]));
          const emitted = [];
          let status = 1;
          try {
            this.execute(tx.to, tx.data, tx.sender, emitted, tx.maxFee ?? tx.gasPrice);
          } catch (error) {
            for (const [address, state] of saved) this.models.get(address).state = state;
            emitted.length = 0;
            status = 0;
          }
          this.nonces.set(tx.sender, tx.nonce + 1);
          const blockLogs = emitted.map((log, index) => ({ ...log, blockNumber: hex(number), transactionHash: hash, logIndex: hex(logs.length + index), transactionIndex: hex(receipts.length), blockHash: ethers.toBeHex(number, 32), removed: false }));
          logs.push(...blockLogs);
          const receipt = { transactionHash: hash, blockNumber: hex(number), blockHash: ethers.toBeHex(number, 32), status: hex(status), logs: blockLogs, gasUsed: '0x5208', cumulativeGasUsed: '0x5208', from: tx.sender, to: tx.to, transactionIndex: hex(receipts.length), contractAddress: null, logsBloom: `0x${'00'.repeat(256)}`, type: '0x0', effectiveGasPrice: '0x1' };
          receipts.push(receipt);
          this.receipts.set(hash, receipt);
          this.transactions.get(hash).block = number;
          progressed = true;
        }
      }
      this.snapshot(logs, receipts);
      if (receipts.length) this.mined(number, receipts);
    }
  }

  // Makes `count` blocks at the clock's time that hold no transaction and no
  // log, each of the state of the block before it.
  idle(count) {
    const last = this.blocks[this.head];
    const timestamp = Math.floor(this.clock.now());
    for (let i = 0; i < count; i += 1) this.blocks.push({ ...last, timestamp, logs: [], receipts: [] });
  }

  // From each block that mines a transaction of `sender` on, the next
  // `count` reads (BEHIND_READS) are answered by a replica that holds the
  // block before it and no later one. Answers that replica, whose `answered`
  // counts them.
  behindSends(sender, count) {
    const replica = Object.assign(new Replica(), { answered: 0 });
    const index = this.replicas.push(replica) - 1;
    let left = 0;
    this.mined = (block, receipts) => {
      if (!receipts.some((receipt) => receipt.from === sender.toLowerCase())) return;
      replica.frozen = block - 1;
      left = count;
    };
    this.route = (method) => {
      if (left === 0 || !BEHIND_READS.has(method)) return 0;
      left -= 1;
      replica.answered += 1;
      return index;
    };
    return replica;
  }

  // Puts a transaction another program sent for `sender` in the pool, at the
  // sender's next nonce: the call of `name` with `args` of the model at
  // `to`, at a gas price above the runner's, so that a transaction of the
  // runner at that nonce does not take its place. Mined with a receipt, as
  // every transaction of the pool; it is none of those sentNames names.
  sendAs(sender, to, name, args) {
    const from = sender.toLowerCase();
    const nonce = (this.nonces.get(from) || 0) + [...this.pool.values()].filter((tx) => tx.sender === from).length;
    const hash = ethers.id(`a transaction of ${from} at the nonce ${nonce}`);
    const data = this.model(to).iface.encodeFunctionData(name, args);
    this.pool.set(hash, { sender: from, nonce, to, data, maxFee: null, gasPrice: 10n ** 18n });
    this.transactions.set(hash, { nonce, maxFee: null, block: null, to, data });
  }

  // `act()` once, at the first hand-over of a transaction that calls `name`
  // and before the pool takes it: a transaction `act` puts in the pool
  // (sendAs) is mined ahead of it, in the same block.
  aheadOf(name, act) {
    let done = false;
    this.sendHooks.push((hash, handed, tx) => {
      if (done || this.model(tx.to).iface.parseTransaction({ data: tx.data }).name !== name) return null;
      done = true;
      act();
      return null;
    });
  }

  // The names of the functions the transactions a node took call, each
  // transaction once, in the order they were first handed over.
  sentNames() {
    return [...new Set(this.sent)].filter((hash) => this.transactions.has(hash)).map((hash) => {
      const tx = this.transactions.get(hash);
      return this.model(tx.to).iface.parseTransaction({ data: tx.data }).name;
    });
  }

  top(replica) {
    if (replica.frozen !== null) return Math.min(replica.frozen, this.head);
    return Math.max(0, this.head - replica.lag);
  }

  // Puts `raw` in the pool as a node does, or answers what a node answers.
  takeRaw(raw) {
    const tx = ethers.Transaction.from(raw);
    const hash = tx.hash;
    const sender = tx.from.toLowerCase();
    this.sent.push(hash);
    for (const hook of this.sendHooks) {
      const answered = hook(hash, this.sent.filter((h) => h === hash).length - 1, tx);
      if (answered) return answered;
    }
    if (this.transactions.has(hash) && (this.pool.has(hash) || this.receipts.has(hash))) {
      const text = this.receipts.has(hash) ? 'nonce too low' : 'already known';
      this.refusals.push(text);
      throw rpcError(-32000, text);
    }
    if (tx.nonce < (this.nonces.get(sender) || 0)) {
      this.refusals.push('nonce too low');
      throw rpcError(-32000, 'nonce too low');
    }
    for (const [other, held] of this.pool) {
      if (held.sender === sender && held.nonce === tx.nonce) {
        const raise = (held.maxFee ?? held.gasPrice) * 11n / 10n;
        if ((tx.maxFeePerGas ?? tx.gasPrice) < raise) {
          this.refusals.push('replacement transaction underpriced');
          throw rpcError(-32000, 'replacement transaction underpriced');
        }
        this.pool.delete(other);
      }
    }
    this.pool.set(hash, { sender, nonce: tx.nonce, to: tx.to, data: tx.data, maxFee: tx.maxFeePerGas ?? null, gasPrice: tx.gasPrice ?? tx.maxFeePerGas });
    this.transactions.set(hash, { nonce: tx.nonce, maxFee: tx.maxFeePerGas ?? null, block: null, to: tx.to, data: tx.data });
    if (this.lostAnswers > 0) {
      this.lostAnswers -= 1;
      throw Object.assign(new Error('request timeout'), { code: 'TIMEOUT' });
    }
    return hash;
  }

  // The answer of `method` with `params` on replica `index`.
  answer(method, params, index) {
    const replica = this.replicas[index];
    const top = this.top(replica);
    const blockOf = (tag) => {
      if (tag === 'latest' || tag === undefined) return top;
      if (tag === 'pending') return top;
      if (tag === 'finalized' || tag === 'safe') return Math.max(0, top - 16);
      return Number(BigInt(tag));
    };
    switch (method) {
      case 'eth_chainId': return hex(this.chainId);
      case 'net_version': return String(this.chainId);
      case 'eth_blockNumber': return hex(top);
      case 'eth_gasPrice': return '0x1';
      case 'eth_getBlockByNumber': {
        const number = blockOf(params[0]);
        if (number > top) return null;
        const block = this.blocks[number];
        return { number: hex(number), timestamp: hex(block.timestamp), baseFeePerGas: block.baseFee === null ? undefined : hex(block.baseFee), hash: ethers.toBeHex(number, 32), parentHash: ethers.ZeroHash, transactions: [] };
      }
      case 'eth_call': {
        const number = blockOf(params[1]);
        if (number > top && !replica.passesOn) throw rpcError(-32000, 'header not found');
        return this.callAt(params[0], Math.min(number, top));
      }
      case 'eth_estimateGas': {
        this.callAt(params[0], top, top === this.head);
        return '0x186a0';
      }
      case 'eth_getTransactionCount': {
        const account = String(params[0]).toLowerCase();
        const number = blockOf(params[1]);
        if (number > top) throw rpcError(-32000, 'header not found');
        const mined = this.blocks[number].nonces.get(account) || 0;
        if (params[1] !== 'pending' || replica.hidesPool) return hex(mined);
        const pooled = [...this.pool.values()].filter((tx) => tx.sender === account).map((tx) => tx.nonce + 1);
        return hex(Math.max(mined, ...pooled));
      }
      case 'eth_sendRawTransaction': return this.takeRaw(params[0]);
      case 'eth_getTransactionReceipt': {
        const receipt = this.receipts.get(params[0]);
        return receipt && Number(BigInt(receipt.blockNumber)) <= top ? receipt : null;
      }
      case 'eth_getTransactionByHash': {
        const tx = this.transactions.get(params[0]);
        if (!tx || this.hiddenTransactions) return null;
        return { hash: params[0], nonce: hex(tx.nonce), blockNumber: tx.block === null || tx.block > top ? null : hex(tx.block) };
      }
      case 'eth_getLogs': {
        const filter = params[0];
        const from = blockOf(filter.fromBlock);
        const to = Math.min(blockOf(filter.toBlock), top);
        if (replica.emptyLogs || (replica.emptyRanges && to > from)) return [];
        const logs = [];
        for (let n = from; n <= to; n += 1) {
          for (const log of this.blocks[n].logs) {
            if (filter.address && String(filter.address).toLowerCase() !== log.address.toLowerCase()) continue;
            const topics = filter.topics || [];
            if (topics.every((t, i) => t === null || t === undefined || (Array.isArray(t) ? t.includes(log.topics[i]) : t === log.topics[i]))) logs.push(log);
          }
        }
        return replica.logsOf ? replica.logsOf(logs) : logs;
      }
      default:
        throw rpcError(-32601, `the method ${method} does not exist`);
    }
  }

  // A call at block `number`, on the state of that block; `live` on the
  // state that the next block starts from. An estimate is one on the state
  // the replica that answers holds: the live one of a replica at the head.
  callAt(call, number, live = false) {
    const saved = new Map([...this.models].map(([address, model]) => [address, model.state]));
    if (!live) {
      for (const [address, model] of this.models) {
        const state = this.blocks[number].states.get(address);
        if (!state) throw rpcError(-32000, 'execution reverted');
        model.state = structuredClone(state);
      }
    } else {
      for (const [address, model] of this.models) model.state = structuredClone(model.state);
    }
    try {
      return this.execute(call.to, call.data, call.from || ethers.ZeroAddress, []);
    } catch (error) {
      if (error instanceof Revert) throw revertError(error.reason);
      throw error;
    } finally {
      for (const [address, state] of saved) this.models.get(address).state = state;
    }
  }

  // An ethers provider over this chain: each request is answered by the
  // replica `route(method)` names, and recorded in `served`.
  provider() {
    const chain = this;
    class StandInProvider extends ethers.JsonRpcProvider {
      constructor() {
        super('http://127.0.0.1:9', undefined, { staticNetwork: ethers.Network.from(chain.chainId), batchMaxCount: 1, cacheTimeout: -1 });
      }

      async _send(payload) {
        const requests = [payload].flat();
        const answers = [];
        for (const request of requests) {
          const index = chain.route(request.method);
          chain.served.push([request.method, index]);
          try {
            answers.push({ id: request.id, result: chain.answer(request.method, request.params, index) });
          } catch (error) {
            if (error.rpc) answers.push({ id: request.id, error: error.rpc });
            else throw error;
          }
        }
        return answers;
      }
    }
    return new StandInProvider();
  }
}

export const rpcError = (code, message, data) => Object.assign(new Error(message), { rpc: { code, message, ...(data ? { data } : {}) } });

export const revertError = (reason) => rpcError(3, `execution reverted: ${reason}`, ethers.concat(['0x08c379a0', coder.encode(['string'], [reason])]));
