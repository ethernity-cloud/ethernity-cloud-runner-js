import { ethers } from 'ethers';
import * as ipfsClient from './ipfs.js';
import { KIND, sealEnvelope } from './suite2Envelope.js';
import { equalBytes, utf8Bytes } from './suite2Crypto.js';
import { inputRowDigest, outputRowDigest, proofKey } from './proofTags.js';
import { openResultKeyStore } from './resultKeyStore.js';
import { OUTPUT_OBJECT_MAX_BYTES, readOutputObject } from './outputSeal.js';
import {
  closeRow, foldHead, inputRow, readInputRow, readOutputRow, startCheck, startHead
} from './sessionRows.js';
import { CHAIN_POLL_SECONDS, NotHeld } from './chainReads.js';
import { SendRefused, SendReverted, runEnded } from './sends.js';
import { READER_ABI, SET_INPUT_BLOCKS, SET_INPUT_SECONDS, SET_MESSAGE_MAX_BYTES } from './contract/abi/poxAbi.js';
import { ECError, ECLog, taskStatusName } from './enums.js';
import { ORDER_OPEN, ORDER_PROCESSING } from './requestTerms.js';
import { providerMessage } from './utils.js';

/**
 * Interactive session handle -- created by runner.runSession() /
 * attachSession(). Wraps one running session order of suite 2 on the PoX 2.0
 * (pox-smart-contract-litvm spec/session-rows.json):
 *
 *   const session = await runner.runSession(resources, enclave, code);
 *   const handle = await session.sendInput('hello');   // an input row of version 2
 *   const answer = await session.awaitOutput(handle);  // the output row answering it
 *   const final = await session.close();               // the close row -> summary
 *
 * The session is read at one block, its rows walked back from the blocks
 * sessionOf names (read). The session's start (SessionStarted) names the
 * task wallet; its attestation is the trustedzone's DER signature of the
 * start's statement, verified against the certificate of a build of the
 * trustedzone's name, followed by the start's tag under the order's proof
 * key. No row and no
 * result of a session whose start fails is used. Each output row (OutputRow)
 * is used only once it is 119 bytes of version 2 and its tag verifies at its
 * position; no reader tests its signature. Each input the runner writes is a
 * row of version 2 (addInput) that names the sealed input's pointer and
 * carries its tag. Every wait counts the chain's time and sleeps on the
 * runner's clock.
 */

// The chain time from the read that first finds the bytes served under an
// output row's pointer not to be its object (output-seal.json reader.tests
// e) to the read at which the output is given as not served; the rows after
// it wait with it. The figure is this runner's: the node pins the object in
// the background, and the gateways may lag the row.
export const OBJECT_WAIT_SECONDS = 600;
// The most messages of a session: its own inputs in their sequence and its
// replays (session-rows.json times.figures maxMessages); the trustedzone ends
// a session past them as flooded.
export const MAX_SESSION_MESSAGES = 256;
// The seconds before the order's end from which an input row is answered
// with a late notice (session-rows.json times.figures inputCutoff): from
// then on no input is sent.
export const SEND_CUTOFF_SECONDS = 600;
// The bound of a message where no parameter set is in force at the order's
// approval, and of a session's inputs together, which the validators check
// (verdict-word.json memberRecords.sessionFiles, session-rows.json
// suite2Inputs.served): above them an input is at its requester's risk.
export const DEFAULT_MESSAGE_MAX_BYTES = 20971520;
export const SESSION_BYTES = 1073741824;
// What a session's input is refused with where no IPFS API of the caller's
// own is set.
export const NO_INPUT_STORAGE = "No IPFS API of the caller's own is set: a session's inputs are added to a Kubo RPC API the caller names " +
  'with initializeStorage(url, undefined, undefined, token), and no payload intake serves a network of this release. Nothing was sent.';

// What a session's spot order is billed (runner-terms.json rules.close): a
// paying verdict without a bound bills one its data owner closed with a
// close row and did not terminate from its placement to the latest of that
// row's block time, the time of its session's last output row and the time
// of its result, in whole hours rounded up, one hour at least and the booked
// hours at most, and refunds the rest of the escrow; one that holds a result,
// no close row and no termination the same to the time of its result, and
// no hours where its session never started; one that holds no result, no
// close row and no termination its booked hours; one its data owner
// terminated to its termination, whatever close row it holds. Told by
// runSession() once its handle is made, by attachSession() of an order it
// read PROCESSING, and by close() before its close row where 3,600 s or more
// of the order are left.
export const CLOSE_BILLS = (order, hours) => `A paying verdict without a bound bills order ${order}: closed by its close row and not terminated, from its placement to the latest of that row, its session's last output row and its result, in whole hours rounded up, one at least and its ${hours} booked hours at most; with a result, no close row and no termination, the same to the time of its result, and no hours where its session never started; with no result, no close row and no termination, its ${hours} booked hours; terminated, to its termination, whatever close row it holds; and it refunds the rest of the escrow. terminate() ends the bill at the termination, and so does terminateOrder(${order}).`;
// What close() with a wait tells once of an order whose session its close
// row closed and that holds no result once the limit of a final result has
// passed since that row's block time, `seconds` the chain time since it, while
// 3,600 s or more of the order are left: a paying verdict bills such an order
// to the latest of the close row, the last output row and the result, so its
// bill runs on until the result. `soFar` is CLOSE_SO_FAR, or ''.
export const CLOSE_AWAITS = (order, seconds, hours, soFar) => `Order ${order} holds no result ${seconds} s after its close row. A paying verdict without a bound bills it to the latest of that row, its session's last output row and its result, its ${hours} booked hours at most${soFar}. terminate() ends the bill at the termination, and so does terminateOrder(${order}).`;
// The hours the reader's settlementOf answers at `block` of an order not
// judged whose session its close row closed and that holds no result: from
// its placement to the later of the close row's time and the last output
// row's (PoxReader.settlementOf).
export const CLOSE_SO_FAR = (block, billed) => `; at block ${block} the reader's settlementOf answers hoursBilled ${billed}, the hours to the later of the two rows, which each output row that lands and then the result move`;
// What terminate() tells before the termination is sent; and of the lowest
// input no output answers, where it is not late at a termination
// (lateAtTermination), that it has been on its way for `seconds` and
// `blocks`, with `limit` ({ seconds, blocks }), its limit at a termination:
// `seconds` counted from the later of its input row's block time and the
// run's start plus its allowance, `blocks` from its input row's block
// (session._openInput).
export const TERMINATE_PAYS = 'You pay the hours served so far. Where an answer or a message is past its limit you pay the whole hours up to the last answer on the chain.';
export const ON_ITS_WAY = (position, seconds, blocks, limit) => `Message ${position} has been on its way for ${seconds} s and ${blocks} blocks. Cancelled after ${limit.seconds} s${limit.blocks ? ` and ${limit.blocks} blocks` : ''} you pay up to the last answer alone; cancelled now, up to now.`;
// Whether an input on its way, `open` (session._openInput: its seconds, its
// blocks and its limit at a termination), is late at a termination
// (result-fields.json v6.limits.late): its seconds above the limit's seconds
// and, where the limit's count of blocks is not 0, its blocks above that
// count as well.
const lateAtTermination = (open) => open.seconds > open.limit.seconds && (open.limit.blocks === 0 || open.blocks > open.limit.blocks);
// What is told of the result of an order terminated, `n` the output rows it
// counts.
export const COUNTED = (n) => `The result counts the ${n} answers that reached the chain.`;

// What is told of a sealed input of `bytes` before it is sent, null where
// the validators check it whole: above `messageMax`, the bound of a message,
// or above `left`, what SESSION_BYTES leaves of the session's inputs.
export const sizeText = (bytes, messageMax, left) => {
  let bound = null;
  if (bytes > messageMax) bound = messageMax;
  else if (bytes > left) bound = Math.max(0, left);
  return bound === null ? null : `This message of ${bytes} bytes is above the ${bound} bytes the validators check: if it does not reach the program, the session is paid for up to its end.`;
};

// A session's refusal, or the end of a wait for an answer that cannot come:
// `reason` rows-used, terminated, closed or program-ended where the wait
// ended (awaitOutput), null otherwise; `code` the program's task code where
// it ended before its session opened.
export class SessionError extends Error {
  constructor(message, reason = null, code = null) {
    super(message);
    this.name = 'SessionError';
    this.reason = reason;
    this.code = code;
  }
}

// The text of the end of a wait for an answer where the output rows number
// the rows the purchase admits and none answers the input.
export const ROWS_USED = 'the rows of this purchase are used: this input gets no answer';
// What sendInput() and close() of a handle whose order waits for its
// approval end with (a SessionError), nothing sent.
export const WAITS_FOR_APPROVAL = (order) => `Order ${order} waits for its approval: nothing was sent. attachSession(${order}) approves it.`;

const ZERO_HEAD = ethers.ZeroHash;
const LOW_ACKS = 2n ** 32n;
// The text of an output's plaintext, its UTF-8 decoded with a byte order
// mark at its beginning kept as its first character, as the row's digest
// covers it.
const OUTPUT_TEXT = new TextDecoder('utf-8', { ignoreBOM: true });

// The rows of order `orderId` of `event` (OutputRow or InputRow) at the
// positions from `held` to `count` - 1, read by walking the chain back from
// `lastBlock`, the block of the last row the state names: all rows of a block
// in one query of that block alone (ChainReads.logsAt), then the block the
// lowest of them names as its previousBlock, until the row at `held` is read;
// [{ position, row, block, previousBlock, signature }] in position order, the
// signature null for an input row. NotHeld where the
// rows are not all read, or where the head they fold `head` (the one after
// the rows held) to is not `stateHead`: a replica behind answers a block's
// query with fewer logs, and the walk is made again.
const walkRows = async ({ reads, pox, orderId, event, held, head, count, lastBlock, stateHead }) => {
  if (count <= held) return [];
  const address = await pox.getAddress();
  const topics = [pox.interface.getEvent(event).topicHash, ethers.toBeHex(orderId, 32)];
  const rows = new Map();
  for (let block = lastBlock; ;) {
    const logs = await reads.logsAt(block, address, topics);
    const found = [];
    for (const log of logs) {
      const parsed = pox.interface.parseLog({ topics: log.topics, data: log.data });
      const position = Number(parsed.args.position);
      if (position < held || position >= count) continue;
      found.push(position);
      rows.set(position, { position, row: ethers.getBytes(parsed.args.row), block, previousBlock: Number(parsed.args.previousBlock), signature: parsed.args.signature ?? null });
    }
    if (found.length === 0) throw new NotHeld(`no ${event} of order ${orderId} at or past position ${held} in block ${block}`);
    const lowest = Math.min(...found);
    if (lowest === held) break;
    const previous = rows.get(lowest).previousBlock;
    if (previous >= block) throw new NotHeld(`the ${event} of position ${lowest - 1} of order ${orderId} is not in block ${block}`);
    block = previous;
  }
  const ordered = [];
  let folded = head;
  for (let position = held; position < count; position += 1) {
    const row = rows.get(position);
    if (!row) throw new NotHeld(`the ${event} of position ${position} of order ${orderId} was not read`);
    folded = foldHead(folded, row.row);
    ordered.push(row);
  }
  if (folded !== stateHead) throw new NotHeld(`the ${event} rows of order ${orderId} do not fold to the head of its state`);
  return ordered;
};

// The names of the code of an error row (msg.code) by the notices' table
// (spec/output-seal.json notices.table: 5 a payload with no input handler, 7
// an input that begins with a reserved prefix, 50 a row outside the layouts,
// 51 an input whose seq is not the next, 52 an input that does not open, 53 a
// securelock without sessions, 54 a replay not served, 61 an output above
// the bound of what the trustedzone takes back; writer.outsideCode
// 4,294,967,295, a step whose envelope is outside its form); every other
// code is a step's task code, named by the task codes' table, 33 by the text
// of an input the session ended before the program answered (handover.json
// texts.notAnswered).
export const SESSION_ERROR_CODE_NAMES = {
  5: 'handler-not-defined',
  7: 'input-reserved-prefix',
  33: 'not answered before the session ended',
  50: 'input-malformed',
  51: 'input-out-of-order',
  52: 'input-undecryptable',
  53: 'unsupported-securelock',
  54: 'session-replay-unavailable',
  61: 'output-too-large',
  4294967295: 'output-malformed'
};

// The text of the notice of a program that ended before its session opened,
// whose code is the program's: a reader tells it by its row's bytes 47 to
// 78, the output row's digest of this text's UTF-8 at the row's position
// under the order's proof key and head (proofTags.outputRowDigest;
// spec/output-seal.json notices.rule, notices.programEnded).
export const PROGRAM_ENDED_TEXT = "SESSION_PROGRAM_ENDED: the program ended before its session opened; its code is this row's.";

// Whether the row read `read` (sessionRows.readOutputRow) at `position` is
// the notice of a program that ended before its session opened: its reading
// stands, its status is error and its bytes 47 to 78 are the output row's
// digest of PROGRAM_ENDED_TEXT at that position under the proof key `key`
// and the head of `order`.
export const endedNotice = async (read, key, order, position) =>
  read.why === null && read.status === 'error' && equalBytes(read.sha256, await outputRowDigest(key, order, position, utf8Bytes(PROGRAM_ENDED_TEXT)));

// Whether the row read `read` is the notice of a program that ended before
// its session opened, as the read of its row found (endedNotice, kept on the
// reading as programEnded).
export const programEnded = (read) => read.programEnded === true;

// The name of the code of an error row read `read`: program-ended for the
// notice of a program that ended before its session opened, else by
// SESSION_ERROR_CODE_NAMES and the task codes' table; null for a row of
// another status.
export const sessionCodeName = (read) => {
  if (read.status !== 'error') return null;
  if (programEnded(read)) return 'program-ended';
  return SESSION_ERROR_CODE_NAMES[read.code] ?? taskStatusName(read.code);
};

export class EthernityCloudSession {
  // The handle of the session of `record`'s request (runner.newRecord),
  // copied here: the chain, the PoX and the account of the request, its
  // challenge, its trustedzone's certificate and key set, the storage its
  // files went to and the PoX it went through. Of the runner it reads its
  // clock, whether it is closed, its entry's inputLimit and its PoX
  // contract's contracts at an address (pox.at); it calls its chainReads,
  // sender, polled, keysOf, verifyProtocol, setInForce, resultLimit,
  // runAllowance, trustedZoneBuilds, keySetOf, endedUnapproved,
  // terminateOrder, orderResult and dispatchECEvent.
  constructor(runner, record) {
    this.runner = runner;
    this.record = { ...record, secureLock: { ...record.secureLock }, trustedZone: { ...record.trustedZone } };
    this.orderId = Number(record.orderId);
    // Whether the order is terminated once its program ended before its
    // session opened (setTerminateEnded), and whether that was done.
    this.terminateEnded = true;
    this.endedTerminated = false;
    // The verified start: { taskWallet, attestation, startHead }, null until
    // SessionStarted has been read and verified; startRefusal names the test
    // a start failed.
    this.start = null;
    this.startRefusal = null;
    // The session's state at the block of the last read that stood
    // (sessionOf, orderTerminatedAt and the block's number and time), null
    // before one; a read whose status or counts fall below it is a replica
    // behind and is passed over.
    this.state = null;
    // The rows held of each direction, in position order, { position, row,
    // block, read }, read its reading (sessionRows.readOutputRow,
    // readInputRow), and the head they fold to.
    this.outputRows = [];
    this.outputHead = null;
    this.inputRows = [];
    this.inputHead = ZERO_HEAD;
    // The outputs given, in their rows' order; the rows whose output is given
    // or that give none (a row that fails its test, a row of status save);
    // the row whose object is waited for, { position, since }, since the
    // chain time of the read that first found it not served; the outputs
    // pollOutputs gave.
    this.outputs = [];
    this.given = 0;
    this.objectWait = null;
    this.polled = 0;
    // The read of the state and the rows in flight (_rowsRead), and the
    // giving of the outputs in flight (_giving): one of each at a time. The
    // input rows this handle's own landed rows name: the position of the
    // last of them and 1.
    this.reading = null;
    this.givingNow = null;
    this.landedInputs = 0;
    // The last of this handle's sends (sendInput, close, terminate): each
    // waits for the one before; the bytes of the sealed inputs this handle
    // sent; the bound of a message (_messageMax), read once.
    this.sending = Promise.resolve();
    this.sentBytes = 0;
    this.messageMax = null;
    // The summary of the order's result the handle answers (_summaryOnce):
    // the read in flight or answered, null before one and after one that
    // ended with an error; whether one is answered.
    this.summarizing = null;
    this.summarized = false;
    // The test of a waited close (_closeGuard): the close row's block time
    // once orderCloseRowAt answered it, the limit of a final result in
    // seconds once read, and whether CLOSE_AWAITS was told.
    this.closeRowAt = null;
    this.resultLimit = null;
    this.awaitsTold = false;
    // The count of the failed reads of _read (runner.failedReads), told at
    // WARNING once they have failed for READS_FAILING_SECONDS.
    this.failedReads = runner.failedReads(`session ${this.orderId}`);
  }

  // The handle of the session of `record`'s order: its hours and its end
  // (orderPlacedAt and its request's seconds) and its start deadline
  // (orderApprovedAt, its start time-out and a second), read at one block,
  // the head read first, and made again while a read fails (runner.polled);
  // the keys of its request (runner.keysOf). `read`, where given, is the
  // caller's last read of the order's status, { block, processing }: the
  // figures are read at a head not below its block, and of an order read
  // PROCESSING an orderApprovedAt of 0 is no answer (a replica behind): the
  // read is made again. An order with no approval time gets a handle whose
  // sendInput() and close() read it first (_approved).
  static async create(runner, record, read = null) {
    const session = new EthernityCloudSession(runner, record);
    const contract = session.record.poxContract.getContract();
    const reads = runner.chainReads();
    const id = session.orderId;
    const [stamp, placedAt, approvedAt, declared] = await runner.polled(async () => {
      const block = (await reads.head()).number;
      if (read && block < read.block) throw new NotHeld(`the head ${block} is below block ${read.block}, at which order ${id} was read`);
      const placed = await reads.call(block, contract, '_getOrder', id);
      const figures = [
        await reads.call(block, contract, 'getDORequestStamp', placed[2]),
        Number(await reads.call(block, contract, 'orderPlacedAt', id)),
        Number(await reads.call(block, contract, 'orderApprovedAt', id)),
        await reads.call(block, contract, 'orderDeclared', id)
      ];
      if (read && read.processing && figures[2] === 0) throw new NotHeld(`order ${id}, read PROCESSING, holds no approval time at block ${block}`);
      return figures;
    });
    session.durationHours = Number(stamp[4]) / 3600;
    session.end = placedAt + Number(stamp[4]);
    session.approvedAt = approvedAt;
    session.startDeadline = approvedAt + Number(declared[2]) + 1;
    const secrets = await runner.keysOf(session.record);
    if (!secrets) {
      throw new SessionError(`the challenge of order ${session.orderId}'s request is not in the result key store (${openResultKeyStore().location()})`);
    }
    session.proofKey = await proofKey(secrets.clientChallenge);
    session.resultSeed = secrets.seed;
    return session;
  }

  // The order the session's tags name, with the task wallet of its start.
  _order(taskWallet) {
    const { chainId, pox } = this.record;
    return { chainId, pox, orderId: this.orderId, taskWallet };
  }

  // The pause between two reads of a wait: CHAIN_POLL_SECONDS of the
  // runner's clock; once the runner's close() was called the wait ends with
  // the error of an ended run (sends.runEnded, ECError.CLOSED).
  async _pause() {
    if (this.runner.closed) throw runEnded();
    await this.runner.clock.sleep(CHAIN_POLL_SECONDS);
  }

  /* --------------------------------------------------------------- reading */

  /** Reads the session at one block and gives the outputs of the rows held:
      its state and its rows one read at a time, a caller while a read is in
      flight given what that read found (_rowsRead), made again every
      CHAIN_POLL_SECONDS of the runner's clock while the state held is of a
      block before the one the runner's newest send was decided at
      (_stateHeld); then the outputs of the rows held, one giving at a time
      (_giving). */
  async read() {
    await this._rowsRead();
    while (this.state && !this._stateHeld() && !this.runner.closed) {
      await this.runner.clock.sleep(CHAIN_POLL_SECONDS);
      await this._rowsRead();
    }
    await this._giving();
  }

  // The read of the session's state and rows (_read), one at a time: a
  // caller while one is in flight is given that read's answer.
  _rowsRead() {
    if (!this.reading) this.reading = this._read().finally(() => { this.reading = null; });
    return this.reading;
  }

  // A read of the session's state and rows (_read) that begins after the
  // call: the read in flight, where one is, is waited for first. Answers
  // whether it stood.
  async _freshRead() {
    while (this.reading) await this.reading;
    return this._rowsRead();
  }

  // The giving of the outputs of the rows held (_give), one at a time: a
  // caller while one is in flight is given that one, which gives every row
  // held until it ends.
  _giving() {
    if (!this.givingNow) this.givingNow = this._give().finally(() => { this.givingNow = null; });
    return this.givingNow;
  }

  // The read: the head, then sessionOf and orderTerminatedAt at its block;
  // the start once the state names one (in its startBlock, verified); the
  // rows of each direction the state names past those held (walkRows), each
  // output row's reading holding whether it is the notice of a program that
  // ended before its session opened (endedNotice). Answers whether it stood:
  // a read that fails, or that a replica answers for a block it does not
  // hold, keeps what is held, and so does a state whose status, counts or
  // block fall below the state held or whose inputs fall below the rows this
  // handle landed (landedInputs), a replica behind; the next read is made
  // again. Reads that fail for READS_FAILING_SECONDS with none answering are
  // told at WARNING (failedReads), and once more when a read answers.
  async _read() {
    const reads = this.runner.chainReads();
    const pox = this.record.poxContract.getContract();
    let head;
    let state;
    try {
      head = await reads.head();
      const s = await reads.call(head.number, pox, 'sessionOf', this.orderId);
      state = {
        taskWallet: s[0], startedAt: Number(s[1]), startBlock: Number(s[2]), status: Number(s[3]), outputs: Number(s[4]), inputs: Number(s[5]),
        lastOutputBlock: Number(s[6]), lastInputBlock: Number(s[7]), lastOutputAt: Number(s[8]), admitted: Number(s[9]),
        outputHead: s[10], inputHead: s[11], block: head.number, timestamp: head.timestamp,
        terminatedAt: Number(await reads.call(head.number, pox, 'orderTerminatedAt', this.orderId))
      };
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      this.runner.dispatchECEvent(`Session ${this.orderId}: a read failed (${error.message}); it is made again`, ECLog.DEBUG);
      this.failedReads.failed(error);
      return false;
    }
    const held = this.state;
    if ((held && (state.status < held.status || state.outputs < held.outputs || state.inputs < held.inputs || state.block < held.block)) ||
        state.inputs < this.landedInputs) {
      this.failedReads.answered();
      return false;
    }
    this.state = state;
    if (state.status === 0) {
      this.failedReads.answered();
      return true;
    }
    try {
      if (!this.start && !this.startRefusal) await this._takeStart(reads, pox, state);
      if (!this.start) {
        this.failedReads.answered();
        return true;
      }
      const outputs = await walkRows({
        reads, pox, orderId: this.orderId, event: 'OutputRow', held: this.outputRows.length, head: this.outputHead,
        count: state.outputs, lastBlock: state.lastOutputBlock, stateHead: state.outputHead
      });
      const order = this._order(this.start.taskWallet);
      for (const row of outputs) {
        row.read = await readOutputRow({ row: row.row, position: row.position, key: this.proofKey, order });
        row.read.programEnded = await endedNotice(row.read, this.proofKey, order, row.position);
        this.outputRows.push(row);
        this.outputHead = foldHead(this.outputHead, row.row);
      }
      const inputs = await walkRows({
        reads, pox, orderId: this.orderId, event: 'InputRow', held: this.inputRows.length, head: this.inputHead,
        count: state.inputs, lastBlock: state.lastInputBlock, stateHead: state.inputHead
      });
      for (const row of inputs) {
        row.read = await readInputRow({ row: row.row, key: this.proofKey, order });
        this.inputRows.push(row);
        this.inputHead = foldHead(this.inputHead, row.row);
      }
      this.failedReads.answered();
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      this.runner.dispatchECEvent(`Session ${this.orderId}: its rows were not read at block ${state.block} (${error.message}); they are read again`, ECLog.DEBUG);
      this.failedReads.failed(error);
    }
    return true;
  }

  // The start of the session `state` names: its one SessionStarted log in
  // the state's startBlock, of the state's task wallet, verified by its DER
  // signature, its length and its tag (sessionRows.startCheck) under the
  // certificate of the build of the trustedzone's name under which its DER
  // signature verifies (_builds, at the state's block); that build is the
  // record's trustedzone from then on, and a key set of another build is
  // read again for the next input. A start that fails a test is refused,
  // and no row and no result of the session is used. NotHeld where the block
  // holds no such log, or more than one.
  async _takeStart(reads, pox, state) {
    const topics = [pox.interface.getEvent('SessionStarted').topicHash, ethers.toBeHex(this.orderId, 32)];
    const logs = await reads.logsAt(state.startBlock, await pox.getAddress(), topics);
    if (logs.length !== 1) throw new NotHeld(`${logs.length} SessionStarted logs of order ${this.orderId} in block ${state.startBlock}`);
    const { taskWallet, attestation } = pox.interface.parseLog({ topics: logs[0].topics, data: logs[0].data }).args;
    if (taskWallet.toLowerCase() !== String(state.taskWallet).toLowerCase()) throw new NotHeld(`the SessionStarted log of order ${this.orderId} names another task wallet`);
    const bytes = ethers.getBytes(attestation);
    const order = this._order(taskWallet);
    let why = 'der';
    let build = null;
    for await (const candidate of this._builds(state.block)) {
      why = await startCheck({ attestation: bytes, keyPem: candidate.certificate, key: this.proofKey, order });
      if (why !== 'der') {
        build = candidate;
        break;
      }
    }
    if (why) {
      this.startRefusal = why;
      this.runner.dispatchECEvent(`Session ${this.orderId}: the start fails its ${why} test; no row and no result of this session is used`, ECLog.ERROR);
      return;
    }
    const { trustedZone } = this.record;
    if (build.hash !== trustedZone.imageHash) Object.assign(trustedZone, { imageHash: build.hash, certificate: build.certificate, keySet: null });
    this.start = { taskWallet, attestation: bytes, startHead: startHead({ ...order, attestation: bytes }) };
    this.outputHead = this.start.startHead;
    this.runner.dispatchECEvent(`Session: task wallet attested by the trustedzone ${trustedZone.name} build ${build.hash}: ${taskWallet}`);
  }

  // The builds a start is verified under, each { hash, certificate } once:
  // the record's trustedzone where it holds a certificate, then the builds
  // of its name at `block` (runner.trustedZoneBuilds).
  async *_builds(block) {
    const { trustedZone } = this.record;
    const seen = new Set();
    if (trustedZone.certificate) {
      seen.add(trustedZone.imageHash);
      yield { hash: trustedZone.imageHash, certificate: trustedZone.certificate };
    }
    if (trustedZone.name) yield* this.runner.trustedZoneBuilds(this.record, block, seen);
  }

  // The outputs of the output rows held past those given, in their order,
  // at the chain time of the state held: a row that fails its test is not
  // used and a row of status save gives no output; a used row's stored
  // object is read by spec/output-seal.json's reader (readOutputObject)
  // through the storage of the request (fetchObject). While the bytes served
  // under a row's pointer are not its object, that row and the rows after it
  // wait, until OBJECT_WAIT_SECONDS of chain time after the read that first
  // found it so, after which its output is given as not served (why
  // pointer).
  async _give() {
    while (this.given < this.outputRows.length) {
      const { state } = this;
      const { position, read } = this.outputRows[this.given];
      if (read.why) {
        this.runner.dispatchECEvent(`Session output ${position}: the row fails its ${read.why} test -- not used`, ECLog.WARNING);
        this.given += 1;
        continue;
      }
      if (read.status === 'save') {
        this.given += 1;
        continue;
      }
      const none = read.digest.every((b) => b === 0);
      const cid = none ? null : ipfsClient.pointerCid(read.kind, read.digest);
      const object = cid === null ? null : await this._fetchObject(cid);
      const opened = await readOutputObject({
        row: read, object, orderId: this.orderId, position, chainId: this.record.chainId, pox: this.record.pox, seed: this.resultSeed,
        key: this.proofKey, taskWallet: this.start.taskWallet
      });
      if (opened.why === 'pointer') {
        if (!this.objectWait || this.objectWait.position !== position) this.objectWait = { position, since: state.timestamp };
        if (state.timestamp < this.objectWait.since + OBJECT_WAIT_SECONDS) return;
      }
      this.objectWait = null;
      const output = {
        position,
        ack: read.ack < LOW_ACKS ? Number(read.ack) : -1,
        rowAck: read.ack.toString(),
        status: read.status,
        code: read.code,
        name: sessionCodeName(read),
        cid,
        data: opened.plaintext ? OUTPUT_TEXT.decode(opened.plaintext) : null,
        block: Number(read.block),
        why: opened.why || null
      };
      if (opened.why) {
        this.runner.dispatchECEvent(`Session output ${position}: its object ${opened.why === 'pointer' ? 'was not served' : `does not open (${opened.why})`}`, ECLog.WARNING);
      }
      this.outputs.push(output);
      this.given += 1;
    }
  }

  // The output that answers the input row at `position`, null where none is
  // given yet.
  _answer(position) {
    return this.outputs.find((output) => output.ack === position) || null;
  }

  // Why no output can answer the input row at `position`, read at the block
  // of the last read, as a SessionError: a row of the notice of a program
  // that ended before its session opened (program-ended, its code); the rows
  // of the session all held and none of them that answers it, where they
  // number the rows the purchase admits (rows-used), and where the session
  // is closed, by a termination (terminated) or otherwise (closed). Null
  // where an answer can come, or one held waits for its object.
  _noAnswer(position) {
    const { state } = this;
    if (!state || !this.start) return null;
    const ended = this.outputRows.find((row) => !row.read.why && programEnded(row.read));
    if (ended) {
      const { code } = ended.read;
      return new SessionError(`The program of order ${this.orderId} ended before its session opened, under ${taskStatusName(code)} (${code}): this input gets no answer.`, 'program-ended', code);
    }
    if (this.outputRows.length < state.outputs) return null;
    if (this.outputRows.some((row) => !row.read.why && row.read.status !== 'save' && row.read.ack === BigInt(position))) return null;
    if (state.outputs >= state.admitted) return new SessionError(`Session ${this.orderId}: ${ROWS_USED}.`, 'rows-used');
    if (state.status !== 3) return null;
    if (state.terminatedAt) return new SessionError(`Order ${this.orderId} is terminated: this input gets no answer.`, 'terminated');
    return new SessionError(`The session of order ${this.orderId} is closed: this input gets no answer.`, 'closed');
  }

  // The rows of the session all held at the last read: as many of each
  // direction as its state names.
  _held() {
    const { state } = this;
    return Boolean(state && this.start && this.inputRows.length === state.inputs && this.outputRows.length === state.outputs);
  }

  // The seq the enclave expects of the next input: over the order's input
  // rows in their order, one more for each that reads as an input
  // (suite2Inputs.readingRule) and carries the seq expected then; a row
  // outside the layouts and an input of another seq take none.
  _nextSeq() {
    let next = 0n;
    for (const { read } of this.inputRows) {
      if (read.kind === 'input' && read.seq === next) next += 1n;
    }
    return next;
  }

  // The positions of the order's input rows, the close's but, that no output
  // row held answers.
  _unanswered() {
    const answered = new Set(this.outputRows.filter((row) => !row.read.why && row.read.status !== 'save' && row.read.ack < LOW_ACKS).map((row) => Number(row.read.ack)));
    return this.inputRows.filter((row) => row.read.kind !== 'close' && !answered.has(row.position)).map((row) => row.position);
  }

  /* ------------------------------------------------------------------ status */

  /** The chain seconds left to the order's end at the block of a read, 0 at
      or past it. */
  async remainingSeconds() {
    await this.read();
    return this.state ? Math.max(0, this.end - this.state.timestamp) : null;
  }

  /** Whether the session runs at the block of a read: started, its status 1
      or 2, its order not terminated, before its end. */
  async isRunning() {
    await this.read();
    const { state } = this;
    return Boolean(state && this.start && (state.status === 1 || state.status === 2) && !state.terminatedAt && state.timestamp < this.end);
  }

  /** The handles of the order's input rows but its close row,
      { orderId, position }, in their order, once a read holds every row of
      the session (none before its start, nor of a start that fails its
      test), read every CHAIN_POLL_SECONDS of the runner's clock. */
  async handles() {
    for (let reads = 0; ; reads += 1) {
      if (reads > 0) await this._pause();
      await this.read();
      if (this.startRefusal || (this.state && this.state.status === 0)) return [];
      if (this._held()) return this.inputRows.filter((row) => row.read.kind !== 'close').map((row) => ({ orderId: this.orderId, position: row.position }));
    }
  }

  /** The session as a read finds it at one block: { orderId, running,
      sessionStatus, terminated, remainingSeconds, admitted, inputs, outputs,
      unanswered (the positions of the input rows no output answers),
      outputsGiven }. */
  async getStatus() {
    const running = await this.isRunning();
    const { state } = this;
    return {
      orderId: this.orderId,
      running,
      sessionStatus: state ? state.status : null,
      terminated: Boolean(state && state.terminatedAt),
      remainingSeconds: state ? Math.max(0, this.end - state.timestamp) : null,
      admitted: state ? state.admitted : null,
      inputs: state ? state.inputs : null,
      outputs: state ? state.outputs : null,
      unanswered: this._unanswered(),
      outputsGiven: this.outputs.length
    };
  }

  /* ------------------------------------------------------------------- input */

  /** Sends `data` (made a string) as the session's next input, and answers
      its handle, { orderId, position }: the order and the position of its
      input row. It waits for this handle's sends before it; a handle whose
      order held no approval time reads it first (_approved), and while there
      is none ends with a SessionError (WAITS_FOR_APPROVAL), or, once the
      order has ended unapproved, with the runner's RequestError that says so
      and what stands of its request. It waits for the session's start (to
      its start deadline) and for a read that holds every row of the session
      (_ready); then it refuses with a SessionError,
      sending nothing: an order terminated (terminated) or a session that
      takes no input (closed); from SEND_CUTOFF_SECONDS before the order's
      end on, by the read's block time, and by the head's time read once
      more after the add; past MAX_SESSION_MESSAGES messages
      (the seq the enclave expects, _nextSeq, at it); where no output row is
      left for an answer, or only the close row's place among the inputs
      (rows-used). The input is sealed to the suite-2 key of the trustedzone
      build the start verifies under (its key set read through the gate,
      runner.keySetOf, where the record holds none) as an envelope of kind
      0x04 naming the order, and added to the caller's own
      IPFS API, which answers the CID the runner gives its bytes
      (ipfs.Storage.uploadToIPFS) before any row names it; without such an
      API nothing is sent (NO_INPUT_STORAGE). A sealed input above the bound
      of a message, or past SESSION_BYTES of this handle's inputs together,
      is told (sizeText) and sent. Its row of version 2 (the seq, the order,
      the input row's digest of its plaintext at its seq under the order's
      proof key, proofTags.inputRowDigest, the pointer of its object and its
      tag) goes through the runner's sender, its effect an InputRow of the
      order with equal bytes, found by the walk; the handle is the position
      of the InputRow in its receipt, or of the row the effect found. */
  sendInput(data) {
    return this._queued(() => this._send(String(data)));
  }

  // `send()` once this handle's sends before it have ended.
  _queued(send) {
    const run = this.sending.then(send);
    this.sending = run.catch(() => {});
    return run;
  }

  // The approval of a handle whose order held no approval time when it was
  // read (an attach that did not approve, or of an order that had ended
  // unapproved): orderApprovedAt, orderDeclared and getOrderStatus read at
  // one block, the head read first, made again while a read fails
  // (runner.polled). While the approval time is 0 nothing is sent: a
  // SessionError (WAITS_FOR_APPROVAL) of an order that waits for it, and of
  // one that has ended the runner's RequestError of an order that ended
  // unapproved, with what stands of its request at that block
  // (runner.endedUnapproved). Else the handle takes its approval time and
  // its start deadline from that read.
  async _approved() {
    if (this.approvedAt !== 0) return;
    const reads = this.runner.chainReads();
    const contract = this.record.poxContract.getContract();
    const [block, approvedAt, declared, status] = await this.runner.polled(async () => {
      const { number } = await reads.head();
      return [
        number, Number(await reads.call(number, contract, 'orderApprovedAt', this.orderId)), await reads.call(number, contract, 'orderDeclared', this.orderId),
        Number(await reads.call(number, contract, 'getOrderStatus', this.orderId))
      ];
    });
    if (approvedAt === 0 && status !== ORDER_OPEN && status !== ORDER_PROCESSING) {
      throw await this.runner.endedUnapproved(reads, block, this.orderId, this.record.doRequestId, 'nothing was sent');
    }
    if (approvedAt === 0) throw new SessionError(WAITS_FOR_APPROVAL(this.orderId));
    this.approvedAt = approvedAt;
    this.startDeadline = approvedAt + Number(declared[2]) + 1;
  }

  // The state of a read of the state and the rows alone that began after the
  // call and stood (_freshRead), at which the session is started and every
  // row of it is held, read every CHAIN_POLL_SECONDS of the runner's clock;
  // no output's object is fetched for it. A start that fails its test, an
  // order terminated before its start and one with no start at its start
  // deadline end the wait with a SessionError.
  async _ready() {
    for (let reads = 0; ; reads += 1) {
      if (reads > 0) await this._pause();
      const stood = await this._freshRead();
      if (this.startRefusal) throw new SessionError(`The session's start fails its ${this.startRefusal} test: nothing was sent.`);
      const { state } = this;
      if (stood && this._held()) return state;
      if (state && !this.start && state.terminatedAt) throw new SessionError(`Order ${this.orderId} is terminated: nothing was sent.`, 'terminated');
      if (state && !this.start && state.timestamp >= this.startDeadline) {
        throw new SessionError(`Order ${this.orderId} has no start at its start deadline ${this.startDeadline}: nothing was sent.`);
      }
    }
  }

  // The bound of a message of the session: messageMaxBytes of the parameter
  // set in force at the order's approval, else DEFAULT_MESSAGE_MAX_BYTES;
  // read once, at `block`.
  async _messageMax(block) {
    if (this.messageMax === null) {
      const set = await this.runner.setInForce(block, this.record, this.approvedAt);
      this.messageMax = set === null ? DEFAULT_MESSAGE_MAX_BYTES : Number(set[SET_MESSAGE_MAX_BYTES]);
    }
    return this.messageMax;
  }

  async _send(text) {
    await this._approved();
    const { storage } = this.record;
    if (!storage || !storage.api) throw new SessionError(NO_INPUT_STORAGE);
    const state = await this._ready();
    const id = this.orderId;
    if (state.terminatedAt) throw new SessionError(`Order ${id} is terminated: no input is sent.`, 'terminated');
    if (state.status !== 1) throw new SessionError(`The session of order ${id} takes no input (its status is ${state.status}): nothing was sent.`, 'closed');
    const cutoff = this.end - SEND_CUTOFF_SECONDS;
    const late = () => new SessionError(`Order ${id} ends at ${this.end}: an input from ${cutoff} on gets a late notice, and nothing was sent.`);
    if (state.timestamp >= cutoff) throw late();
    const seq = this._nextSeq();
    if (seq >= BigInt(MAX_SESSION_MESSAGES)) throw new SessionError(`The session of order ${id} holds its ${MAX_SESSION_MESSAGES} messages: nothing was sent.`);
    if (state.admitted - state.outputs - this._unanswered().length <= 0 || state.admitted - state.inputs <= 1) {
      throw new SessionError(`Session ${id}: the rows of this purchase are used; nothing was sent.`, 'rows-used');
    }
    const plaintext = utf8Bytes(text);
    const { chainId, pox: poxAddress, trustedZone } = this.record;
    if (!trustedZone.keySet) {
      if (!this.record.contracts) await this.runner.verifyProtocol(this.record);
      trustedZone.keySet = await this.runner.keySetOf(this.record.contracts, state.block, this.record.secureLock.imageHash, trustedZone.imageHash, trustedZone.unsafe);
    }
    const envelope = await sealEnvelope({
      kind: KIND.sessionInput, publicKey: trustedZone.keySet.publicKey, keyVersion: trustedZone.keySet.keyVersion, orderId: id, chainId, pox: poxAddress, plaintext
    });
    const told = sizeText(envelope.length, await this._messageMax(state.block), SESSION_BYTES - this.sentBytes);
    if (told) this.runner.dispatchECEvent(told, ECLog.WARNING);
    const cid = await storage.uploadToIPFS(envelope);
    const reads = this.runner.chainReads();
    if ((await this.runner.polled(() => reads.head())).timestamp >= cutoff) throw late();
    const pointer = ipfsClient.cidPointer(cid);
    const order = this._order(this.start.taskWallet);
    const row = await inputRow({
      seq, checksum: await inputRowDigest(this.proofKey, order, seq, plaintext), kind: pointer.kind, digest: pointer.digest, key: this.proofKey, order
    });
    const pox = this.record.poxContract.getContract();
    const before = { count: state.inputs, head: this.inputHead };
    const landed = await this.runner.sender().send({
      what: `The input row of session ${id}`,
      build: async () => ({ to: await pox.getAddress(), data: pox.interface.encodeFunctionData('addInput', [id, row]) }),
      effect: (block) => this._inputLanded(block, row, before)
    });
    const position = this._landedPosition(pox, landed, row);
    this.landedInputs = Math.max(this.landedInputs, position + 1);
    this.sentBytes += envelope.length;
    this.runner.dispatchECEvent(`Session input ${seq} of order ${id} is its input row ${position} (${cid}).`);
    return { orderId: id, position };
  }

  // The effect of an input row `row` sent when the session held the input
  // rows `before` ({ count, head }), at `block`: the position of an InputRow
  // of the order with equal bytes at or past the count, false where the rows
  // to the state's count at `block` hold none; NotHeld where they are not all
  // read (walkRows).
  async _inputLanded(block, row, before) {
    const reads = this.runner.chainReads();
    const pox = this.record.poxContract.getContract();
    const s = await reads.call(block, pox, 'sessionOf', this.orderId);
    const rows = await walkRows({
      reads, pox, orderId: this.orderId, event: 'InputRow', held: before.count, head: before.head,
      count: Number(s[5]), lastBlock: Number(s[7]), stateHead: s[11]
    });
    const mine = rows.find((r) => ethers.hexlify(r.row) === ethers.hexlify(row));
    return mine ? mine.position : false;
  }

  // The position of the input row `row` the send `landed` stands for: the
  // InputRow of the order with equal bytes in its receipt, else its effect.
  _landedPosition(pox, landed, row) {
    if (landed.receipt) {
      for (const log of landed.receipt.logs || []) {
        let parsed = null;
        try {
          parsed = pox.interface.parseLog(log);
        } catch (error) {
          parsed = null;
        }
        if (parsed && parsed.name === 'InputRow' && Number(parsed.args.orderId) === this.orderId && ethers.hexlify(parsed.args.row) === ethers.hexlify(row)) {
          return Number(parsed.args.position);
        }
      }
    }
    return landed.effect;
  }

  /* ------------------------------------------------------------------ output */

  /** The bytes served under `cid` in one round over the endpoints
      (ipfs.Storage.getFileContent: the caller's own API, the network's
      gateway, the public one), held to the CID and to the bound of an output's
      object, or null when none served them. */
  async _fetchObject(cid) {
    const storage = this.record.storage || new ipfsClient.Storage();
    return storage.getFileContent(cid, ipfsClient.ETHERNITY_GATEWAY, OUTPUT_OBJECT_MAX_BYTES);
  }

  /** The outputs given since the last call (read): every output once, in
      its row's order, also to a caller while another call is in flight. An
      output is { position, ack, rowAck, status, code, name, cid, data,
      block, why }: position its row's; ack the position of the input row it
      answers, -1 where it answers no input of this session (rowAck the row's
      ack, its 8 bytes as a decimal string: 2^64 - 1 a row that answers no
      input, 2^63 + p the answer of a predecessor's replay p); status ok,
      late or error; code the row's; name the name of an error row's code
      (sessionCodeName); cid the CID of its object, null for none; data the
      object's text, opened with the request's result key, null without one;
      block the newest block the trustedzone had taken when it made the row;
      why, the reader's test the object fails, where it does not open
      (pointer: not served within OBJECT_WAIT_SECONDS), null where none fails.
      Where one is the
      notice of a program that ended before its session opened, the order is
      terminated (_terminateEnded). */
  async pollOutputs() {
    await this.read();
    const fresh = this.outputs.slice(this.polled);
    this.polled = this.outputs.length;
    if (fresh.some((output) => output.name === 'program-ended')) await this._terminateEnded();
    return fresh;
  }

  /** The output that answers input `handle` ({ orderId, position }, the
      order and the position of its input row: sendInput's): the output whose
      ack is that position, at any position of the session, found among the
      outputs given or by a read made every CHAIN_POLL_SECONDS of the
      runner's clock, for `timeoutSeconds` of chain time from the first read:
      null then. An answer that cannot come ends the wait with a SessionError
      whose reason is rows-used, terminated, closed or program-ended
      (_noAnswer), read at one block; at program-ended the order is
      terminated first (_terminateEnded). */
  async awaitOutput(handle, timeoutSeconds = 300) {
    if (!handle || typeof handle !== 'object' || Number(handle.orderId) !== this.orderId || !Number.isSafeInteger(handle.position) || handle.position < 0) {
      throw new TypeError(`awaitOutput takes the handle of an input of order ${this.orderId}, { orderId, position }, not ${JSON.stringify(handle)}`);
    }
    let until = null;
    for (let reads = 0; ; reads += 1) {
      const answer = this._answer(handle.position);
      if (answer && answer.name !== 'program-ended') return answer;
      const ended = answer
        ? new SessionError(`The program of order ${this.orderId} ended before its session opened, under ${taskStatusName(answer.code)} (${answer.code}): this input gets no answer.`, 'program-ended', answer.code)
        : this._noAnswer(handle.position);
      if (ended) {
        if (ended.reason === 'program-ended') await this._terminateEnded();
        throw ended;
      }
      if (reads > 0 && this.state) {
        if (until === null) until = this.state.timestamp + timeoutSeconds;
        else if (this.state.timestamp >= until) return null;
      }
      if (reads > 0) await this._pause();
      await this.read();
    }
  }

  /** The outputs given until `count` of them are, or for `timeoutSeconds`
      of chain time (pollOutputs). */
  async waitOutputs(count = 1, timeoutSeconds = 300) {
    const collected = [];
    let until = null;
    for (;;) {
      collected.push(...await this.pollOutputs());
      if (collected.length >= count) return collected;
      if (this.state) {
        if (until === null) until = this.state.timestamp + timeoutSeconds;
        else if (this.state.timestamp >= until) return collected;
      }
      await this._pause();
    }
  }

  /** Gives `callback` each output as pollOutputs gives it, every
      CHAIN_POLL_SECONDS of the runner's clock, until the session is closed
      and every output of its rows is given, the runner is closed, or the
      stop() it returns is called. */
  onOutput(callback) {
    let stopped = false;
    (async () => {
      while (!stopped && !this.runner.closed) {
        for (const output of await this.pollOutputs()) {
          try { callback(output); } catch (e) {
            this.runner.dispatchECEvent(`Session output callback failed: ${e.message}`, ECLog.WARNING);
          }
        }
        const { state } = this;
        if (state && state.status === 3 && this.given === state.outputs) return;
        await this.runner.clock.sleep(CHAIN_POLL_SECONDS);
      }
    })();
    return () => { stopped = true; };
  }

  /* -------------------------------------------------------------------- ends */

  /** Whether the handle terminates the order once its program ended before
      its session opened (an output of the notice of it): on by default. */
  setTerminateEnded(on) {
    this.terminateEnded = Boolean(on);
  }

  // The order's termination (runner.terminateOrder) once its program ended
  // before its session opened, once, unless setTerminateEnded(false) or the
  // order is terminated already; a termination refused is told.
  async _terminateEnded() {
    if (!this.terminateEnded || this.endedTerminated) return;
    this.endedTerminated = true;
    if (this.state && this.state.terminatedAt) return;
    try {
      await this.runner.terminateOrder(this.orderId);
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      this.runner.dispatchECEvent(`The order ${this.orderId} of a program that ended before its session opened is not terminated (${error.message}).`, ECLog.WARNING);
    }
  }

  /** Closes the session's inputs once this handle's sends before it have
      ended (a handle whose order held no approval time reads it first,
      _approved, and while there is none ends as sendInput() does) and a read
      holds every row (_ready): the close row (0x02 and the order) through
      the runner's sender, its effect orderCloseRowAt not 0 at
      the block the send is judged at, CLOSE_BILLS told at WARNING before it
      where 3,600 s or more of the order are left at the read's block; where
      the rows bought leave no place for it among the inputs the order is
      terminated instead (runner.terminateOrder); nothing is sent to a
      session of status 2 or 3. A close row the sender refuses or that
      reverts (SendRefused, SendReverted) has the session read again
      (_ready): at status 2 or 3 the error's message is told at WARNING and
      the call goes on as for a session found so, at status 1 the error is
      thrown. With `wait` it then answers the order's result as the handle
      sums it up (_summaryOnce), else null; the summary is not awaited behind
      the handle's sends, so terminate() can be called meanwhile, and a
      handle answers one summary: once it is answered, close() sends nothing
      and answers it (null without `wait`). While close() waits for the
      order's end it tells CLOSE_AWAITS once where the order holds no result
      once the limit of a final result has passed since the close row
      (_closeGuard). */
  close(wait = true) {
    const sent = this._queued(async () => {
      if (this.summarized) return;
      await this._approved();
      const state = await this._ready();
      const id = this.orderId;
      if (state.status === 2 || state.status === 3) {
        this.runner.dispatchECEvent(`The session of order ${id} takes no close row (its status is ${state.status}): nothing was sent.`, ECLog.INFO);
      } else if (state.admitted - state.inputs < 1) {
        this.runner.dispatchECEvent(`Session ${id}: the rows of this purchase leave no place for the close row, and the order is terminated.`, ECLog.WARNING);
        await this.runner.terminateOrder(id);
      } else {
        if (this.end - state.timestamp >= 3600) this.runner.dispatchECEvent(CLOSE_BILLS(id, this.durationHours), ECLog.WARNING);
        await this._sendClose();
      }
    });
    return sent.then(() => (wait ? this._summaryOnce() : null));
  }

  // The close row's send (close): its effect orderCloseRowAt not 0 at the
  // block the send is judged at. A send that ends with SendRefused or
  // SendReverted has the session read again (_ready): at status 2 or 3 its
  // message is told at WARNING, else it is thrown.
  async _sendClose() {
    const id = this.orderId;
    const pox = this.record.poxContract.getContract();
    const reads = this.runner.chainReads();
    try {
      await this.runner.sender().send({
        what: `The close row of session ${id}`,
        build: async () => ({ to: await pox.getAddress(), data: pox.interface.encodeFunctionData('addInput', [id, closeRow(id)]) }),
        effect: async (block) => Number(await reads.call(block, pox, 'orderCloseRowAt', id)) !== 0
      });
    } catch (error) {
      if (!(error instanceof SendRefused || error instanceof SendReverted)) throw error;
      const state = await this._ready();
      if (state.status !== 2 && state.status !== 3) throw error;
      this.runner.dispatchECEvent(error.message, ECLog.WARNING);
      return;
    }
    this.runner.dispatchECEvent(`The close row of session ${id} is on the chain.`);
  }

  /** Terminates the order (runner.terminateOrder, whose answer or refusal
      stands) once this handle's sends before it have ended. Of an order a
      read of the state and the rows alone (_freshRead) finds PROCESSING and
      not terminated at its block (getOrderStatus and the state's
      terminatedAt) it tells first TERMINATE_PAYS and, where the lowest input
      of the session that no output answers (_openInput) is not late at a
      termination (lateAtTermination: late is its seconds above the seconds
      of its limit at a termination and, where the limit's count of blocks
      is not 0, its blocks above that count as well), ON_ITS_WAY with its
      seconds and blocks and the limit's; the seconds count from
      the later of its input row's block time and the run's start
      (sessionOf's startedAt) plus the order's run allowance, the blocks from
      its input row's block to the read's. Of any other
      order it tells neither. With `wait` it then answers the order's
      result as the handle sums it up (_summaryOnce), else null; the summary
      is not awaited behind the handle's sends, so a close() that waits for
      it does not hold the termination back, and both answer the handle's one
      summary: once it is answered, terminate() sends nothing and answers it
      (null without `wait`). */
  terminate(wait = true) {
    const sent = this._queued(async () => {
      if (this.summarized) return;
      await this._freshRead();
      if (await this._runningUnterminated()) {
        this.runner.dispatchECEvent(TERMINATE_PAYS, ECLog.WARNING);
        const open = await this._openInput();
        if (open && !lateAtTermination(open)) {
          this.runner.dispatchECEvent(ON_ITS_WAY(open.position, open.seconds, open.blocks, open.limit), ECLog.WARNING);
        }
      }
      await this.runner.terminateOrder(this.orderId);
    });
    return sent.then(() => (wait ? this._summaryOnce() : null));
  }

  // The state of the handle's last read that stood, where the block the
  // runner's newest send was decided at does not lie past its own
  // (ChainReads.least); null otherwise, and without one.
  _stateHeld() {
    const { state } = this;
    return state && state.block >= (this.runner.chainReads().least() ?? 0) ? state : null;
  }

  // Whether the order is PROCESSING and not terminated at the block of the
  // state held (_stateHeld; getOrderStatus at that block, the state's
  // terminatedAt); without one, both read at the head. A read that fails is
  // made again (runner.polled).
  async _runningUnterminated() {
    const reads = this.runner.chainReads();
    const pox = this.record.poxContract.getContract();
    const state = this._stateHeld();
    const [status, terminatedAt] = await this.runner.polled(async () => {
      const block = state ? state.block : (await reads.head()).number;
      return [
        Number(await reads.call(block, pox, 'getOrderStatus', this.orderId)),
        state ? state.terminatedAt : Number(await reads.call(block, pox, 'orderTerminatedAt', this.orderId))
      ];
    });
    return status === ORDER_PROCESSING && !terminatedAt;
  }

  // The handle's summary of the order's result (_summary), read once: a
  // caller while it is read awaits that read, a caller after it is answered
  // is given it; a read that ends with an error keeps nothing, and the next
  // call reads again.
  _summaryOnce() {
    if (this.summarizing === null) {
      this.summarizing = this._summary().then((summary) => {
        this.summarized = true;
        return summary;
      }, (error) => {
        this.summarizing = null;
        throw error;
      });
    }
    return this.summarizing;
  }

  // The test of a waited close at a read of the wait for the order's end
  // (runner.orderEnd), `head` the read's head ({ number, timestamp }) and
  // `session` sessionOf at its block: of a session at status 2 (its inputs
  // closed by its close row, no result, no termination) with 3,600 s or more
  // of the order left at the head's time, the close row's block time
  // (orderCloseRowAt at that block, read until it answers and then kept; 0
  // is no answer) and the limit of a final result (runner.resultLimit at the
  // block of the first read that holds the close row's time, then kept); at
  // the first such read at or past the close row's time plus the limit,
  // CLOSE_AWAITS once a handle, at WARNING, with the hours the reader's
  // settlementOf answers at that block (CLOSE_SO_FAR) where that read
  // answers hoursBilled above 0 and outcome 0, else without them and the
  // failure told at DEBUG. A read of the close row's time or of the limit
  // that fails is told at DEBUG and made again at the wait's next read: it
  // decides nothing, holds nothing back and is counted nowhere.
  async _closeGuard(head, session) {
    if (this.awaitsTold || Number(session[3]) !== 2 || this.end - head.timestamp < 3600) return;
    const id = this.orderId;
    const reads = this.runner.chainReads();
    try {
      if (this.closeRowAt === null) {
        const at = Number(await reads.call(head.number, this.record.poxContract.getContract(), 'orderCloseRowAt', id));
        if (at === 0) throw new Error(`orderCloseRowAt answers 0 at block ${head.number}`);
        this.closeRowAt = at;
      }
      if (this.resultLimit === null) this.resultLimit = await this.runner.resultLimit(head.number, this.record, this.approvedAt);
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      this.runner.dispatchECEvent(`Session ${id}: a read failed (${error.message}); it is made again`, ECLog.DEBUG);
      return;
    }
    if (head.timestamp < this.closeRowAt + this.resultLimit) return;
    this.awaitsTold = true;
    let soFar = '';
    try {
      const reader = this.runner.pox.at(this.record.contracts.reader, READER_ABI);
      const settled = await reads.call(head.number, reader, 'settlementOf', id);
      const [billed, outcome] = [Number(settled[0]), Number(settled[5])];
      if (billed === 0 || outcome !== 0) throw new Error(`the reader answers hoursBilled ${billed} and outcome ${outcome} at block ${head.number}`);
      soFar = CLOSE_SO_FAR(head.number, billed);
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      this.runner.dispatchECEvent(`The settlement of order ${id} was not read (${providerMessage(error)})`, ECLog.DEBUG);
    }
    this.runner.dispatchECEvent(CLOSE_AWAITS(id, head.timestamp - this.closeRowAt, this.durationHours, soFar), ECLog.WARNING);
  }

  // The figures of an own input's limit at a termination: inputSeconds and
  // inputBlocks of the parameter set in force at the order's approval, else
  // the network's (the entry's inputLimit), read at `block`.
  async _inputLimit(block) {
    const set = await this.runner.setInForce(block, this.record, this.approvedAt);
    if (set === null) return { ...this.runner.entry.inputLimit };
    return { seconds: Number(set[SET_INPUT_SECONDS]), blocks: Number(set[SET_INPUT_BLOCKS]) };
  }

  // The lowest input row of the session read as an input that no output row
  // answers and that landed before the input cutoff, where an output row of
  // the rows bought is left for it, at the block of the state held
  // (_stateHeld; null without one): { position, seconds, blocks, limit },
  // limit its figures at a termination (_inputLimit), seconds the chain time
  // from its reference to the read's head time, 0 where the reference is not
  // past yet, blocks the blocks from its input row's block to the read's.
  // The reference is the later of its row's block time and the run's start
  // (sessionOf's startedAt) plus the seconds of the order's run allowance
  // (runner.runAllowance), which stands for the run's block of the result
  // (result-fields.json v6.limits.input.termination); null for none.
  async _openInput() {
    const state = this._stateHeld();
    if (!state || !this.start || state.outputs >= state.admitted) return null;
    const unanswered = new Set(this._unanswered());
    const reads = this.runner.chainReads();
    for (const row of this.inputRows) {
      if (row.read.kind !== 'input' || !unanswered.has(row.position)) continue;
      const landed = (await this.runner.polled(() => reads.block(row.block))).timestamp;
      if (landed >= this.end - SEND_CUTOFF_SECONDS) return null;
      const [allowance] = await this.runner.runAllowance(reads, state.block, this.record);
      const reference = Math.max(landed, state.startedAt + allowance);
      return {
        position: row.position, seconds: Math.max(0, state.timestamp - reference), blocks: Math.max(0, state.block - row.block), limit: await this._inputLimit(state.block)
      };
    }
    return null;
  }

  // The order's result read with the keys of its request
  // (runner.orderResult, its wait for the order's end running the test of a
  // waited close at each read, _closeGuard) once the order has ended, its
  // session's rows read to the end by a read of the state and the rows
  // (_rowsRead) whose state's block is at or above the head the order's end
  // was read at (orderResult's head), as the handle sums it up:
  // getResultFromOrder's members, its
  // outputsCounted among them (field 10, the output rows the result counts;
  // null where the stored result fails a test or the field is absent or
  // outside its form), and unanswered, the handles of the input rows no
  // output row answers, and foldMatches, whether field 9 is the start head
  // folded over the first outputsCounted rows (null where outputsCounted is
  // null), and sessionStarted true. A field 9 of another fold is told and
  // changes nothing else; after a termination COUNTED is told where
  // outputsCounted is not null. A session that never started: once a read
  // of the handle at a block not below the one the order's end was read at
  // (orderResult's head) holds it at status 0, the summary is the result's
  // members with unanswered [], foldMatches null and sessionStarted false.
  // Null where no keys of the request are held, and for a session whose
  // start fails its test.
  async _summary() {
    const read = await this.runner.orderResult(this.record, (head, session) => this._closeGuard(head, session));
    if (read === null) return null;
    const id = this.orderId;
    for (let reads = 0; ; reads += 1) {
      if (reads > 0) await this._pause();
      await this._rowsRead();
      if (this.startRefusal) break;
      const { state } = this;
      if (state && state.block >= read.head) {
        if (state.status === 0) return { ...read.answer, unanswered: [], foldMatches: null, sessionStarted: false };
        if (this._held()) break;
      }
    }
    if (this.startRefusal) {
      this.runner.dispatchECEvent(`The result of order ${id} is not used: the session's start fails its ${this.startRefusal} test.`, ECLog.WARNING);
      return null;
    }
    const { answer, fields } = read;
    const counted = answer.outputsCounted;
    const summary = {
      ...answer,
      unanswered: this._unanswered().map((position) => ({ orderId: id, position })),
      foldMatches: null,
      sessionStarted: true
    };
    if (counted !== null) {
      let head = this.start.startHead;
      for (const row of this.outputRows.slice(0, counted)) head = foldHead(head, row.row);
      summary.foldMatches = counted <= this.outputRows.length && fields[9] === head.slice(2);
      if (!summary.foldMatches) {
        this.runner.dispatchECEvent(`The result of order ${id} names the output head ${fields[9]} over ${counted} rows, and the session's first ${counted} rows fold to ${head.slice(2)}: the result stands as it is.`, ECLog.WARNING);
      }
    }
    if (this.state.terminatedAt && counted !== null) this.runner.dispatchECEvent(COUNTED(counted), ECLog.WARNING);
    return summary;
  }
}
