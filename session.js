import { ethers } from 'ethers';
import * as ipfsClient from './ipfs.js';
import { delay, queryFilterChunked, waitForReceipt, withGasHeadroom } from './utils.js';
import { KIND } from './suite2Envelope.js';
import { sha256, utf8Bytes } from './suite2Crypto.js';
import { proofKey } from './proofTags.js';
import { openResultKeyStore } from './resultKeyStore.js';
import { OUTPUT_OBJECT_MAX_BYTES, readOutputObject } from './outputSeal.js';
import {
  INPUT_ROW_BYTES, INPUT_ROW_VERSION, closeRow, foldHead, inputRow, readOutputRow, startCheck, startHead
} from './sessionRows.js';
import { CHAIN_POLL_SECONDS, NotHeld } from './chainReads.js';
import { ECError, ECLog, taskStatusName } from './enums.js';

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
 * start's statement, verified against the trustedzone's certificate,
 * followed by the start's tag under the order's proof key. No row and no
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
export const MAX_SESSION_MESSAGES = 256;
// Mirror of the enclave's input-acceptance margin (M3): sending inside this
// window would only earn a signed 'late' notice, so refuse client-side.
export const SEND_CUTOFF_SECONDS = 600;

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

const ZERO_HEAD = ethers.ZeroHash;
const LOW_ACKS = 2n ** 32n;

// The rows of order `orderId` of `event` (OutputRow or InputRow) at the
// positions from `held` to `count` - 1, read by walking the chain back from
// `lastBlock`, the block of the last row the state names: all rows of a block
// in one query of that block alone (ChainReads.logsAt), then the block the
// lowest of them names as its previousBlock, until the row at `held` is read;
// [{ position, row, block, signature }] in position order. NotHeld where the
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

// The session status of a result (field 11), result-v5.json's
// constants.sessionStatusCodes: 0f (15) is an order without a session or a
// status outside this table.
export const SESSION_STATUS_NAMES = {
  0: 'closed',
  1: 'complete-at-timeout',
  2: 'expired-idle',
  3: 'expired-unprocessed',
  4: 'flooded',
  5: 'unsupported-securelock',
  6: 'transferred',
  7: 'transfer-forced',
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
// 78, the SHA-256 of this text (spec/output-seal.json notices.programEnded).
export const PROGRAM_ENDED_TEXT = "SESSION_PROGRAM_ENDED: the program ended before its session opened; its code is this row's.";
const PROGRAM_ENDED_SHA256 = ethers.sha256(ethers.toUtf8Bytes(PROGRAM_ENDED_TEXT));

// Whether the row read `read` (sessionRows.readOutputRow) is the notice of a
// program that ended before its session opened.
export const programEnded = (read) => read.status === 'error' && ethers.hexlify(read.sha256) === PROGRAM_ENDED_SHA256;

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
  // files went to and the PoX it went through. It reads no field of
  // `runner`; it calls the runner's _sealArtefact, getResultFromOrder,
  // chainReads, polled and dispatchECEvent with its record.
  constructor(runner, record) {
    this.runner = runner;
    this.record = { ...record, secureLock: { ...record.secureLock }, trustedZone: { ...record.trustedZone } };
    this.orderId = Number(record.orderId);
    this.closed = false;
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
    // block }, and the head they fold to; of an output row also its reading
    // (sessionRows.readOutputRow).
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
    // The read in flight (read): one at a time.
    this.reading = null;
    // The owner's signature that lodges this session's inputs with the intake
    // before their rows (_lodgeInput): undefined until asked for, null when
    // the wallet refused to sign.
    this.ownerSignature = undefined;
  }

  // The handle of the session of `record`'s order: the order's request, its
  // end (orderPlacedAt and the request's seconds) and its start deadline
  // (orderApprovedAt, its start time-out and a second), read at one block,
  // the head read first, and made again while a read fails (runner.polled);
  // the keys of its request (runner.keysOf).
  static async create(runner, record) {
    const session = new EthernityCloudSession(runner, record);
    const contract = session.record.poxContract.getContract();
    const reads = runner.chainReads();
    const [order, stamp, placedAt, approvedAt, declared] = await runner.polled(async () => {
      const block = (await reads.head()).number;
      const placed = await reads.call(block, contract, '_getOrder', session.orderId);
      return [
        placed,
        await reads.call(block, contract, 'getDORequestStamp', placed[2]),
        Number(await reads.call(block, contract, 'orderPlacedAt', session.orderId)),
        Number(await reads.call(block, contract, 'orderApprovedAt', session.orderId)),
        await reads.call(block, contract, 'orderDeclared', session.orderId)
      ];
    });
    session.doReq = Number(order[2]);
    session.durationHours = Number(stamp[4]) / 3600;
    session.end = placedAt + Number(stamp[4]);
    session.startDeadline = approvedAt + Number(declared[2]) + 1;
    session.deadline = Date.now() + Number(stamp[4]) * 1000;
    session.sessions = contract;
    const secrets = await runner.keysOf(session.record);
    if (!secrets) {
      throw new SessionError(`the challenge of order ${session.orderId}'s request is not in the result key store (${openResultKeyStore().location()})`);
    }
    session.proofKey = await proofKey(secrets.clientChallenge);
    session.resultSeed = secrets.seed;
    session.inputSeq = await session._countMyInputs();
    return session;
  }

  // The order the session's tags name, with the task wallet of its start.
  _order(taskWallet) {
    const { chainId, pox } = this.record;
    return { chainId, pox, orderId: this.orderId, taskWallet };
  }

  _provider() {
    return this.record.poxContract.getProvider();
  }

  /* --------------------------------------------------------------- reading */

  /** Reads the session at one block, one read at a time: a caller while a
      read is in flight is given what that read found. */
  read() {
    if (!this.reading) this.reading = this._read().finally(() => { this.reading = null; });
    return this.reading;
  }

  // The read: the head, then sessionOf and orderTerminatedAt at its block;
  // the start once the state names one (in its startBlock, verified); the
  // rows of each direction the state names past those held (walkRows); then
  // the outputs of the rows held (give). A read that fails, or that a
  // replica answers for a block it does not hold, keeps what is held, and
  // the next read is made again.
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
      return;
    }
    const held = this.state;
    if (held && (state.status < held.status || state.outputs < held.outputs || state.inputs < held.inputs || state.block < held.block)) return;
    this.state = state;
    if (state.status === 0) return;
    try {
      if (!this.start && !this.startRefusal) await this._takeStart(reads, pox, state);
      if (!this.start) return;
      const outputs = await walkRows({
        reads, pox, orderId: this.orderId, event: 'OutputRow', held: this.outputRows.length, head: this.outputHead,
        count: state.outputs, lastBlock: state.lastOutputBlock, stateHead: state.outputHead
      });
      const order = this._order(this.start.taskWallet);
      for (const row of outputs) {
        row.read = await readOutputRow({ row: row.row, position: row.position, key: this.proofKey, order });
        this.outputRows.push(row);
        this.outputHead = foldHead(this.outputHead, row.row);
      }
      const inputs = await walkRows({
        reads, pox, orderId: this.orderId, event: 'InputRow', held: this.inputRows.length, head: this.inputHead,
        count: state.inputs, lastBlock: state.lastInputBlock, stateHead: state.inputHead
      });
      for (const row of inputs) {
        this.inputRows.push(row);
        this.inputHead = foldHead(this.inputHead, row.row);
      }
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      this.runner.dispatchECEvent(`Session ${this.orderId}: its rows were not read at block ${state.block} (${error.message}); they are read again`, ECLog.DEBUG);
    }
    await this._give(state);
  }

  // The start of the session `state` names: its one SessionStarted log in
  // the state's startBlock, of the state's task wallet, verified by its DER
  // signature under the trustedzone's certificate, its length and its tag
  // (sessionRows.startCheck); a start that fails a test is refused, and no
  // row and no result of the session is used. NotHeld where the block holds
  // no such log, or more than one.
  async _takeStart(reads, pox, state) {
    const topics = [pox.interface.getEvent('SessionStarted').topicHash, ethers.toBeHex(this.orderId, 32)];
    const logs = await reads.logsAt(state.startBlock, await pox.getAddress(), topics);
    if (logs.length !== 1) throw new NotHeld(`${logs.length} SessionStarted logs of order ${this.orderId} in block ${state.startBlock}`);
    const { taskWallet, attestation } = pox.interface.parseLog({ topics: logs[0].topics, data: logs[0].data }).args;
    if (taskWallet.toLowerCase() !== String(state.taskWallet).toLowerCase()) throw new NotHeld(`the SessionStarted log of order ${this.orderId} names another task wallet`);
    const bytes = ethers.getBytes(attestation);
    const order = this._order(taskWallet);
    const why = await startCheck({ attestation: bytes, keyPem: this.record.trustedZone.certificate, key: this.proofKey, order });
    if (why) {
      this.startRefusal = why;
      this.runner.dispatchECEvent(`Session ${this.orderId}: the start fails its ${why} test; no row and no result of this session is used`, ECLog.ERROR);
      return;
    }
    this.start = { taskWallet, attestation: bytes, startHead: startHead({ ...order, attestation: bytes }) };
    this.outputHead = this.start.startHead;
    this.runner.dispatchECEvent(`Session: task wallet attested by the trustedzone: ${taskWallet}`);
  }

  // The outputs of the output rows held past those given, in their order,
  // at the chain time of `state`: a row that fails its test is not used and
  // a row of status save gives no output; a used row's stored object is read
  // by spec/output-seal.json's reader (readOutputObject) through the storage
  // of the request (fetchObject). While the bytes served under a row's
  // pointer are not its object, that row and the rows after it wait, until
  // OBJECT_WAIT_SECONDS of chain time after the read that first found it so,
  // after which its output is given as not served (why pointer).
  async _give(state) {
    while (this.given < this.outputRows.length) {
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
      const opened = await readOutputObject({ row: read, object, orderId: this.orderId, position, chainId: this.record.chainId, pox: this.record.pox, seed: this.resultSeed });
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
        data: opened.plaintext ? new TextDecoder().decode(opened.plaintext) : null,
        block: Number(read.block)
      };
      if (opened.why) {
        output.why = opened.why;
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

  /** The session's verified start as sendInput reads it, { taskWallet }, or
      null: not started yet, or a start that failed its test (startRefusal
      names it), of which no row and no result is used. */
  async _readStart() {
    if (this.sendStart || this.startRefusal) return this.sendStart || null;
    const state = await this.sessions.sessionOf(this.orderId);
    if (state.taskWallet === ethers.ZeroAddress) return null;
    this.startBlock = Number(state.startBlock);
    const logs = await queryFilterChunked(this.sessions, this.sessions.filters.SessionStarted(this.orderId), this.startBlock, this.startBlock);
    if (logs.length === 0) return null;
    const { taskWallet, attestation } = logs[0].args;
    const why = await startCheck({
      attestation: ethers.getBytes(attestation),
      keyPem: this.record.trustedZone.certificate,
      key: this.proofKey,
      order: this._order(taskWallet)
    });
    if (why) {
      this.startRefusal = why;
      this.runner.dispatchECEvent(`Session ${this.orderId}: the start fails its ${why} test; no row and no result of this session is used`, 1);
      return null;
    }
    this.sendStart = { taskWallet };
    return this.sendStart;
  }

  /** The seq of the next input: the input rows of version 2 this order's
      requester wrote since its start. */
  async _countMyInputs() {
    if (!await this._readStart()) return 0;
    const head = await this._provider().getBlockNumber();
    const logs = await queryFilterChunked(this.sessions, this.sessions.filters.InputRow(this.orderId), this.startBlock, head);
    return logs.filter((log) => {
      const row = ethers.getBytes(log.args.row);
      return row.length === INPUT_ROW_BYTES && row[0] === INPUT_ROW_VERSION;
    }).length;
  }

  /* ------------------------------------------------------------------ status */

  remainingSeconds() {
    return Math.max(0, Math.floor((this.deadline - Date.now()) / 1000));
  }

  async isRunning() {
    if (this.closed) return false;
    let status;
    try {
      status = Number((await this.record.poxContract.getContract()._getOrder(this.orderId))[4]);
    } catch (e) { return false; }
    return status === 1 && Date.now() < this.deadline;
  }

  async getStatus() {
    let status = -1;
    try {
      status = Number((await this.record.poxContract.getContract()._getOrder(this.orderId))[4]);
    } catch (e) { /* unreadable */ }
    const acked = this.outputs.filter((o) => o.ack >= 0).map((o) => o.ack);
    return {
      orderId: this.orderId,
      running: status === 1 && Date.now() < this.deadline,
      orderStatus: status,
      remainingSeconds: this.remainingSeconds(),
      inputsSent: this.inputSeq,
      lastAckedInput: acked.length ? Math.max(...acked) : -1,
      outputsReceived: this.outputs.length,
    };
  }

  /* ------------------------------------------------------------------- input */

  /** Lodge input `cid`'s queued bytes with the intake before the row that
      names them, under the request owner's signature, asked of the wallet
      once per session (one prompt in a browser wallet). True when the intake
      took them. False when the bytes are to go after the row instead: no
      intake, no wallet, a wallet that did not sign, or an intake without the
      signed path (its 403 INTAKE_UNSIGNED_PATH). Throws when the intake
      refused the lodged bytes otherwise, or could not be reached: the row is
      not committed without its bytes in place, and the input can be sent
      again. */
  async _lodgeInput(cid) {
    const { storage, poxContract } = this.record;
    const network = storage ? storage.intakeNetwork() : null;
    if (network === null || !poxContract.walletContext) return false;
    if (this.ownerSignature === undefined) {
      try {
        this.ownerSignature = await poxContract.walletContext.signMessage(ipfsClient.ownerSignatureMessage(network, this.doReq));
      } catch (e) {
        this.ownerSignature = null;
        this.runner.dispatchECEvent(
          `Session: the wallet did not sign for lodging inputs before their rows (${e.message}); inputs go out after their rows`, 2);
      }
    }
    if (!this.ownerSignature) return false;
    const { delivered, refused } = await storage.deliverSigned(this.doReq, [cid], this.ownerSignature);
    if (delivered.includes(cid)) return true;
    if (String(refused[cid]).includes(ipfsClient.INTAKE_UNSIGNED_PATH)) {
      this.runner.dispatchECEvent(`Session input ${this.inputSeq}: the intake takes no lodged bytes; delivered after its row`, 2);
      return false;
    }
    throw new SessionError(`input ${this.inputSeq} was not lodged with the intake (${refused[cid]}); not committed, send it again`);
  }

  /** Seal the input to the trustedzone's suite-2 key naming this order (kind
      0x04), deliver it through the configured storage (the bootnode's intake
      by default), and write its input row of version 2: the seq, the order,
      the SHA-256 of the input, the pointer of its sealed object (one raw
      block, kind 2, up to 260,432 bytes of input; a UnixFS tree, kind 3,
      above) and the row's tag. Returns the input's seq, the position of its
      row and the ack of the output that answers it. Refuses when the session
      cannot answer any more, or has not started. */
  async sendInput(data) {
    if (this.closed) throw new SessionError('session is closed');
    if (this.inputSeq >= MAX_SESSION_MESSAGES) {
      throw new SessionError(`session input cap reached (${MAX_SESSION_MESSAGES})`);
    }
    if (this.remainingSeconds() <= SEND_CUTOFF_SECONDS) {
      throw new SessionError(
        'session is inside its shutdown window -- the enclave would only ' +
        'answer with a timeout notice; not sending');
    }
    if (!await this.isRunning()) {
      throw new SessionError('session order is no longer processing');
    }
    const start = await this._readStart();
    if (!start) {
      throw new SessionError(this.startRefusal ? `the session's start fails its ${this.startRefusal} test` : 'the session has not started yet');
    }
    // The input sealed for the enclave and its CID through the configured
    // storage; _sealArtefact throws when the storage does not take it, before
    // any transaction.
    const { cid } = await this.runner._sealArtefact(this.record, String(data), KIND.sessionInput, this.orderId);
    const pointer = ipfsClient.cidPointer(cid);
    const row = await inputRow({
      seq: this.inputSeq,
      checksum: await sha256(utf8Bytes(String(data))),
      kind: pointer.kind,
      digest: pointer.digest,
      key: this.proofKey,
      order: this._order(start.taskWallet)
    });
    // The bytes reach the intake before the row that names them, under the
    // owner's signature; an input is complete only once its row is on chain,
    // so a client that stops before that leaves no row without bytes.
    const lodged = await this._lodgeInput(cid);
    const tx = await withGasHeadroom(this.sessions.addInput, [this.orderId, row]);
    await waitForReceipt(this._provider(), tx.hash);
    if (!lodged) await this.record.storage.flushPending(this.doReq, [cid]);
    // An input the held cache carried is referenced on chain now.
    await this.record.storage.releaseHeld([cid]);
    const seq = this.inputSeq;
    this.inputSeq += 1;
    this.runner.dispatchECEvent(`Session input ${seq} committed (${cid})`);
    return seq;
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
      (pointer: not served within OBJECT_WAIT_SECONDS). */
  async pollOutputs() {
    await this.read();
    const fresh = this.outputs.slice(this.polled);
    this.polled = this.outputs.length;
    return fresh;
  }

  /** The output that answers input `handle` ({ orderId, position }, the
      order and the position of its input row: sendInput's): the output whose
      ack is that position, at any position of the session, found among the
      outputs given or by a read made every CHAIN_POLL_SECONDS of the
      runner's clock, for `timeoutSeconds` of chain time from the first read:
      null then. An answer that cannot come ends the wait with a SessionError
      whose reason is rows-used, terminated, closed or program-ended
      (_noAnswer), read at one block. */
  async awaitOutput(handle, timeoutSeconds = 300) {
    if (!handle || typeof handle !== 'object' || Number(handle.orderId) !== this.orderId || !Number.isSafeInteger(handle.position) || handle.position < 0) {
      throw new TypeError(`awaitOutput takes the handle of an input of order ${this.orderId}, { orderId, position }, not ${JSON.stringify(handle)}`);
    }
    let until = null;
    for (let reads = 0; ; reads += 1) {
      const answer = this._answer(handle.position);
      if (answer && answer.name === 'program-ended') {
        throw new SessionError(`The program of order ${this.orderId} ended before its session opened, under ${taskStatusName(answer.code)} (${answer.code}): this input gets no answer.`, 'program-ended', answer.code);
      }
      if (answer) return answer;
      const ended = this._noAnswer(handle.position);
      if (ended) throw ended;
      if (reads > 0 && this.state) {
        if (until === null) until = this.state.timestamp + timeoutSeconds;
        else if (this.state.timestamp >= until) return null;
      }
      if (reads > 0) await this.runner.clock.sleep(CHAIN_POLL_SECONDS);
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
      await this.runner.clock.sleep(CHAIN_POLL_SECONDS);
    }
  }

  /** Gives `callback` each output as pollOutputs gives it, every
      CHAIN_POLL_SECONDS of the runner's clock, until the session is closed
      and every output of its rows is given, or until the stop() it returns
      is called. */
  onOutput(callback) {
    let stopped = false;
    (async () => {
      while (!stopped) {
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

  /* ------------------------------------------------------------------- close */

  /** Write the close row (0x02 and the order); optionally wait for
      settlement and return the final task result (the session summary). */
  async close(wait = true, timeoutMs = 900000) {
    if (!this.closed) {
      const tx = await withGasHeadroom(this.sessions.addInput, [this.orderId, closeRow(this.orderId)]);
      await waitForReceipt(this._provider(), tx.hash);
      this.closed = true;
      this.runner.dispatchECEvent(`Session close requested for order ${this.orderId}`);
    }
    if (!wait) return null;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const status = Number((await this.record.poxContract.getContract()._getOrder(this.orderId))[4]);
        if (status !== 1) break;
      } catch (e) { /* transient read failure */ }
      await this.pollOutputs();
      await delay(5000);
    }
    await this.pollOutputs();
    if (this.startRefusal) {
      this.runner.dispatchECEvent(`Session final result not used: the session's start fails its ${this.startRefusal} test`, 2);
      return null;
    }
    try {
      return await this.runner.getResultFromOrder({ ...this.record, orderId: this.orderId });
    } catch (e) {
      this.runner.dispatchECEvent(`Session final result not readable: ${e.message}`, 2);
      return null;
    }
  }
}
