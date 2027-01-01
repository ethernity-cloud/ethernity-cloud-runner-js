// One transaction for one purpose.
//
// A send is { what, build, effect, depth, feeCap, again }: `what`, the text
// of its purpose; `build()`, the call that serves it ({ to, data });
// `effect(block)`, whether the purpose stands on chain at that block: a
// value other than null and false where it does (the add's is its request's
// id), false where it does not, and chainReads.NotHeld, or any other error
// of a read, where the reads decide nothing; `depth`, the blocks below the
// head (or 'finalized') at which the wallet's count and the effect are
// judged where no receipt decides (0: the head); `feeCap`, where given, the
// highest gas price the purpose takes, in wei (an order's gasPriceCapWei):
// a gas price above it is SendRefused, and so are a newest base fee above
// it and none read, read once after the estimate (capped); a maxFeePerGas
// and a priority fee are lowered to it, and no fee signed again passes it;
// the send of another signer names it as its fee; `again` false: a purpose
// judged lost is SendRefused and not sent again. Sender.send takes it to its
// end:
//
// 1. The gas is estimated at the head read before it. An estimate that
//    reverts is refused only where the call reverts at that head too
//    (SendRefused with the revert's reason); an estimate a replica behind
//    answered says nothing, and it is made again at the next poll, as are an
//    estimate no node answered and a read of the head that failed. The
//    estimate and its replay revert only where the error is a CALL_EXCEPTION
//    that carries revert data or whose node's answer names a revert
//    (chainReads.isRevert): an answer of a block the answering replica does
//    not hold is none. Another error the node answers to the estimate is
//    told (ESTIMATE_ANSWERED) and thrown with that text as its
//    `estimateAnswered`: nothing is sent.
// 2. Where the program holds the key (a signer with a signingKey), the nonce
//    is chosen under the one lock of the process's nonces: the larger of the
//    wallet's pending count and one past the highest nonce of a send open on
//    the chain and the account, so the runners of one program on one wallet
//    take two nonces. The read of the newest block's base fee for the fees
//    and the pending count are made again every POLL_SECONDS while they
//    fail, the run's end between two tries; the pause between two reads of
//    the count is taken outside the lock. The transaction is signed, and its
//    hash and bytes kept, before the bytes are handed over with
//    provider.send. Another signer (a browser wallet) gives a hash or an
//    error: through sendUncheckedTransaction where it has it; an error whose
//    info.sendTransactionHash is set is a hash. Its nonce is read from
//    eth_getTransactionByHash once a node answers; until then the receipt and
//    the effect alone decide.
// 3. Not taken, and only then an error of the send (SendRefused): the
//    wallet's own refusal (ACTION_REJECTED, byWallet true), an estimate that
//    reverts at the head too, the fee ceiling (FeeCeilingError), a hand-over
//    no node received (a refused connection, a name that does not resolve,
//    an HTTP 429), a node's answer to the first hand-over that names its own
//    refusal (told as HANDOVER_REFUSED). Answers that the nonce is used or
//    the transaction known (NOT_REFUSED) are no refusal: the node may have
//    mined these very bytes. A nonce held in the pool by another transaction
//    of the wallet (NONCE_HELD) is passed over: the call is signed at the
//    next nonce, NEXT_NONCE_ATTEMPTS times at most. A phrase of either list
//    names an answer only where it stands in it whole (standsWhole).
// 4. Settling, every POLL_SECONDS: the receipt of any of the send's hashes
//    decides first, status 1 landed, status 0 reverted (SendReverted, the
//    reason read by replaying the call at its block). Without one, at the
//    block the send is judged at: the wallet's count there at or below the
//    nonce is pending, and the kept bytes are handed over again every
//    REHAND_SECONDS; above the nonce, the effect decides: landed (a wallet
//    that sped the transaction up gave it another hash), or lost, and only
//    then the purpose is sent again, as a new transaction; another signer's
//    lost send is not sent again: the customer replaced or cancelled it in
//    the wallet. Where the wallet gave neither a hash nor a refusal, the
//    effect alone is looked for over UNSEEN_SECONDS of chain time and the
//    send's depth. A read that fails, or that a replica answers for a block
//    it does not hold, decides nothing.
// 5. The wait has no end of its own: after RECEIPT_NOTICE_SECONDS without a
//    receipt NO_RECEIPT is told, and while the newest block's number has not
//    moved for STILL_SECONDS of the steady clock CHAIN_STILL, each once a
//    minute. Where the program holds the key, the fees follow EIP-1559 and
//    the newest base fee is above the open send's maxFeePerGas, the call is
//    signed again at the same nonce at that base fee's fee, at least 12.5 %
//    above the last, within the ceiling; a receipt of any of its hashes lands
//    the send. The wait ends where the run ends (`ended()`): an Error whose
//    code is ECError.CLOSED, naming the hash handed over.
// 6. The block a send is decided at is given to `decided(block)`: its
//    receipt's, whether it landed or reverted; without one, the block its
//    effect was read at; of a send refused because its call reverts, the head
//    it reverts at; of one the fee ceiling refuses, the newest block the send
//    read; of one whose gas estimate the node answers with an error, the head
//    read before the estimate. `least()` answers the newest block a send of
//    the runner was decided at: the head an estimate that reverts is replayed
//    at is not below it, and the nonce is not below the wallet's count at it.
import { ethers } from 'ethers';
import { ChainReads, Clock, isRevert, nodeErrorMessage } from './chainReads.js';
import { ECError } from './enums.js';
import { providerMessage } from './utils.js';

export const POLL_SECONDS = 5;
export const REHAND_SECONDS = 30;
export const RECEIPT_NOTICE_SECONDS = 60;
export const STILL_SECONDS = 180;
export const NOTICE_EVERY_SECONDS = 60;
export const NEXT_NONCE_ATTEMPTS = 20;
export const HANDOVER_ATTEMPTS = 5;
export const HANDOVER_RETRY_SECONDS = 1;
// The chain time a wallet that gave neither a hash nor a refusal is watched
// for the send's effect.
export const UNSEEN_SECONDS = 120;
// What a node answers, in lower case, to bytes it may have mined: no refusal.
export const NOT_REFUSED = ['nonce too low', 'nonce is too low', 'oldnonce', 'already known', 'already imported', 'known transaction'];
// What a node answers, in lower case, to a nonce another transaction holds in its pool.
export const NONCE_HELD = ['replacement transaction underpriced', 'same nonce in the queue'];
// The least step of a fee signed again at the same nonce: 12.5 %, as 9 / 8.
const FEE_STEP = [9n, 8n];
// The gas of a send: the estimate and a quarter on top, for the state moving before its block.
const GAS_MARGIN = [5n, 4n];
// The environment variable that names the fee ceiling, a positive whole
// number of gwei, where setMaxFeePerGas gave none.
export const MAX_FEE_PER_GAS_ENV = 'ECLD_MAX_FEE_PER_GAS';

// What is told while the chain makes no block, and of a send with no
// receipt.
export const CHAIN_STILL = (s, n) => `The chain has made no block for ${s} s (the newest is ${n}). Nothing is sent again; the run goes on with the next block.`;
export const NO_RECEIPT = (what, hash, s) => `${what}: transaction ${hash} has no receipt after ${s} s; it is waited for and not sent a second time.`;
// What is told of a node's error answer to a send's estimate and to its
// first hand-over.
export const ESTIMATE_ANSWERED = (what, message) => `${what}: the node answered its gas estimate with an error (${message}); nothing was sent.`;
export const HANDOVER_REFUSED = (what, message) => `${what}: the node refused the transaction (${message}); nothing was sent.`;
// The reason of the refusal of a send of a fee cap (capped) on a network
// whose fees follow EIP-1559: the newest base fee above the cap, and no base
// fee read.
export const CAP_BELOW_BASE_FEE = (baseFee, cap) => `the network's base fee of ${baseFee} wei is above the order's cap of ${cap} wei`;
export const CAP_NO_BASE_FEE = (cap) => `no base fee of the newest block was read to hold to the order's cap of ${cap} wei`;

// A send no node took: nothing of it is on chain. `walletError`: the error
// of a wallet whose user refused the transaction (ACTION_REJECTED), its
// `cause`; `byWallet` tells such a refusal from every other.
export class SendRefused extends Error {
  constructor(what, reason, walletError = null) {
    super(`${what}: the transaction was not taken (${reason}). Nothing was sent.`, walletError === null ? undefined : { cause: walletError });
    this.name = 'SendRefused';
    this.what = what;
    this.reason = reason;
    this.byWallet = walletError !== null;
  }
}

// A send mined reverted.
export class SendReverted extends Error {
  constructor(what, reason, transactionHash) {
    super(`${what}: transaction ${transactionHash} was mined and reverted (${reason}).`);
    this.name = 'SendReverted';
    this.what = what;
    this.reason = reason;
    this.transactionHash = transactionHash;
  }
}

// A fee above the ceiling of a key the program holds: the send is not made.
// `doRequestId` and, once known, `orderId` name the request the send was to
// cancel (runner.cancelAvailable), or whose order `orderId` it was to reject
// (runner.reject); null of every other send.
export class FeeCeilingError extends Error {
  constructor(message, doRequestId = null, orderId = null) {
    super(message);
    this.name = 'FeeCeilingError';
    this.doRequestId = doRequestId;
    this.orderId = orderId;
  }
}

// Whether `error` ends a send the contract did not answer and nothing of
// which was sent: a fee above the ceiling (FeeCeilingError), and an error
// the node answered to the send's gas estimate (`estimateAnswered`,
// Sender.estimate).
export const notSent = (error) => error instanceof FeeCeilingError || Boolean(error && error.estimateAnswered);

// The error of a send or a wait that close() ended: its code is
// ECError.CLOSED; it names the hash handed over, where one was.
export const runEnded = (transactionHash = null) => {
  const sent = transactionHash ? ` Transaction ${transactionHash} was handed over and may be mined.` : '';
  return Object.assign(new Error(`The run has ended: nothing more is sent.${sent}`), { code: ECError.CLOSED, transactionHash });
};

// The nonces of the sends open in this process, by chain id and account, and
// the chain of promises under which one is chosen.
const OPEN = new Map();
let nonceLock = Promise.resolve();
const underNonceLock = (fn) => {
  const run = nonceLock.then(fn);
  nonceLock = run.catch(() => {});
  return run;
};

const lower = (error) => String(providerMessage(error)).toLowerCase();
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
// Whether `phrase` stands whole in `message`: at a place where the character
// before it and the character after it is no letter and no digit, or where
// the text begins or ends.
const standsWhole = (message, phrase) => {
  for (let at = message.indexOf(phrase); at !== -1; at = message.indexOf(phrase, at + 1)) {
    const before = at === 0 ? '' : message[at - 1];
    const after = message.slice(at + phrase.length, at + phrase.length + 1);
    if (!LETTER_OR_DIGIT.test(before) && !LETTER_OR_DIGIT.test(after)) return true;
  }
  return false;
};
const names = (message, texts) => texts.some((text) => standsWhole(message, text));
const codeOf = (error) => error && (error.code || (error.cause && error.cause.code) || (error.error && error.error.code));

// Whether a hand-over's error shows that no node took it: a connection
// refused, a name that does not resolve, an HTTP 429. Every other error may
// follow the node's receipt of the request.
export const untaken = (error) => {
  const code = codeOf(error);
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') return true;
  const status = error && ((error.response && error.response.statusCode) || error.status);
  if (status === 429) return true;
  return Boolean(error && error.info && String(error.info.responseStatus || '').startsWith('429'));
};

// `wei` in gwei as exact decimal text, without trailing zeros.
const gwei = (wei) => {
  const whole = wei / 10n ** 9n;
  const fraction = (wei % 10n ** 9n).toString().padStart(9, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : `${whole}`;
};

export class Sender {
  // The sends of a runner on network `entry` through `provider` and
  // `signer`, told through `told(text)`; `ended()` answers whether the run
  // has ended, `clock` gives the steady clock and the waits,
  // `maxFeePerGasGwei()` the ceiling setMaxFeePerGas gave, null for none,
  // `decided(block)` is given the block each send is decided at, and
  // `least()` answers the newest of the runner's, null before one.
  constructor({
    provider, signer, entry, told = () => {}, ended = () => false, clock = new Clock(), maxFeePerGasGwei = () => null, decided = () => {}, least = () => null
  }) {
    this.provider = provider;
    this.signer = signer;
    this.entry = entry;
    this.told = told;
    this.ended = ended;
    this.clock = clock;
    this.maxFeePerGasGwei = maxFeePerGasGwei;
    this.decided = decided;
    this.least = least;
    this.reads = new ChainReads(provider, clock, ended, least);
    // Whether the program holds the key: it signs and hands the bytes over.
    this.held = Boolean(signer && signer.signingKey);
  }

  async account() {
    if (!this.address) this.address = await this.signer.getAddress();
    return this.address;
  }

  ensureRunning(transactionHash = null) {
    if (this.ended()) throw runEnded(transactionHash);
  }

  // `send` to its end: { receipt, effect, transactionHash }, or
  // SendRefused, SendReverted, FeeCeilingError, the error of runEnded. A
  // purpose judged lost is sent again as a new transaction,
  // NEXT_NONCE_ATTEMPTS times at most, and not at all where `again` is
  // false.
  async send(send) {
    for (let attempt = 0; attempt < NEXT_NONCE_ATTEMPTS; attempt += 1) {
      const opened = this.held ? await this.open(send) : await this.openUnsigned(send);
      let landed;
      try {
        landed = await this.settle(send, opened);
      } finally {
        this.close(opened);
      }
      if (landed) return landed;
      if (send.again === false) {
        throw new SendRefused(send.what, `transaction ${this.lastHash(opened)} was lost: another transaction took its nonce, and it is not sent again`);
      }
    }
    throw new SendRefused(send.what, `it was lost ${NEXT_NONCE_ATTEMPTS} times`);
  }

  // The fee fields of a send, `feeOf(baseFee)` their maker, under the send's
  // feeCap. With no cap: feeOf(null). With one, on a network whose entry
  // does not say EIP-1559: feeOf(null), a gasPrice above the cap
  // SendRefused. On a network whose entry says EIP-1559 the newest block is
  // read once: a base fee above the cap (CAP_BELOW_BASE_FEE), and none read
  // (CAP_NO_BASE_FEE), are SendRefused, before anything is signed; else
  // feeOf(that base fee), its maxFeePerGas lowered to the cap and its
  // priority fee at most the cap.
  async capped(send, feeOf) {
    const cap = send.feeCap;
    if (cap === null || cap === undefined) return feeOf(null);
    if (!this.entry.eip1559) {
      const fee = await feeOf(null);
      if (fee.gasPrice !== undefined && BigInt(fee.gasPrice) > cap) throw new SendRefused(send.what, `the network's gas price of ${fee.gasPrice} wei is above the order's cap of ${cap} wei`);
      return fee;
    }
    this.ensureRunning();
    let baseFee = null;
    try {
      baseFee = (await this.reads.block()).baseFee;
    } catch (error) {
      baseFee = null;
    }
    if (baseFee === null || baseFee === undefined) throw new SendRefused(send.what, CAP_NO_BASE_FEE(cap));
    if (baseFee > cap) throw new SendRefused(send.what, CAP_BELOW_BASE_FEE(baseFee, cap));
    const fee = await feeOf(baseFee);
    return { ...fee, maxFeePerGas: fee.maxFeePerGas < cap ? fee.maxFeePerGas : cap, maxPriorityFeePerGas: fee.maxPriorityFeePerGas < cap ? fee.maxPriorityFeePerGas : cap };
  }

  // The fee ceiling of a type-2 send, in wei, and what set it.
  feeCeiling() {
    const given = this.maxFeePerGasGwei();
    if (given != null) return [BigInt(given) * 10n ** 9n, 'set with setMaxFeePerGas'];
    const value = typeof process !== 'undefined' && process.env ? process.env[MAX_FEE_PER_GAS_ENV] : undefined;
    if (value) {
      const whole = /^[0-9]{1,30}$/.test(value) ? BigInt(value) : 0n;
      if (whole === 0n) {
        throw new FeeCeilingError(`The environment variable ${MAX_FEE_PER_GAS_ENV} is ${JSON.stringify(value)}, which is not a positive whole number of gwei, so the transaction was not sent. Set it to the fee ceiling in whole gwei, or unset it to send within the network's default.`);
      }
      return [whole * 10n ** 9n, `set by the environment variable ${MAX_FEE_PER_GAS_ENV}`];
    }
    return [BigInt(this.entry.maxFeePerGasGwei) * 10n ** 9n, "the network's default"];
  }

  // The newest block's base fee (null on a chain without one), its read
  // made again every POLL_SECONDS while it fails, the run's end between two
  // tries.
  async headBaseFee() {
    for (;;) {
      this.ensureRunning();
      try {
        return (await this.reads.block()).baseFee;
      } catch (error) {
        // A read that fails decides nothing: it is made again.
      }
      await this.clock.sleep(POLL_SECONDS);
    }
  }

  // The fee fields of a send of a key the program holds: on a network whose
  // entry says EIP-1559 type 2, the priority fee and a maxFeePerGas of the
  // base fee (`baseFee`, else the newest block's, headBaseFee) and a tenth
  // of it, plus the priority fee, refused above the ceiling
  // (FeeCeilingError); elsewhere the entry's gas price.
  async feeFields(baseFee = null) {
    if (!this.entry.eip1559) return { type: 0, gasPrice: this.entry.gasPriceWei };
    const [ceiling, source] = this.feeCeiling();
    const base = baseFee ?? (await this.headBaseFee()) ?? 0n;
    const priority = BigInt(this.entry.priorityFeeGwei) * 10n ** 9n;
    const maxFeePerGas = (base * 11n) / 10n + priority;
    if (maxFeePerGas > ceiling) {
      throw new FeeCeilingError(`The network's base fee is ${gwei(base)} gwei; the maxFeePerGas computed for the transaction, ${gwei(maxFeePerGas)} gwei (the base fee plus 10 %, plus the priority fee of ${gwei(priority)} gwei), is above the fee ceiling of ${gwei(ceiling)} gwei (${source}), so the transaction was not sent. To send at this fee, raise the ceiling with setMaxFeePerGas(gwei) or, where that was not called, with the environment variable ${MAX_FEE_PER_GAS_ENV} (a whole number of gwei).`);
    }
    return { type: 2, maxFeePerGas, maxPriorityFeePerGas: priority };
  }

  // The gas of `call`: its estimate and GAS_MARGIN on top, at the head read
  // before it, which is not below least() (ChainReads.head). An estimate that
  // reverts where the call reverts at that head too is SendRefused, decided
  // at that head; one whose call does not is made again at the next poll, as
  // are an estimate no node answered and a read of the head that failed. The
  // estimate and its replay revert only where chainReads.isRevert holds: an
  // answer of a block the answering replica does not hold, and an error that
  // carries no node's answer, are none. Another error the node answers to the
  // estimate is told (ESTIMATE_ANSWERED), decided at the head read before the
  // estimate, and thrown with the text told as its `estimateAnswered`:
  // nothing is sent.
  async estimate(send, call) {
    const from = await this.account();
    for (;;) {
      this.ensureRunning();
      let head = null;
      try {
        head = (await this.reads.head()).number;
      } catch (error) {
        head = null;
      }
      if (head !== null) {
        try {
          const estimate = await this.provider.estimateGas({ from, ...call });
          return (estimate * GAS_MARGIN[0]) / GAS_MARGIN[1];
        } catch (estimated) {
          const answered = nodeErrorMessage(estimated);
          if (answered !== null) {
            const estimateAnswered = ESTIMATE_ANSWERED(send.what, answered);
            this.told(estimateAnswered);
            this.decided(head);
            throw Object.assign(estimated, { estimateAnswered });
          }
          if (isRevert(estimated)) {
            try {
              await this.provider.call({ from, ...call, blockTag: head });
            } catch (reverted) {
              if (isRevert(reverted)) {
                this.decided(head);
                throw new SendRefused(send.what, providerMessage(reverted));
              }
            }
          }
        }
      }
      await this.clock.sleep(POLL_SECONDS);
    }
  }

  key() {
    return `${this.entry.chainId}|${String(this.address).toLowerCase()}`;
  }

  // The largest of the pending count, the count at the block least() names
  // (where it names one), `lowest` and one past the highest nonce of a send
  // open in this process on the chain and the account, kept open, chosen
  // under the lock of the nonces. A read of a count that fails, or that a
  // replica answers for a block it does not hold, is made again every
  // POLL_SECONDS, the run's end between two tries; the pause is taken
  // outside the lock, which is one for every chain and account of the
  // process.
  async chooseNonce(lowest) {
    const account = await this.account();
    for (;;) {
      this.ensureRunning();
      const nonce = await underNonceLock(async () => {
        const block = this.least();
        let counts;
        try {
          counts = [await this.reads.count(account, 'pending'), block === null ? 0 : await this.reads.count(account, block)];
        } catch (error) {
          return null;
        }
        const held = OPEN.get(this.key()) || new Set();
        OPEN.set(this.key(), held);
        const chosen = Math.max(...counts, lowest, ...[...held].map((n) => n + 1));
        held.add(chosen);
        return chosen;
      });
      if (nonce !== null) return nonce;
      await this.clock.sleep(POLL_SECONDS);
    }
  }

  close(opened) {
    if (opened.nonce !== null && this.held) {
      const held = OPEN.get(this.key());
      if (held) held.delete(opened.nonce);
    }
  }

  // Signs `call` at the open send's nonce and gas with `fee`, kept in
  // opened.signed as [hash, bytes, maxFeePerGas or null].
  async sign(call, opened, fee) {
    const raw = await this.signer.signTransaction({ ...call, nonce: opened.nonce, gasLimit: opened.gas, chainId: this.entry.chainId, ...fee });
    const entry = [ethers.keccak256(raw), raw, fee.maxFeePerGas ?? null];
    opened.signed.push(entry);
    return entry;
  }

  // The send signed at a nonce of its own and handed over. One the fee
  // ceiling refuses (FeeCeilingError) is decided at the newest block read for
  // it.
  async open(send) {
    const call = await send.build();
    const gas = await this.estimate(send, call);
    let fee;
    try {
      fee = await this.capped(send, (baseFee) => this.feeFields(baseFee));
    } catch (refused) {
      if (refused instanceof FeeCeilingError) this.decided(this.reads.highest);
      throw refused;
    }
    let least = 0;
    for (let attempt = 0; attempt < NEXT_NONCE_ATTEMPTS; attempt += 1) {
      this.ensureRunning();
      const opened = { nonce: await this.chooseNonce(least), gas, call, signed: [], handedAt: null, rehandedAt: null, unseen: false };
      const [hash, raw] = await this.sign(call, opened, fee);
      let taken;
      try {
        taken = await this.handOver(send, hash, raw, true);
      } catch (error) {
        this.close(opened);
        throw error;
      }
      if (taken) {
        opened.handedAt = this.clock.now();
        opened.rehandedAt = opened.handedAt;
        return opened;
      }
      this.close(opened);
      least = opened.nonce + 1;
    }
    throw new SendRefused(send.what, `another transaction held each of ${NEXT_NONCE_ATTEMPTS} nonces`);
  }

  // Hands `raw` to the node: true once a node may hold it, false where
  // another transaction holds its nonce (NONCE_HELD). SendRefused where no
  // node received it or the first hand-over is refused, the refusal told
  // first (HANDOVER_REFUSED); a later hand-over decides nothing. The node's
  // answer is read by its own text (providerMessage).
  async handOver(send, hash, raw, first) {
    let untakenError = null;
    for (let attempt = 0; attempt < HANDOVER_ATTEMPTS; attempt += 1) {
      this.ensureRunning(first ? null : hash);
      try {
        await this.provider.send('eth_sendRawTransaction', [raw]);
        return true;
      } catch (error) {
        if (untaken(error)) {
          untakenError = error;
        } else {
          const message = lower(error);
          if (names(message, NOT_REFUSED)) return true;
          if (names(message, NONCE_HELD)) return false;
          if (!first) return true;
          if (error.error || (error.info && error.info.error)) {
            this.told(HANDOVER_REFUSED(send.what, providerMessage(error)));
            throw new SendRefused(send.what, providerMessage(error));
          }
          return true;
        }
      }
      if (!first) return true;
      await this.clock.sleep(HANDOVER_RETRY_SECONDS);
    }
    throw new SendRefused(send.what, `no node received it (${providerMessage(untakenError)})`);
  }

  // The fee another signer's send names: none, which the wallet states,
  // but for a send of a feeCap, which names the cap: on a network whose fees
  // follow EIP-1559 as its maxFeePerGas, the entry's priority fee at most the
  // cap, refused where the newest base fee is above the cap or none is read
  // (capped); else as its gas price.
  async namedFee(send) {
    const cap = send.feeCap;
    if (cap === null || cap === undefined) return {};
    if (!this.entry.eip1559) return { gasPrice: cap };
    const priority = BigInt(this.entry.priorityFeeGwei) * 10n ** 9n;
    return this.capped(send, async () => ({ type: 2, maxFeePerGas: cap, maxPriorityFeePerGas: priority }));
  }

  // The send of another signer, which signs and hands it over itself: its
  // hash, or a hash its error carries, or neither (opened.unseen).
  async openUnsigned(send) {
    const call = await send.build();
    const gas = await this.estimate(send, call);
    const fee = await this.namedFee(send);
    this.ensureRunning();
    const tx = { from: await this.account(), ...call, gasLimit: gas, ...fee };
    let hash = null;
    try {
      hash = typeof this.signer.sendUncheckedTransaction === 'function'
        ? await this.signer.sendUncheckedTransaction(tx)
        : (await this.signer.sendTransaction(tx)).hash;
    } catch (error) {
      if (error && error.code === 'ACTION_REJECTED') throw new SendRefused(send.what, 'the wallet refused it', error);
      if (untaken(error)) throw new SendRefused(send.what, `no node received it (${providerMessage(error)})`);
      hash = (error && error.info && error.info.sendTransactionHash) || null;
    }
    const opened = { nonce: null, gas, call, signed: hash ? [[hash, null, null]] : [], handedAt: this.clock.now(), rehandedAt: null, unseen: !hash };
    if (opened.unseen) {
      opened.unseenFrom = await this.reads.block();
    }
    return opened;
  }

  async receiptOf(opened) {
    for (const [hash] of [...opened.signed].reverse()) {
      let receipt = null;
      try {
        receipt = await this.reads.receipt(hash);
      } catch (error) {
        receipt = null;
      }
      if (receipt) return [hash, receipt];
    }
    return null;
  }

  // The reason a send mined in `block` reverted, read by replaying its call
  // at that block, again while the replica that answers does not hold it
  // (ChainReads.at).
  async reason(send, block) {
    try {
      const call = { from: await this.account(), ...(await send.build()) };
      await this.reads.at(block, (number) => this.provider.call({ ...call, blockTag: number }));
    } catch (reverted) {
      if (reverted.code === 'CALL_EXCEPTION') return providerMessage(reverted);
      return `its reason was not read: ${providerMessage(reverted)}`;
    }
    return 'the replayed call does not revert';
  }

  lastHash(opened) {
    return opened.signed.length ? opened.signed[opened.signed.length - 1][0] : null;
  }

  // { receipt, effect, transactionHash } where the purpose stands, null where
  // it is lost.
  async settle(send, opened) {
    let newest = null;
    let movedAt = this.clock.now();
    let toldStill = null;
    let toldWaiting = null;
    for (;;) {
      this.ensureRunning(this.lastHash(opened));
      const found = await this.receiptOf(opened);
      if (found) {
        const [hash, receipt] = found;
        const block = Number(BigInt(receipt.blockNumber));
        this.decided(block);
        if (Number(BigInt(receipt.status)) === 1) return { receipt, effect: null, transactionHash: hash };
        throw new SendReverted(send.what, await this.reason(send, block), hash);
      }
      const now = this.clock.now();
      let head = null;
      try {
        head = await this.reads.block();
      } catch (error) {
        head = null;
      }
      if (head && head.number !== newest) {
        newest = head.number;
        movedAt = now;
      }
      if (opened.signed.length && now - opened.handedAt >= RECEIPT_NOTICE_SECONDS && (toldWaiting === null || now - toldWaiting >= NOTICE_EVERY_SECONDS)) {
        this.told(NO_RECEIPT(send.what, this.lastHash(opened), Math.floor(now - opened.handedAt)));
        toldWaiting = now;
      }
      if (newest !== null && now - movedAt >= STILL_SECONDS && (toldStill === null || now - toldStill >= NOTICE_EVERY_SECONDS)) {
        this.told(CHAIN_STILL(Math.floor(now - movedAt), newest));
        toldStill = now;
      }
      if (head) {
        const judged = await this.judge(send, opened, head);
        if (judged === 'lost') return null;
        if (judged) return judged;
      }
      await this.clock.sleep(POLL_SECONDS);
    }
  }

  // At the block the send is judged at: the landing where the effect stands
  // with the count past the nonce, 'lost' where it does not, null where the
  // send is pending or nothing is decided; a pending send of a key the
  // program holds is handed over again or signed again at a higher fee.
  async judge(send, opened, head) {
    let block;
    try {
      block = send.depth ? await this.reads.judged(send.depth) : head.number;
    } catch (error) {
      return null;
    }
    if (opened.unseen) return this.judgeUnseen(send, opened, head, block);
    if (opened.nonce === null) {
      try {
        const tx = await this.provider.send('eth_getTransactionByHash', [this.lastHash(opened)]);
        if (tx) opened.nonce = Number(BigInt(tx.nonce));
      } catch (error) {
        opened.nonce = null;
      }
    }
    let count = null;
    if (opened.nonce !== null) {
      try {
        count = await this.reads.count(await this.account(), block);
      } catch (error) {
        return null;
      }
      if (count <= opened.nonce) {
        if (this.held) await this.keepHanding(send, opened, head);
        return null;
      }
    }
    let effect;
    try {
      effect = await send.effect(block);
    } catch (error) {
      return null;
    }
    if (effect === null || effect === undefined) return null;
    if (effect === false) {
      if (count === null) return null;
      if (!this.held) {
        throw new Error(`${send.what}: transaction ${this.lastHash(opened)} was replaced or cancelled in the wallet and is not sent again: look at the wallet's list of transactions and at listRequests() before another run.`);
      }
      return 'lost';
    }
    this.decided(block);
    return { receipt: null, effect, transactionHash: this.lastHash(opened) };
  }

  // A wallet that gave neither a hash nor a refusal: its effect at the
  // judged block lands the send; once UNSEEN_SECONDS of chain time have
  // passed and the judged block has reached the head the send began at,
  // without the effect, the run ends.
  async judgeUnseen(send, opened, head, block) {
    let effect;
    try {
      effect = await send.effect(block);
    } catch (error) {
      return null;
    }
    if (effect !== null && effect !== undefined && effect !== false) {
      this.decided(block);
      return { receipt: null, effect, transactionHash: null };
    }
    if (head.timestamp >= opened.unseenFrom.timestamp + UNSEEN_SECONDS && block >= opened.unseenFrom.number) {
      throw new Error(`${send.what}: the wallet gave neither a transaction hash nor a refusal, and nothing of it stands on chain after ${UNSEEN_SECONDS} s: look at the wallet's list of transactions and at listRequests() before another run.`);
    }
    return null;
  }

  async keepHanding(send, opened, head) {
    const now = this.clock.now();
    const lastFee = opened.signed[opened.signed.length - 1][2];
    if (lastFee !== null && head.baseFee !== null && head.baseFee > lastFee) {
      let fee = null;
      try {
        fee = await this.feeFields(head.baseFee);
      } catch (error) {
        if (!(error instanceof FeeCeilingError)) throw error;
      }
      if (fee) {
        const least = (lastFee * FEE_STEP[0] + FEE_STEP[1] - 1n) / FEE_STEP[1];
        if (fee.maxFeePerGas < least) fee.maxFeePerGas = least;
        if (fee.maxFeePerGas <= this.feeCeiling()[0] && (send.feeCap === null || send.feeCap === undefined || fee.maxFeePerGas <= send.feeCap)) {
          const [hash, raw] = await this.sign(opened.call, opened, fee);
          await this.handOver(send, hash, raw, false);
          opened.rehandedAt = now;
          return;
        }
      }
    }
    if (now - opened.rehandedAt >= REHAND_SECONDS) {
      const [hash, raw] = opened.signed[opened.signed.length - 1];
      await this.handOver(send, hash, raw, false);
      opened.rehandedAt = now;
    }
  }
}
