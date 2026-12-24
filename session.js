import { ethers } from 'ethers';
import * as ipfsClient from './ipfs.js';
import { delay, queryFilterChunked, waitForReceipt, withGasHeadroom } from './utils.js';
import { KIND } from './suite2Envelope.js';
import { sha256, utf8Bytes } from './suite2Crypto.js';
import { proofKey } from './proofTags.js';
import { openResultKeyStore } from './resultKeyStore.js';
import { readOutputObject } from './outputSeal.js';
import {
  INPUT_ROW_BYTES, INPUT_ROW_VERSION, NO_INPUT_ACK, closeRow, inputRow, readOutputRow, startCheck
} from './sessionRows.js';
import { taskStatusName } from './enums.js';

/**
 * Interactive session handle -- created by runner.runSession() /
 * attachSession(). Wraps one running session order of suite 2 on the PoX 2.0
 * (pox-smart-contract-litvm spec/session-rows.json):
 *
 *   const session = await runner.runSession(resources, enclave, code);
 *   const seq = await session.sendInput('hello');   // an input row of version 2
 *   const answer = await session.awaitOutput(seq);  // the output row answering it
 *   const final = await session.close();            // the close row -> summary
 *
 * The session's start (SessionStarted) names the task wallet; its
 * attestation is the trustedzone's DER signature of the start's statement,
 * verified against the trustedzone's certificate, followed by the start's
 * tag under the order's proof key. No row and no result of a session whose
 * start fails is used. Each output row (OutputRow) is used only once it is
 * 119 bytes of version 2 and its tag verifies at its position; no reader
 * tests its signature. Each input the runner writes is a row of version 2
 * (addInput) that names the sealed input's pointer and carries its tag.
 */

// How long the object of a verified output row is read again while the bytes
// served under its pointer are not the object the row names, before the
// output is given as not served: the node pins the object in the background
// and the gateway may lag the row.
export const PAYLOAD_RETRY_MS = 600000;
export const MAX_SESSION_MESSAGES = 256;
// Mirror of the enclave's input-acceptance margin (M3): sending inside this
// window would only earn a signed 'late' notice, so refuse client-side.
export const SEND_CUTOFF_SECONDS = 600;

export class SessionError extends Error {}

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
    this.outputs = [];
    this.closed = false;
    // The verified start: { taskWallet }, null until SessionStarted has been
    // read and verified; startRefusal names the test a start failed.
    this.start = null;
    this.startRefusal = null;
    this.startBlock = null;
    // The position of the next output row to read, and the block to read
    // OutputRow logs from.
    this.nextPosition = 0;
    this.outputFrom = null;
    // Position -> when its object was first found not served; the row is
    // read again until PAYLOAD_RETRY_MS after that.
    this.objectWaits = {};
    // The owner's signature that lodges this session's inputs with the intake
    // before their rows (_lodgeInput): undefined until asked for, null when
    // the wallet refused to sign.
    this.ownerSignature = undefined;
  }

  static async create(runner, record) {
    const session = new EthernityCloudSession(runner, record);
    const contract = session.record.poxContract.getContract();
    // The order and its request's hours, read at one block, the head read
    // first, and made again while a read fails (runner.polled).
    const reads = runner.chainReads();
    const [order, doreq] = await runner.polled(async () => {
      const block = (await reads.head()).number;
      const placed = await reads.call(block, contract, '_getOrder', session.orderId);
      return [placed, await reads.call(block, contract, '_getDORequest', placed[2])];
    });
    session.doReq = Number(order[2]);
    session.durationHours = Number(doreq[5]);
    session.startedAt = Date.now();
    session.deadline = session.startedAt + session.durationHours * 3600 * 1000;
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

  /** The session's verified start, { taskWallet }, or null: not started yet,
      or a start that failed its test (startRefusal names it), of which no row
      and no result is used. */
  async _readStart() {
    if (this.start || this.startRefusal) return this.start;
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
    this.start = { taskWallet };
    this.outputFrom = this.startBlock;
    this.runner.dispatchECEvent(`Session: task wallet attested by the trustedzone: ${taskWallet}`);
    return this.start;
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
      gateway, the public one), held to the CID, or null when none served
      them. */
  async _fetchObject(cid) {
    const storage = this.record.storage || new ipfsClient.Storage();
    return storage.getFileContent(cid, ipfsClient.ETHERNITY_GATEWAY);
  }

  /** Read new output rows: once the start is verified, each OutputRow from
      the next position on is read by its length, its version and its tag at
      its position; a row that fails is not used. A used row's stored object is
      read by spec/output-seal.json's reader and opened with the request's
      result key: the row is delivered as { seq, ack, status, code, name, cid,
      data }, ack -1 for a row that answers no input, name the name of an
      error row's code (sessionCodeName), cid its object's CID (null for
      none), data the object's UTF-8 text (null for a row with no object); an
      object that does not open gives data null and why, the test it failed. While
      the bytes served under a row's pointer are not its object, that row and
      the rows after it wait for the next poll, up to PAYLOAD_RETRY_MS, after
      which the row is delivered with why 'pointer' (not served). Returns only
      the NEW messages (also appended to this.outputs). */
  async pollOutputs() {
    let start;
    let logs;
    let head;
    try {
      start = await this._readStart();
      if (!start) return [];
      head = await this._provider().getBlockNumber();
      logs = await queryFilterChunked(this.sessions, this.sessions.filters.OutputRow(this.orderId), this.outputFrom, head);
    } catch (e) { return []; }
    const order = this._order(start.taskWallet);
    const fresh = [];
    for (const log of logs) {
      const position = Number(log.args.position);
      if (position < this.nextPosition) continue;
      this.nextPosition = position + 1;
      const row = ethers.getBytes(log.args.row);
      const read = await readOutputRow({ row, position, key: this.proofKey, order });
      if (read.why) {
        this.runner.dispatchECEvent(`Session output ${position}: the row fails its ${read.why} test -- not used`, 2);
        continue;
      }
      const cid = read.digest.some((b) => b !== 0) ? ipfsClient.pointerCid(read.kind, read.digest) : null;
      const object = cid === null ? null : await this._fetchObject(cid);
      const opened = await readOutputObject({ row: read, object, orderId: this.orderId, position, chainId: order.chainId, pox: order.pox, seed: this.resultSeed });
      if (opened.why === 'pointer') {
        if (!(position in this.objectWaits)) this.objectWaits[position] = Date.now();
        if (Date.now() - this.objectWaits[position] < PAYLOAD_RETRY_MS) {
          this.nextPosition = position;
          this.outputFrom = log.blockNumber;
          return fresh;
        }
      }
      delete this.objectWaits[position];
      const msg = {
        seq: position,
        ack: read.ack === NO_INPUT_ACK ? -1 : Number(read.ack),
        status: read.status,
        code: read.code,
        name: sessionCodeName(read),
        cid,
        data: opened.plaintext ? new TextDecoder().decode(opened.plaintext) : null
      };
      if (opened.why) {
        msg.why = opened.why;
        this.runner.dispatchECEvent(`Session output ${position}: its object ${opened.why === 'pointer' ? 'was not served' : `does not open (${opened.why})`}`, 2);
      }
      this.outputs.push(msg);
      fresh.push(msg);
    }
    this.outputFrom = head + 1;
    return fresh;
  }

  /** The verified output answering input `seq` (the row whose ack is `seq`;
      an 'ok' reply, or an 'error' or 'late' notice), polled for until it
      arrives or `timeoutMs` passes: null then. Outputs answering other
      inputs that arrive meanwhile stay in this.outputs. This is the wait for
      a request-reply exchange; waitOutputs returns any new output, so there
      a late answer to an earlier input would be taken for the current one's. */
  async awaitOutput(seq, timeoutMs = 300000, pollMs = 5000) {
    const answer = () => this.outputs.find((m) => m.ack === seq) || null;
    const deadline = Date.now() + timeoutMs;
    while (answer() === null && Date.now() < deadline) {
      await this.pollOutputs();
      if (answer() === null) await delay(pollMs);
    }
    return answer();
  }

  /** Block until `count` new verified outputs arrive (or timeout). */
  async waitOutputs(count = 1, timeoutMs = 300000, pollMs = 5000) {
    const collected = [];
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && collected.length < count) {
      collected.push(...await this.pollOutputs());
      if (collected.length >= count) break;
      await delay(pollMs);
    }
    return collected;
  }

  /** Poll in the background, invoking callback per verified message, until
      the session leaves PROCESSING. Returns a stop() function. */
  onOutput(callback, pollMs = 5000) {
    let stopped = false;
    (async () => {
      while (!stopped && await this.isRunning()) {
        for (const msg of await this.pollOutputs()) {
          try { callback(msg); } catch (e) {
            this.runner.dispatchECEvent(`Session output callback failed: ${e.message}`, 2);
          }
        }
        await delay(pollMs);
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
