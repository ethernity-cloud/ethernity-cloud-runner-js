import { ethers } from 'ethers';
import * as ipfsClient from './ipfs.js';
import {
  formatDate,
  generateClientChallenge,
  LOG_RANGE_BLOCKS,
  normalizeNodeAddress,
  providerMessage,
  READ_ATTEMPTS,
  READ_RETRY_MS
} from './utils.js';
import { sha256 } from './crypto.js';
import { bytesToHex, utf8Bytes } from './suite2Crypto.js';
import { requestDigest, requestDigestKey, resultDigestKey } from './taskDigest.js';
import { KIND, challengeLine, challengeLineRefs, sealEnvelope } from './suite2Envelope.js';
import { challengeBlob } from './challengeBlob.js';
import { RESULT_TXT_MAX_BYTES, newResultKey, openResult } from './resultSeal.js';
import { KeyRing, ResultKeyStoreError, mayLose, openResultKeyStore, resultKeySeal } from './resultKeyStore.js';

export { configureResultKeyStore, openResultKeyStore } from './resultKeyStore.js';
export { KeySetRefusedError } from './keySet.js';
import { imageString, inputString, payloadString, readSuitePrefix, reservedPrefix } from './suitePrefix.js';
import {
  OUTPUTS_FIELD, OUTPUT_HEAD_FIELD, classFields, fieldRefusal, readResult, runBlock, statedRows
} from './storedResult.js';
import { NO_RESULT_KEY_TEXT, ROWS_BY_NAME, rowOf, told } from './resultReport.js';
import { resolveWalletContext } from './walletContext.js';
import { NoStateRegistry, StateRegistry, keyHash, registryAddress } from './stateRegistry.js';
import { MAX_ENTRIES, REFUSED, REPLACED, SAVED, entryRefusal, standingOf, versionOf, walletRefusal } from './resultStates.js';
import { numberOf } from './jsonText.js';
import { StateCache, parseResultEnvelope, textResult } from './stateCache.js';
import { CLOSE_BILLS, EthernityCloudSession } from './session.js';
import {
  ECEvent,
  ECStatus,
  ECLog,
  ECAddress,
  ECError,
  ECNetworkTable,
  UNSAFE_NETWORK_SUFFIX,
  UNSAFE_TRUSTEDZONE_SUFFIX,
  networkEntry,
  resolveNetworkWord,
  taskStatusName
} from './enums.js';
import PoxContract, { deploymentOf } from './contract/operation/poxContract.js';
import {
  APPROVALS_ABI, PARAM_EPOCH_SECONDS, PARAM_GFLOPS_MAX, PARAM_GFLOPS_MAX_DEFAULT, PARAM_MAX_ORDER_HOURS, PRICING_ABI, READER_ABI, REGISTRY_ABI,
  SET_ALLOWANCE_BLOCKS, SET_ALLOWANCE_SECONDS, SET_EFFECT_AT, SET_LIMIT_SECONDS
} from './contract/abi/poxAbi.js';
import {
  CHAIN_POLL_SECONDS, ChainReads, Clock, Highest, NodeError, NotHeld, challengeOf, nodeErrorMessage, requestOf, requestStrings
} from './chainReads.js';
import { FeeCeilingError, SendRefused, SendReverted, Sender, notSent, runEnded } from './sends.js';
import {
  CLAIMS_ON, LARGE_FILE, NO_COMMITS, ORDER_CANCELED, ORDER_CLOSED, ORDER_OPEN, ORDER_PROCESSING, QUOTE_PAGE, QUOTE_PAGE_DEFAULT, REQUEST_AVAILABLE,
  REQUEST_BOOKED, REQUEST_CANCELED, STILL_OPEN, TermsReads, TermsRefused, addArguments, addTerms, addedBy, bidOfQuote, blockAtTime, epcUnits, escrowOf,
  fileMaxBytes, ledgerCharge, offerAsk, recordsText, settingsOf
} from './requestTerms.js';
import { readKeySets, resolveKeyStore } from './keySet.js';

const VERSION = 'v3';
// How long, in chain time from the request's createdAt or from a rejection,
// a run waits for a node to place an order on its DO request before it
// cancels it; run() and runSession() take options.orderWaitSeconds.
export const DEFAULT_ORDER_WAIT_SECONDS = 1800;
// The chain time past the first block read past a deadline at which the
// runner sends what it ends by time: the first block after a standstill
// carries the whole gap, and a node's send held in the pool meanwhile is
// mined first.
export const CANCEL_AFTER_SECONDS = 60;
// How often the wait for a node is told.
export const ORDER_WAIT_TOLD_SECONDS = 60;
// The runner's seconds from the first failed read of a wait with none
// answering since, at or past which a failed read is told at WARNING
// (WAIT_FAILING); and the first read that answers after that line
// (WAIT_ANSWERS). `wait` names the wait: 'the wait' of one call of polled,
// `session <order>` of a handle's reads.
export const READS_FAILING_SECONDS = ORDER_WAIT_TOLD_SECONDS;
export const WAIT_FAILING = (wait, seconds, message) => `The reads of ${wait} have failed for ${seconds} s with none answering (${message}); they are made again.`;
export const WAIT_ANSWERS = (wait, seconds) => `The reads of ${wait} answer again after ${seconds} s of failed reads.`;

// The failed reads of the wait `wait` of `runner`, on its clock: the first
// failed read with none answering since starts the count, and the first
// failed read READS_FAILING_SECONDS or more after it is told once at
// WARNING (WAIT_FAILING, the whole seconds since that read and the failure's
// message); a read that answers ends the count, and after that line is told
// at WARNING (WAIT_ANSWERS).
class FailedReads {
  constructor(runner, wait) {
    this.runner = runner;
    this.wait = wait;
    this.since = null;
    this.told = false;
  }

  failed(error) {
    const now = this.runner.clock.now();
    if (this.since === null) this.since = now;
    if (!this.told && now - this.since >= READS_FAILING_SECONDS) {
      this.told = true;
      this.runner.dispatchECEvent(WAIT_FAILING(this.wait, Math.floor(now - this.since), providerMessage(error)), ECLog.WARNING);
    }
  }

  answered() {
    if (this.told) this.runner.dispatchECEvent(WAIT_ANSWERS(this.wait, Math.floor(this.runner.clock.now() - this.since)), ECLog.WARNING);
    this.since = null;
    this.told = false;
  }
}
// The AVAILABLE offers the wait for a node reads with the PoX's reader
// (cheapestOffer), at one block: the newest OFFERS_READ DP requests at the
// most, OFFER_WINDOW a call, when the wait begins and at every
// OFFERS_EVERY-th line of it after.
export const OFFERS_READ = 1024;
export const OFFER_WINDOW = 256;
export const OFFERS_EVERY = 10;
// What a line of the wait adds where no AVAILABLE offer covers the request,
// `scope` the offers read (OFFERS_AT, OFFERS_NEWEST).
export const NO_OFFER_WITHIN = (scope, ceiling, gflops) => ` No AVAILABLE offer ${scope} covers it within its ceiling of ${ceiling} GFLOPS; the cheapest AVAILABLE offer that covers its resources holds ${gflops} GFLOPS.`;
export const NO_OFFER = (scope) => ` No AVAILABLE offer ${scope} covers its resources.`;
export const OFFERS_AT = (block) => `at block ${block}`;
export const OFFERS_NEWEST = (block) => `among the newest ${OFFERS_READ.toLocaleString('en-US')} offers at block ${block}`;
// The time past the order's start time-out its end must lie ahead of the
// block for the order to be approved: the trustedzones' stop margin and
// start allowance (result-fields.json v6.run.networks startAllowanceSeconds).
export const APPROVAL_MARGIN_SECONDS = 600;
// settlementOutcome of a rejected order.
export const OUTCOME_REJECTED = 4;
// How many times an add refused or reverted is tried again once the escrow
// or the funds moved, and a cancelRequest whose request a node booked; how
// many times a cancel of a request that reads AVAILABLE is sent where the
// PoX refuses it over the request's status (STATUS_REFUSED, _cancelDORequest's
// reason).
export const ADD_ATTEMPTS = 3;
export const CANCEL_ATTEMPTS = 3;
export const STATUS_REFUSED = 'status must be available';
// The hours listRequests looks back past the longest order where it is
// given none: a day.
export const LIST_REQUESTS_EXTRA_HOURS = 24;
export { CHAIN_POLL_SECONDS };
// What a run is refused with that names no IPFS API of the caller's own.
export const NO_STORAGE = "No IPFS API of the caller's own is set: a run's files are added to a Kubo RPC API the caller names " +
  'with initializeStorage(url, undefined, undefined, token) before the run, and no payload intake serves a network of this ' +
  'release. Nothing was sent.';
// How the escrow of a session's request comes back (RECOVER), and of a
// task's (RECOVER_TASK).
export const RECOVER = 'on a connected runner of the same network and wallet, runner.cancelRequest(id) returns ' +
  'the escrow while no order of the request runs; once a node has placed an order on it, ' +
  'listRequests() names the request with its order and the order\'s status, attachSession(orderId) approves the ' +
  'order and gives a handle that closes it, and listSessions() names the order once it is approved and runs.';
export const RECOVER_TASK = 'on a connected runner of the same network and wallet, runner.cancelRequest(id) returns ' +
  'the escrow while no order of the request runs; once a node has placed an order on it, ' +
  'listRequests() names the request with its order and the order\'s status, and attachTask(orderId) goes on with ' +
  'the task and answers its result.';
// What setNetwork() is refused with while a run of the runner (run(),
// runSession(), attachTask()) is in flight.
export const SET_NETWORK_IN_FLIGHT = 'setNetwork: a run of this runner is in flight; the network is set once it has ended.';
// What attachSession(orderId, { approve: false }) tells of an OPEN order.
export const NOT_APPROVED = (order) => `Order ${order} waits for its approval and was not approved: its handle sends nothing until the order is approved, which attachSession(${order}) does.`;
// The text of the RequestError a call ends with where the wallet's user
// refuses the approval of order `order` of request `id`, which reads OPEN
// after it: `message` the refusal's own sentence, `call` the call that
// approves the order.
export const APPROVAL_REFUSED = (message, order, id, call) => `${message} Order ${order} of request ${id} stands OPEN until it is approved or its start time-out passes, after which its node may reject it: ${call}(${order}) approves it, and cancelRequest(${id}) rejects it and cancels the request.`;
// The kind of the LedgerCredited that credits an order's node the gas of its
// placement and of its rejection of the order (ledger.json payments,
// rejectOrder).
export const CREDIT_REJECTION = 12;
// What came back of the escrow of a request that is CANCELED, a clause of
// what is told of it (runner.canceled). CAME_BACK: its data owner cancelled
// it, and the whole escrow came back. CAME_BACK_LESS: the node of its order
// `order` rejected that order, from its placement plus the start time-out
// frozen on it, which credits the node `credit` wei out of the escrow,
// cancels the request and refunds the rest, `refund` wei (runner-terms.json
// rules.approval). CAME_BACK_UNREAD: its last order was rejected, and the
// logs that tell the one from the other were not read.
export const CAME_BACK = 'its escrow is in your balance inside the PoX';
export const CAME_BACK_LESS = (order, refund, credit) => `the node of order ${order} rejected that order, which was not approved, and so ended the request: ${credit} wei of the request's escrow went to the node, for the gas of its placement and its rejection, and the rest, ${refund} wei, is in your balance inside the PoX`;
export const CAME_BACK_UNREAD = 'what came back of its escrow is in your balance inside the PoX (the logs that state the figures were not read)';
// How many times the logs of the end of a request that is CANCELED are
// read, CHAIN_POLL_SECONDS apart, before CAME_BACK_UNREAD is told.
export const CANCEL_LOG_READS = 5;
// What is told of request `id`, `came` what came back of its escrow: a
// request the runner cancelled; one that is CANCELED as it is read; and one
// that is CANCELED where a run's order ended unapproved.
export const WAS_CANCELLED = (id, came) => `Request ${id} was cancelled; ${came}.`;
export const IS_CANCELED = (id, came) => `Request ${id} is canceled; ${came}.`;
export const UNAPPROVED_CANCELED = (order, id, came) => `Order ${order} ended unapproved. ${IS_CANCELED(id, came)}`;
// The text of the error a call ends with (unsentError) where the cancel of
// request `id`, which reads AVAILABLE after it, is not sent, and where the
// rejection of order `order`, which reads OPEN after it and books request
// `id`, is not: `message` the sentence that says why, the fee ceiling's own
// or what is told of the node's error answer to the send's gas estimate
// (sends.ESTIMATE_ANSWERED); `once`, when the call named gets it sent, by
// that reason (ONCE_ADMITTED, ONCE_ANSWERED). CANCEL_UNSENT names no call
// where `once` is null, in cancelRequest() itself.
export const ONCE_ADMITTED = 'once the ceiling admits the send';
export const ONCE_ANSWERED = 'once the node answers the estimate';
export const CANCEL_UNSENT = (message, id, once) => `${message} Request ${id} stands AVAILABLE with its escrow${once === null ? '' : `: cancelRequest(${id}) cancels it ${once}`}.`;
export const REJECTION_UNSENT = (message, order, id, once) => `${message} Order ${order} stands OPEN and books request ${id} with its escrow: cancelRequest(${id}) rejects it and cancels the request ${once}.`;
// What attachSession() and attachTask() end with of an OPEN order whose end
// lies too near to run (tooLate) and whose rejection stands: its request
// cancelled, NoNodeError (TOO_NEAR_CANCELLED, `came` what came back of its
// escrow); a node's order placed on the request before its cancel,
// RequestError (TOO_NEAR_BOOKED), `call` the call that serves the order
// placed.
export const TOO_NEAR_CANCELLED = (order, id, came = CAME_BACK) => `Order ${order} ends too near to run: it is rejected, and request ${id} was cancelled; ${came}.`;
export const TOO_NEAR_BOOKED = (order, id, placed, call) => `Order ${order} ends too near to run: it is rejected, and a node placed order ${placed} on request ${id} before its cancel: ${call}(${placed}) serves that order.`;
// What attachSession() ends with (RequestError) where the OPEN order it was
// given ended unapproved: ENDED_UNAPPROVED, then what stands of its request
// at the block read (runner.requestStands), by the request's status
// (ENDED_STANDS, `placed` the order that books it, `came` what came back of
// its escrow, `session` whether the request is a session's). `ends`: what
// the call did not do, attachSession()'s by default; sendInput() and close()
// of a handle whose order ended so say 'nothing was sent'.
export const ENDED_UNAPPROVED = (order, block, id, ends = 'attachSession() approves no other order and makes no handle') => `Order ${order} ended unapproved: ${ends}. At block ${block} request ${id} `;
// What is told of the result of an order that was rejected (settlementOutcome
// OUTCOME_REJECTED), then what stands of its request, as above.
export const REJECTED_UNRUN = (order, block, id) => `Order ${order} was rejected before it ran: it has no result and gets no verdict. At block ${block} request ${id} `;
// What the approval of a run's order (approveTask) ends with, a
// RequestError, where the order ended with no approval time and a
// settlementOutcome other than OUTCOME_REJECTED: its request stays booked
// by it.
export const ENDED_BEFORE_APPROVAL = (order, outcome) => `Order ${order} ended before its approval, with the settlement outcome ${outcome} (${OUTCOMES[outcome] || 'unknown'}), and its request stays booked by it.`;
export const ENDED_STANDS = {
  [REQUEST_AVAILABLE]: (id) => `is AVAILABLE with its escrow: listRequests() names the order a node places on it, and cancelRequest(${id}) returns the escrow.`,
  [REQUEST_BOOKED]: (id, placed, came, session = true) => `is booked by order ${placed}: ${session ? `attachSession(${placed}) approves it and gives its handle` : `attachTask(${placed}) goes on with the task and answers its result`}.`,
  [REQUEST_CANCELED]: (id, placed, came) => `is canceled: ${came}.`
};
// What stands of the request of an order that ended unapproved and was not
// rejected (an OPEN order that expired): it stays BOOKED by that order.
export const STAYS_BOOKED = (order) => `stays booked by that order: settlement(${order}) reads what was decided of it.`;

// A run's failure after its request was added: `doRequestId` and, once
// known, `orderId` name them.
export class RequestError extends Error {
  constructor(message, doRequestId, orderId, options = undefined) {
    super(message, options);
    this.name = 'RequestError';
    this.doRequestId = doRequestId;
    this.orderId = orderId;
  }
}

// The request is cancelled and no order of it runs: no node placed an order
// on it in its wait, its order ended too near to run, or it was CANCELED
// while the run waited for a node or for its order's approval. The message
// says what came back of its escrow. Its code is ECError.NO_NODE.
export class NoNodeError extends RequestError {
  constructor(message, doRequestId, orderId) {
    super(message, doRequestId, orderId);
    this.name = 'NoNodeError';
    this.code = ECError.NO_NODE;
  }
}

// The error a call ends with over a send of its request `id` that was not
// sent (sends.notSent, `refused`): a FeeCeilingError over the fee ceiling, a
// RequestError over the node's error answer to the gas estimate, that error
// its cause; each naming the request and `orderId`, its text `text(message,
// once)` of the sentence that says why and of ONCE_ADMITTED or ONCE_ANSWERED.
const unsentError = (refused, text, id, orderId) => (refused instanceof FeeCeilingError
  ? new FeeCeilingError(text(refused.message, ONCE_ADMITTED), Number(id), orderId)
  : new RequestError(text(refused.estimateAnswered, ONCE_ANSWERED), Number(id), orderId, { cause: refused }));

// The name of the type of `value`, for a refusal's text.
const typeName = (value) => {
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'object') return value.constructor ? value.constructor.name : 'object';
  return typeof value;
};

// The { to, data } of the call of `contract`'s function `name` with `args`.
const callOf = async (contract, name, ...args) => ({ to: await contract.getAddress(), data: contract.interface.encodeFunctionData(name, args) });

// The logs of `contract` in the receipt `receipt` that its fragments name,
// parsed, in their order.
const receiptLogs = (contract, receipt) => {
  const address = String(contract.target).toLowerCase();
  const parsed = [];
  for (const log of receipt.logs || []) {
    if (String(log.address).toLowerCase() !== address) continue;
    try {
      parsed.push(contract.interface.parseLog(log));
    } catch (error) {
      parsed.push(null);
    }
  }
  return parsed.filter((log) => log !== null);
};

// Refuses a key of the esr call `call` that is no string, or the empty
// string, before anything is read.
const refuseKey = (call, key) => {
  if (typeof key !== 'string' || key === '') {
    throw new TypeError(`${call} takes a key, a string of one character or more, not ${typeof key === 'string' ? 'the empty string' : typeName(key)}`);
  }
};

// [the head's number, the PoX's stateRegistryAddress() at that block] of the
// PoX `pox`, read through `reads` (a ChainReads), the head first.
const headRegistry = async (reads, pox) => {
  const head = (await reads.head()).number;
  return [head, await reads.call(head, pox, 'stateRegistryAddress')];
};

// The answer of an esr call of the state `state` of `wallet` (a
// stateRegistry.StateRegistry read): { wallet, version, cid, committedBlock },
// each number by jsonText.numberOf's rule.
const stateAnswer = (wallet, state) => ({
  wallet, version: numberOf(String(state.version)), cid: state.cid, committedBlock: numberOf(String(state.committedBlock))
});

// The nodes of the entries of the esr of the typed view `view`
// (stateCache.parseResultEnvelope), null where its esr is no object or its
// entries no array.
const esrEntries = (view) => {
  const esr = view.esrNode;
  const entries = esr && esr.kind === 'object' ? esr.members.get('entries') : null;
  return entries && entries.kind === 'array' ? entries.items : null;
};

// The item of resultStates of the esr entry whose node is `node`, with no
// standing: its key, version and cid as the result holds them (null where
// the entry is no object or holds none).
const stateItem = (node) => {
  const held = (name) => (node.kind === 'object' && node.members.has(name) ? node.members.get(name).value : null);
  return { key: held('key'), version: held('version'), cid: held('cid'), standing: null, registryVersion: null, registryCid: null, refusedRows: [], why: null };
};

// Whether the cached `entry` is the registry's `state` of its key: its CID
// and the registry's where both are known, else its version and the
// registry's.
const cachedStands = (entry, state) => (entry.cid && state.cid ? entry.cid === state.cid : BigInt(entry.version) === state.version);

// How long, in chain time from the result's time (orderResultAt), its
// result.txt is asked for; after it the result is given with its code alone.
export const RESULT_READ_SECONDS = 7200;
// What the runner tells of a result under code 32 over
// resultReport.NO_RESULT_KEY_TEXT, the text the trustedzone signs where the
// challenge holds no result key of the form (spec challenge-blob.json
// trustedzone.texts noResultKey); what it tells of another result that names
// no object.
export const NO_RESULT_KEY ='The challenge of this request holds no result key: a defect of the request.';
export const NO_RESULT_TEXT = 'the result names no stored object';
export const NOT_SERVED = (order) => `its result.txt was not served within ${RESULT_READ_SECONDS} s of chain time after the result: the result is given with its code, and attachTask(${order}) reads it later`;
export const STARTED = "The node's enclave has started.";
// What ended an order CANCELED with no result, by its settlementOutcome.
export const ENDED_UNRESULTED = { 2: 'the validators refunded the order while it ran', 3: 'it expired', 4: 'it was rejected' };
export const STARTED_NO_PROGRAM = 'No program was started.';
export const STARTED_LATE = (seconds) => `The program started ${seconds} s after the order's start was recorded.`;
// What is told where a result counts output rows, or names their head,
// otherwise than its order's session holds them: the two fields as the
// result holds them, the session's count and head.
export const OUTPUT_COVER = (order, counted, head, outputs, sessionHead) => `Order ${order}: the result counts ${counted} output rows with the head ${head}, and the order's session holds ${outputs} with the head ${sessionHead}: its node posted a cover other than the result's. Nothing else of the result changes.`;
// The readings of a stored result under which its signer and its tag stand,
// and its result.txt is read.
const TEXT_READ = [null, 'fields', 'noCode'];
// What a stored result that fails its test `why` is, as told of it: under a
// reading of TEXT_READ the enclave's result in no form the validators pay,
// under any other none of the enclave's.
const readingClause = (why) => (TEXT_READ.includes(why) ? "it is the enclave's result of this order, in no form the validators pay" : "it is not the enclave's result of this order");
// What is told where an end's row sends the task again and it is not: the
// order's data owner terminated it; the order's session holds rows, whose
// saves stand; the files of a 45 or a 46, or of an order that never started,
// are above the bound the validators check (options.allowLargeFiles).
export const TERMINATED_KEPT = (order) => `Order ${order} was terminated by its data owner: the task is not sent again.`;
export const SAVES_STAND = "The order's session holds rows on the chain: its saves stand, and the task is not sent again.";
export const LARGE_FILES_KEPT = "The order's files are above the bound the validators check, so a fault of their delivery and an order that never started are the requester's: the task is not sent again.";
// The codes of a fault of the delivery of an order's files (45, 46).
const DELIVERY_CODES = [45, 46];
// Whether the end `answer` (orderResult's) of an order whose end is `end`
// (orderEnd's) is one verdict-word.json memberRecords.sizeLimit lays on the
// requester of files above the validators' bound: a 45 or a 46, whatever
// row field 20 gives, or an expiry (settlementOutcome 3) of an order with no
// start.
const largeFilesFault = (answer, end) => DELIVERY_CODES.includes(answer.resultTaskCodeInt) ||
  (answer.ended !== undefined && answer.outcome === 3 && end.startedAt === 0);
// What a run tells after the first attempt's sentence where the request
// that sends the task again is refused its terms.
export const RESENT_UNCOVERED = "The task is sent again as a new request with an escrow of its own before the first order's comes back with the validators' verdict, and the wallet does not cover it";
// What attachTask and attachSession tell of a request whose keys the key
// store does not give, `instead` naming the call that serves its order by
// the status read at the call's block (keysNotHeld): KEYS_CANCEL for a
// request AVAILABLE or whose order is OPEN, KEYS_TERMINATE for an order
// PROCESSING, '' for an order that has ended and a request canceled; and of
// a file of it no endpoint serves.
export const KEYS_NOT_HELD = (id, location, instead) => `The keys of request ${id} are not in ${location}: its result could not be opened. Attach where they are${instead}.`;
export const KEYS_CANCEL = (id) => `, or cancelRequest(${id})`;
export const KEYS_TERMINATE = (order) => `, or terminateOrder(${order})`;
export const FILE_NOT_SERVED = (cid, id) => `The file ${cid} of request ${id} is served by no endpoint (the caller's IPFS API, the network's gateway, the public one): nothing is approved. cancelRequest(${id}) returns its escrow.`;
export const TERMINATED = (order) => `Order ${order} is terminated: its result counts the hours served, at least one once it started, and the rest of its escrow returns to your balance inside the PoX with the validators' verdict.`;
// The end of a run whose result's row is terminated (task code 43), and the
// hours the reader's settlementOf answers where that read answers.
export const TERMINATED_END = (order, hours) => `Order ${order} was terminated by its data owner: the hours it served are billed, at least one once it started${hours}. settlement(${order}) reads what the validators' verdict decides.`;
export const TERMINATED_HOURS = (block, hours) => `; at block ${block} the reader's settlementOf answers hoursBilled ${hours}`;
export const MONEY_BACK = 'The unused escrow returns to your balance inside the PoX when the validators judged the order; the next request draws on it, withdraw() takes it out.';
// The settlement outcomes of an order (settlementOutcome, settlementOf).
export const OUTCOMES = { 0: 'not judged yet', 1: 'validated', 2: 'invalidated', 3: 'expired', 4: 'rejected', 5: 'reclaimed' };
export const OUTCOME_RECLAIMED = 5;
export const VALIDATORS_JUDGE = 'The validators judge this order: it ended without a result.';
export const VERDICT_HELD = 'the approvals contract holds a sealed verdict of the order: it is waited for.';
// The PoX's reason of a notice refused because one stands at or after the
// order's deadline.
export const NOTICE_STANDS = 'order noticed';
export const EXPIRY_OFF = (order) => `Order ${order} has no result at its deadline, and the setting expireOrders is off: the order stays live, and nothing was sent for it.`;
export const EXPIRED = (order, refund) => `Order ${order} has expired: it ended without a result, and its escrow, less the fixed pay of the notice and the expiry, is in the balance inside the PoX${refund === null ? '' : ` of ${refund} wei`}.`;
// What the wait for an order's end tells where its notice or its expiry
// (`what`) is not sent for a fee above the ceiling, `message` the
// FeeCeilingError's; and the text of the RequestError it ends with where
// the node answers that send with an error, `message` the node's.
export const END_FEE_CEILING = (what, order, message) => `${what} was not sent: ${message} The wait for the order's end goes on and reads it again; attachTask(${order}) reads order ${order} in a later run.`;
export const END_NODE_ANSWER = (what, message) => `${what} ended on the node's error answer (${message}).`;
// What is told of the states a result carries (holdStates), each once: an
// entry that does not stand as the result gives it, an entry that is no
// state, an esr whose wallet keys no state, the entries past those held to
// the chain and a PoX that names no state registry; a key as JSON.stringify
// writes it. The why of an item with no standing, and of each item in LOCAL
// mode.
export const STATE_REPLACED = (order, key, version, held) => `Order ${order}: the state of key ${JSON.stringify(key)} at version ${version} stood on the chain, and a later save of the key took its place: the state registry holds version ${held}.`;
export const STATE_REFUSED = (order, key, version, held, rows) => `Order ${order}: the save of key ${JSON.stringify(key)} at version ${version} did not stand: the PoX passed it over (CommitRefused, output row ${rows.join(', ')}), and the state registry holds version ${held}.`;
export const STATE_UNSAVED = (order, key, version, held) => `Order ${order}: the state of key ${JSON.stringify(key)} the result gives at version ${version} is not the state registry's, which holds version ${held}.`;
export const STATE_WALKED = (walked, lowest) => ` The key's chain was read back ${walked} commits, to version ${lowest}.`;
export const NO_STATE = (order, index, why) => `Order ${order}: the result's esr entry ${index} is no state (${why}): it is given as the program wrote it.`;
export const ESR_NO_STATE = (order, why) => `Order ${order}: the result's esr names no state (${why}): its entries are given as the program wrote them.`;
export const STATES_PAST = (order, count) => `Order ${order}: the result names ${count} esr entries; the first ${MAX_ENTRIES} are held to the chain, and the rest are given as the program wrote them, with no standing.`;
export const STATES_UNREAD = (order, refusal) => `Order ${order}: ${refusal} The states the result names are given with no standing.`;
export const PAST_ENTRIES = 'it is past the entries held to the chain';
export const LOCAL_STATES = 'LOCAL mode reads no chain';
// The chain the state cache keeps the states of a result of the local test
// API under, with no registry.
export const LOCAL_CHAIN = 'LOCAL';

// { due, lateAt, holdsRow } of a PROCESSING order of `figures`
// (runner.endFigures), as the PoX counts them (_due, _resultDue,
// _requireOverdue, _lateEnd): due, with no start, the second after its
// approval plus its start time-out; with one, its result's deadline, the
// earlier of its end and its termination plus the epoch. lateAt, where
// judgingSeconds is not 0, the deadline plus it, from which an expiry needs
// no notice and no gas test; holdsRow, whether the session holds an output
// row, which the PoX does not expire before lateAt (its validators judge
// it).
const overdue = (figures, started, terminated, lastOutputAt) => {
  let due;
  if (!started) {
    due = figures.approvedAt + figures.startTimeout + 1;
  } else {
    due = figures.placedAt + figures.seconds + figures.epochSeconds;
    if (terminated && terminated + figures.epochSeconds < due) due = terminated + figures.epochSeconds;
  }
  return { due, lateAt: figures.judgingSeconds ? due + figures.judgingSeconds : null, holdsRow: lastOutputAt !== 0 };
};

// The parameter set of `sets` (the PoxMatching's, in their order) an order
// approved at `approvedAt` is held to: the newest whose effectAt is at or
// before `approvedAt`; null where none is.
const inForce = (sets, approvedAt) => {
  const held = sets.filter((set) => Number(set[SET_EFFECT_AT]) <= approvedAt);
  if (held.length === 0) return null;
  return held.reduce((a, b) => (Number(b[SET_EFFECT_AT]) > Number(a[SET_EFFECT_AT]) ? b : a));
};

// Field `index` of a result string as a plain decimal, null where it is
// absent or of another form.
const plainField = (fields, index) => (fields.length <= index || fieldRefusal(fields[index]) !== null ? null : Number(fields[index]));

// The members of the result `answer` (getResultFromOrder's) a run's typed
// view holds beside its own (getStructuredResult).
const resultMembers = (answer) => ({
  resultReading: answer.resultReading,
  resultNote: answer.resultNote,
  runBlock: answer.runBlock,
  runStartedAt: answer.runStartedAt,
  startRecordedAt: answer.startRecordedAt,
  report: answer.report,
  resultTold: answer.resultTold,
  resultStates: answer.resultStates,
  outputsCounted: answer.outputsCounted,
  outputHead: answer.outputHead,
  landedAt: answer.landedAt,
  ...(answer.ended === undefined ? {} : { ended: answer.ended, outcome: answer.outcome })
});

// The VERSION() of the PoX of this release (Ethernity20.sol).
export const RELEASE_VERSION = '2.0';
// The bit of suitesAdmitted() that admits suite 2: bit s - 1 for suite s.
export const SUITE2_BIT = 2;
// The contracts the PoX names, by the record's key and the PoX's function.
export const RELEASE_POINTERS = [
  ['imageRegistry', 'imageRegistryAddress'], ['stateRegistry', 'stateRegistryAddress'], ['approvals', 'approvalsAddress'],
  ['matching', 'matchingAddress'], ['pricing', 'pricingAddress'], ['reader', 'readerAddress'],
  ['reservationBroker', 'reservationBrokerAddress']
];
// The chain time back from the head in which the wallet's open requests are
// told before an add (requestTerms.STILL_OPEN).
export const OPEN_REQUESTS_SECONDS = 7200;
// The rows in each direction a session's request buys at least: the PoX
// admits relaysPerHour x the hours in each direction, the close row among
// the inputs (session-rows.json bounds.admitted), so one input and the close
// row.
export const SESSION_ROWS_LEAST = 2;

// Refuses a session's settings (requestTerms.settingsOf with `session`
// true) that buy fewer than SESSION_ROWS_LEAST rows in each direction: the
// refusal of runSession() and of quoteTask() before any read.
const refuseSessionRows = (settings) => {
  const rows = settings.relaysPerHour * settings.hours;
  if (rows < SESSION_ROWS_LEAST) {
    throw new TermsRefused(`a session's request buys relaysPerHour x its hours rows in each direction, ${settings.relaysPerHour} x ${settings.hours} = ${rows} here, and a session takes ${SESSION_ROWS_LEAST} at least: an input and the close row`);
  }
};
// The requests the runners of this process hold, as '<chain id>|<pox>|<id>'.
const HELD_REQUESTS = new Set();

class EthernityCloudRunner extends EventTarget {
  constructor(networkAddress = ECAddress.BLOXBERG.TESTNET_ADDRESS, walletOptions = {}, chainId = undefined) {
    super();
    this.networkAddress = networkAddress;
    // LOCAL mode: run tasks against the SDK's local test API (`ecld-test
    // serve`) instead of the blockchain. Same runner surface — run(), events,
    // getResult() — no wallet, no gas, no SGX. Endpoint override:
    // new EthernityCloudRunner('LOCAL', { localEndpoint: 'http://...' }).
    this.localMode = networkAddress === 'LOCAL';
    if (this.localMode) {
      this.localEndpoint = ((walletOptions && walletOptions.localEndpoint) ||
        'http://127.0.0.1:8745').replace(/\/$/, '');
      this.resetState();
      return;
    }
    // The network the word names (enums.resolveNetworkWord): the chain id
    // tells the IoTeX and the LitVM testnets apart, which share one word;
    // without it the chain is read from the wallet's provider before the run
    // (resolveNetworkContext). A 1.x word throws, naming the package that
    // serves it.
    this.chainId = chainId;
    const word = resolveNetworkWord(networkAddress, chainId);
    if (word === null) {
      throw new Error('Invalid network address');
    }
    this.entry = word.entry || null;
    // walletOptions.contracts: { pox, token } of a deployment the table does
    // not hold (PoxContract.deploymentOf), refused here in any other form.
    this.contracts = walletOptions && walletOptions.contracts;
    if (this.entry) deploymentOf(this.entry, this.contracts);
    // Resolve the wallet once (raw privateKey / injected signer / provider, or
    // MetaMask via window.ethereum when no options are given) and share it with
    // every contract so they all talk to the same chain and wallet. We do NOT
    // retain the raw walletOptions on the instance so the private key isn't
    // exposed as an extra, easily-serialisable field on the runner.
    this.walletContext = resolveWalletContext(this.entry ? this.entry.rpcUrl : undefined, walletOptions || {});
    // The steady clock of the runner's waits; close() ends its sends and
    // waits; the fee ceiling setMaxFeePerGas gave, in gwei, null for none.
    this.clock = new Clock();
    this.closed = false;
    this.maxFeePerGas = null;
    this.expireOrders = true;
    // The newest block at which a send of this runner was decided
    // (sends.Sender `decided`), null before one: no head the reads of the
    // runner and of its handles answer lies below it (chainReads).
    this.decidedBlock = null;
    this.resetState();
    this.initializeContracts();
  }

  // Whether a wait for a result expires the order past its deadline (on by
  // default): with it off the wait ends there and names the order as live.
  setExpireOrders(on) {
    this.expireOrders = Boolean(on);
  }

  // The sends of the runner (sends.Sender) through its PoX contract's
  // provider and signer, told at WARNING; ended once close() was called. The
  // newest block one was decided at is kept (decidedBlock).
  sender() {
    return new Sender({
      provider: this.pox.getProvider(),
      signer: this.pox.getSigner(),
      entry: this.entry,
      told: (text) => this.dispatchECEvent(text, ECLog.WARNING),
      ended: () => this.closed,
      clock: this.clock,
      maxFeePerGasGwei: () => this.maxFeePerGas,
      decided: (block) => { this.decidedBlock = Math.max(block, this.decidedBlock ?? 0); },
      least: () => this.decidedBlock
    });
  }

  // The reads of the runner's chain (chainReads.ChainReads), ended once
  // close() was called. A head they answer is not below the block the
  // runner's newest send was decided at: what follows a send is read with
  // the send in it, whichever replica answers.
  chainReads() {
    return new ChainReads(this.pox.getProvider(), this.clock, () => this.closed, () => this.decidedBlock);
  }

  // Ends the runner's sends and waits: no further transaction is sent, and
  // every wait ends with an Error whose code is ECError.CLOSED.
  close() {
    this.closed = true;
  }

  // The fee ceiling of a send of a key the program holds on a network whose
  // fees follow EIP-1559, in whole gwei (sends.Sender.feeCeiling).
  setMaxFeePerGas(gwei) {
    if (!Number.isSafeInteger(gwei) || gwei < 1) {
      throw new TypeError(`setMaxFeePerGas takes a positive whole number of gwei, not ${gwei}`);
    }
    this.maxFeePerGas = gwei;
  }

  // LOCAL mode task flow: same events as a real run, executed by the local
  // test API (the enclave's own executor) instead of the network. The typed
  // view of its result holds resultStates beside its four members
  // (_localStates).
  async runLocal(code) {
    const post = async (path, body) => {
      const res = await fetch(this.localEndpoint + path, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      if (!res.ok) throw new Error(`local API ${path} -> HTTP ${res.status}`);
      return res.json();
    };
    try {
      this.progress = ECEvent.INIT;
      let health;
      try {
        health = await post('/v1/health');
      } catch (e) {
        throw new Error(
          `Local test API not reachable at ${this.localEndpoint} — start it with 'ecld-test serve'. (${e.message})`
        );
      }
      this.dispatchECEvent(`LOCAL mode: backend functions ${JSON.stringify(health.backend)}`);
      this.progress = ECEvent.IN_PROGRESS;
      this.dispatchECEvent('Executing task on the local test API...');
      const resp = await post('/v1/task', { payload: code, input: this.inputData || null });
      const view = parseResultEnvelope(resp.result);
      this.result = this._applyEnvelope(view);
      this.structuredResult.resultStates = this._localStates(view);
      this.resultTaskCode = resp.task_code;
      this.resultTaskCodeName = resp.task_code_name;
      this.progress = ECEvent.FINISHED;
      if (resp.task_code === 0) {
        this.status = ECStatus.SUCCESS;
        this.dispatchECEvent('Task completed successfully (LOCAL mode).');
      } else {
        this.status = ECStatus.ERROR;
        this.lastError = `The task failed with ${resp.task_code_name} (${resp.task_code})`;
        this.dispatchECEvent(`Task failed (LOCAL mode): ${resp.task_code_name} — ${resp.result}`);
      }
      return resp.task_code === 0;
    } catch (error) {
      this.handleError(error);
    }
  }

  // The contracts of the runner's network: its PoX 2.0 deployment, the given
  // contracts else the table entry's (PoxContract.deploymentOf), on the
  // wallet context. Nothing is built while the network is not resolved (the
  // shared word without a chain id).
  initializeContracts() {
    if (!this.entry) return;
    const wc = this.walletContext;
    const deployment = deploymentOf(this.entry, this.contracts);
    this.networkConfig = this.entry;
    this.pox = new PoxContract(this.entry, wc, deployment);
  }

  /**
   * The network of a runner whose word names two testnets (the IoTeX and
   * the LitVM testnets share one) and whose constructor was given no chain
   * id: the chain the wallet's provider names, read once, before the run.
   * Nothing for a runner whose network is resolved.
   */
  async resolveNetworkContext() {
    if (this.entry) return;
    const provider = this.walletContext && this.walletContext.provider;
    if (!provider || !provider.getNetwork) {
      throw new Error(
        'This network word names two testnets. Pass the chainId to the EthernityCloudRunner constructor, or supply a { provider } / { rpcUrl } so it can be detected.'
      );
    }
    const net = await provider.getNetwork();
    const chainId = net && Number(net.chainId);
    const word = chainId ? resolveNetworkWord(this.networkAddress, chainId) : null;
    if (!word || !word.entry) throw new Error(`Unsupported chainId ${chainId} for this network word.`);
    deploymentOf(word.entry, this.contracts);
    this.chainId = chainId;
    this.entry = word.entry;
    this.initializeContracts();
  }

  // What the runner holds of its last run: its status, progress, log, error,
  // result and task code, the name of its securelock (under which
  // _applyEnvelope keeps the enclave's wallet for the esr* calls) and, in
  // LOCAL mode, the input runLocal posts; and the storage its requests' files
  // go to. Every value a request is sealed for and followed by lives in the
  // record of that request (newRecord).
  resetState() {
    this.inputData = null;
    this.resultTaskCode = null;
    this.resultTaskCodeName = null;
    this.secureLockEnclave = null;
    this.status = ECStatus.DEFAULT;
    this.progress = ECEvent.INIT;
    this.lastError = null;
    this.log = [];
    this.result = null;
    this.logLevel = ECLog.INFO;
    this.storage = null;
  }

  // The start of a run on the runner (run(), runSession(), attachTask()),
  // once the run before it has ended: the status ECStatus.DEFAULT and the
  // progress ECEvent.INIT, as a first run's, and no result, task code, typed
  // view or last error of the run before: getResult(), getResultTaskCode()
  // and getStructuredResult() answer null until the run keeps its own. The
  // log, its level, the storage and the securelock's name stand.
  beginRun() {
    this.status = ECStatus.DEFAULT;
    this.progress = ECEvent.INIT;
    this.result = null;
    this.resultTaskCode = null;
    this.resultTaskCodeName = null;
    this.structuredResult = null;
    this.lastError = null;
  }

  // The record of one request: an attempt of run() or a session's
  // submission, empty at its start. The gate fills the PoX's contracts, the
  // images and their key sets; the request fills its binding (chain id, PoX,
  // account), its secrets, its challenge, its files, its add and its order.
  // `base` gives what the caller asked for: the resources and the settings
  // of the request (requestTerms.settingsOf), the securelock's and the
  // trustedzone's names, the node asked for, the input, whether it is a
  // session's, how long it waits for a node; the trustedzone's road, whether
  // its name is an -unsafe one, is kept with it (trustedZone.unsafe), and its
  // key set is read on that road (keySetOf). checkTerms fills the terms the
  // PoX's reads give, and addRequest the ask of the add's offers
  // (requestTerms.offerAsk), by which the wait for a node reads the offers.
  newRecord({
    resources = null, settings = null, secureLock = null, trustedZone = null, node = '', inputData = null, session = false,
    orderWaitSeconds = DEFAULT_ORDER_WAIT_SECONDS
  } = {}) {
    return {
      storage: this.storage,
      poxContract: this.pox || null,
      resources,
      settings,
      terms: null,
      session,
      inputData,
      orderWaitSeconds,
      chainId: null,
      pox: null,
      account: null,
      contracts: null,
      requestedNode: node,
      node,
      secureLock: { name: secureLock, imageHash: null, compose: null },
      trustedZone: { name: trustedZone, imageHash: null, keySet: null, certificate: null, unsafe: trustedZone !== null && trustedZone.endsWith(UNSAFE_TRUSTEDZONE_SUFFIX) },
      clientChallenge: null,
      seed: null,
      challenge: null,
      codeCid: null,
      inputCid: null,
      largeFiles: false,
      ask: null,
      addHash: null,
      countBefore: null,
      doRequestId: null,
      orderId: null,
      order: null
    };
  }

  logAppend(message, logLevel = ECLog.INFO) {
    const logLevelKey = Object.keys(ECLog).find((key) => ECLog[key] === logLevel);
    const logEntry = `[${logLevelKey}] ${formatDate()} ${message}`;
    if (this.logLevel >= logLevel) {
      this.log.push(logEntry);
    }
  }

  setLogLevel(logLevel) {
    this.logLevel = logLevel;
  }


  // A read a request depends on: `read` tried READ_ATTEMPTS times
  // READ_RETRY_MS apart on the runner's clock, the last error thrown after
  // that; a run close() ended ends it with ECError.CLOSED.
  async readBeforeRequest(read) {
    for (let attempt = 1; ; attempt += 1) {
      if (this.closed) throw runEnded();
      try {
        return await read();
      } catch (error) {
        if (attempt >= READ_ATTEMPTS || error.code === ECError.CLOSED) throw error;
      }
      await this.clock.sleep(READ_RETRY_MS / 1000);
    }
  }

  // The check of the PoX before anything of a request is sent, made at one
  // block, the head read first: VERSION() is RELEASE_VERSION, erc20Address()
  // is the deployment's token and suitesAdmitted() holds SUITE2_BIT; then the
  // contracts the PoX names (RELEASE_POINTERS), kept in `record` and
  // answered. The reads are tried as the reads before a request are; a read
  // no try answers throws naming the PoX and the provider's message, and
  // each refusal names what was read; each message says nothing was sent.
  async verifyProtocol(record = this.newRecord()) {
    this.dispatchECEvent('Checking the protocol contract...');
    const { pox: poxAddress, token: tokenAddress } = this.pox.requireDeployment();
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    let version;
    let token;
    let suites;
    let named;
    try {
      [version, token, suites, named] = await this.readBeforeRequest(async () => {
        const block = (await reads.head()).number;
        const words = [
          await reads.call(block, pox, 'VERSION'),
          await reads.call(block, pox, 'erc20Address'),
          await reads.call(block, pox, 'suitesAdmitted')
        ];
        const addresses = {};
        for (const [key, name] of RELEASE_POINTERS) addresses[key] = ethers.getAddress(await reads.call(block, pox, name));
        return [...words, addresses];
      });
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      throw new Error(`The PoX ${poxAddress} did not answer the reads of its version, its token and its suites (${providerMessage(error)}). Nothing was sent.`, { cause: error });
    }
    if (version !== RELEASE_VERSION) {
      throw new Error(`The PoX ${poxAddress} answers VERSION() '${version}', not '${RELEASE_VERSION}': it is no PoX of this release. Nothing was sent.`);
    }
    if (String(token).toLowerCase() !== tokenAddress.toLowerCase()) {
      throw new Error(`The PoX ${poxAddress} names the token ${token} (erc20Address()), not ${tokenAddress}, the token of ${this.entry.name}. Nothing was sent.`);
    }
    if ((Number(suites) & SUITE2_BIT) === 0) {
      throw new Error(`The PoX ${poxAddress} admits the suites 0x${Number(suites).toString(16).padStart(2, '0')} (suitesAdmitted()), and not suite 2, which this release seals. Nothing was sent.`);
    }
    record.contracts = named;
    return named;
  }

  // The newest certified images of the request's securelock and trustedzone
  // at VERSION, read at one block through the image registry the PoX names,
  // then the gate of their suite-2 key sets (keySet.readKeySets) at the same
  // block, on that registry and on the key store the PoX's approvals
  // contract leads to; recorded in `record`. A read that fails fills nothing
  // and ends the attempt; a key set the gate refuses throws
  // keySet.KeySetRefusedError before anything is sealed or sent.
  async readImages(record) {
    this.dispatchECEvent(`Checking the images ${record.secureLock.name} and ${record.trustedZone.name} in the registry...`);
    const address = record.contracts.imageRegistry;
    const registry = this.pox.at(address, REGISTRY_ABI);
    const reads = this.chainReads();
    let block;
    let image;
    let zone;
    try {
      [block, image, zone] = await this.readBeforeRequest(async () => {
        const at = (await reads.head()).number;
        return [
          at,
          await reads.call(at, registry, 'getLatestImageVersionPublicKey', record.secureLock.name, VERSION),
          await reads.call(at, registry, 'getLatestTrustedZoneImageCertPublicKey', record.trustedZone.name, VERSION)
        ];
      });
    } catch (error) {
      if (error.code === ECError.CLOSED) throw error;
      throw new Error(`The image registry ${address} did not give the newest certified images of ${record.secureLock.name} and ${record.trustedZone.name} at ${VERSION} (${providerMessage(error)}). Nothing was sent.`, { cause: error });
    }
    this.dispatchECEvent(`ENCLAVE_IMAGE_IPFS_HASH:${image[0]}`, ECLog.DEBUG);
    this.dispatchECEvent(`TRUSTEDZONE_IMAGE_IPFS_HASH:${zone[0]}`, ECLog.DEBUG);
    this.dispatchECEvent(`ENCLAVE_DOCKER_COMPOSE_IPFS_HASH:${image[2]}`, ECLog.DEBUG);
    this.dispatchECEvent('Checking the suite-2 key sets of the images...');
    const keySet = await this.keySetOf(record.contracts, block, image[0], zone[0], record.trustedZone.unsafe);
    record.secureLock.imageHash = image[0];
    record.secureLock.compose = image[2];
    record.trustedZone.imageHash = zone[0];
    record.trustedZone.certificate = zone[1];
    record.trustedZone.keySet = keySet;
    this.dispatchECEvent(`Suite-2 key sets accepted; sealing to the trustedzone's key version ${keySet.keyVersion}`);
  }

  // The reads of a request's terms on the runner's PoX and the contracts it
  // names (record.contracts, verifyProtocol).
  termsReads(record) {
    return new TermsReads(this.chainReads(), this.pox.getContract(), this.pox.getToken(), (address, abi) => this.pox.at(address, abi), record.contracts);
  }

  // The reads of the request's terms at one block, the head read first,
  // before anything of the request is sealed or sent (tried as the reads
  // before a request are): claimsOn() of the PoxMatching the PoX names, the
  // pricing's params(), the securelock image's records and EPC units, the
  // matching's mark of the image, a pinned node's standing, the price of
  // quote() and the parameter sets. What is read is told: the image's
  // records, the bid where none was given, the run that declares no commits,
  // and each request of this wallet of the last two hours that is still
  // open (requestTerms.STILL_OPEN). Refused before anything is sent
  // (requestTerms.TermsRefused, or an Error where the network serves
  // requests by claims): settings the add would revert on, an EPC above its
  // bound, a marked image without options.allowMarkedImage, a pinned node
  // that gets no order. The terms are kept in record.terms.
  async checkTerms(record) {
    const terms = record.settings;
    const reads = this.termsReads(record);
    const registry = this.pox.at(record.contracts.imageRegistry, REGISTRY_ABI);
    const node = record.requestedNode;
    const image = record.secureLock.imageHash;
    const [head, claims, params, [records, imageUnits], marked, nodeRefusal, price, sets] = await this.readBeforeRequest(async () => {
      const at = await reads.reads.head();
      const block = at.number;
      return [at, await reads.claimsOn(block), await reads.params(block), await reads.image(block, registry, image),
        await reads.marked(block, image), node ? await reads.nodeRefusal(block, node, at.timestamp) : null,
        await reads.price(block), await reads.parameterSets(block)];
    });
    if (claims) throw new Error(CLAIMS_ON);
    this.dispatchECEvent(recordsText(image, records));
    const memory = Math.max(terms.memory, Number(records[3]));
    const epc = epcUnits(imageUnits, terms.epcMiB);
    if (marked && !terms.allowMarkedImage) {
      throw new TermsRefused(`the network's matching marks the image ${image} (imageHealth); options.allowMarkedImage true takes it`);
    }
    if (nodeRefusal !== null) throw new TermsRefused(nodeRefusal);
    let { bid } = terms;
    if (bid === null) {
      bid = bidOfQuote(price, terms.headroom);
      this.dispatchECEvent(`No bid was given: the bid is the quote's price of ${price} wei a CU-hour and ${terms.headroom} % of it, ${bid} wei.`, ECLog.WARNING);
    }
    addTerms(terms, epc, memory, bid, ['', '', '', ''], false, Number(params[PARAM_GFLOPS_MAX]), Number(params[PARAM_MAX_ORDER_HOURS]));
    for (const key of terms.passedOver) {
      if (key === 'validators' && terms.instances !== 1) continue;
      this.dispatchECEvent(`The setting ${key} is passed over: a request of this release takes neither a task price nor validators of its own.`, ECLog.WARNING);
    }
    if (terms.commits === 0) this.dispatchECEvent(NO_COMMITS, ECLog.WARNING);
    record.terms = {
      settings: terms, memory, epc, bid, reads,
      gflopsMax: Number(params[PARAM_GFLOPS_MAX]), maxOrderHours: Number(params[PARAM_MAX_ORDER_HOURS]),
      gflopsDefault: Number(params[PARAM_GFLOPS_MAX_DEFAULT]), fileMaxBytes: fileMaxBytes(sets, head.timestamp)
    };
    await this.tellOpenRequests(reads, head);
  }

  // requestTerms.STILL_OPEN for each request of this wallet added in the last
  // OPEN_REQUESTS_SECONDS of chain time that is AVAILABLE or whose order is
  // OPEN and that no runner of this process holds; a read that fails tells
  // nothing.
  async tellOpenRequests(reads, head) {
    try {
      const wallet = await this.pox.getSigner().getAddress();
      const start = await blockAtTime(reads.reads, head.timestamp - OPEN_REQUESTS_SECONDS, head);
      const ids = await addedBy(this.pox.getContract(), wallet, start, head.number, LOG_RANGE_BLOCKS);
      const held = new Set([...HELD_REQUESTS].filter((key) => key.startsWith(`${this.requestsKey()}|`)).map((key) => Number(key.split('|').pop())));
      for (const [id, escrow] of await reads.openRequests(head.number, ids, held)) this.dispatchECEvent(STILL_OPEN(id, escrow), ECLog.WARNING);
    } catch (error) {
      this.dispatchECEvent(`The open requests of this wallet were not read (${providerMessage(error)})`, ECLog.DEBUG);
    }
  }

  // The chain and the PoX a request id of this runner names.
  requestsKey() {
    return `${this.entry.chainId}|${this.pox.requireDeployment().pox.toLowerCase()}`;
  }

  // What a run of `resources` on the securelock `secureLock` would take,
  // read at one block, the head read first, and nothing sent: the
  // trustedzone is options.trustedZoneEnclave, the network's where none is
  // given; { pricePerCuHourWei, the first value of the reader's quote();
  // bidWei, the bid of options.v2 or that price and the execution object's
  // headroomPercent of it, rounded down; lowestBidWei, the lowest bid at
  // which a listed node matches (null where the PoX names no PoxMatching or
  // no node is listed); escrowWei and its parts (requestTerms.escrowOf);
  // servingGas, the gas units of the chain fee (chainFeeOf's third value) }.
  // The execution object's mode tells the request quoted (runner-terms.json
  // rules.quote): resources of mode session are quoted as runSession() takes
  // them, a session's request, with the session's relaysPerHour
  // (execution-spec.json relays) and the chain fee chainFeeOf answers with
  // session true, so that escrowWei is what the session's add pulls; any
  // other as run() takes them, a task's request. requestTerms.TermsRefused
  // for settings the release does not take, and for a session's that buy
  // fewer than SESSION_ROWS_LEAST rows (refuseSessionRows), before any read;
  // a read that fails throws its error.
  async quoteTask(resources, secureLock, options = {}) {
    let terms = settingsOf(resources, options, false);
    if (terms.mode === 'session') {
      terms = settingsOf(resources, options, true);
      refuseSessionRows(terms);
    }
    await this.resolveNetworkContext();
    const trustedZone = this.selectTrustedZone(options && options.trustedZoneEnclave);
    const record = this.newRecord({ secureLock, trustedZone });
    await this.verifyProtocol(record);
    const reads = this.termsReads(record);
    const registry = this.pox.at(record.contracts.imageRegistry, REGISTRY_ABI);
    const block = (await reads.reads.head()).number;
    const [image, , compose] = await reads.call(block, registry, 'getLatestImageVersionPublicKey', secureLock, VERSION);
    const params = await reads.params(block);
    const [records, imageUnits] = await reads.image(block, registry, image);
    const memory = Math.max(terms.memory, Number(records[3]));
    const epc = epcUnits(imageUnits, terms.epcMiB);
    const price = await reads.price(block);
    const bid = terms.bid !== null ? terms.bid : bidOfQuote(price, terms.headroom);
    const [networkFee, validatorFee, publisher] = await reads.fees(block, `${VERSION}:${image}:${trustedZone}:${compose}::`);
    const [chainFee, servingGas] = await reads.chainFee(block, terms);
    const [escrow, parts] = escrowOf(bid, terms.maxGflops, Number(params[PARAM_GFLOPS_MAX_DEFAULT]), terms.hours, networkFee, validatorFee, publisher, chainFee);
    const page = QUOTE_PAGE[this.entry.specName] || QUOTE_PAGE_DEFAULT;
    return {
      pricePerCuHourWei: price,
      bidWei: bid,
      lowestBidWei: await reads.lowestBid(block, terms, memory, epc, trustedZone, page),
      escrowWei: escrow,
      parts,
      servingGas
    };
  }

  // The wallet's connection: a browser wallet (window.ethereum) is asked for
  // its accounts, and a signer that gives no account refuses the run.
  async connect() {
    if (this.walletContext && this.walletContext.usesWindowEthereum) {
      await this.pox.getProvider().send('eth_requestAccounts', []);
    }
    const signer = this.pox.getSigner();
    if (!signer || !(await signer.getAddress())) throw new Error('Unable to connect to Web3');
  }

  // The run of a task: an attempt after another while the end of the one
  // before sends the task again (getOrderResult: an error whose `sendAgain`
  // is true), up to the run's maxRetries, the runner's clock waiting
  // retryDelayMs between two; every other end is final. Each attempt is a
  // new request with a record of its own (newRecord of `base`), empty at its
  // start: the gate is read again for it, and nothing of an attempt before is
  // there to be used. Where the request that sends the task again is refused
  // its terms (requestTerms.TermsRefused), the run ends with the first
  // attempt's sentence and RESENT_UNCOVERED.
  async processTask(code, base) {
    const maxRetries = Number.isInteger(this.maxTaskRetries) ? this.maxTaskRetries : 2;
    const retryDelayMs = Number.isInteger(this.taskRetryDelayMs) ? this.taskRetryDelayMs : 30000;
    let fault = null;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.processTaskAttempt(this.newRecord(base), code);
      } catch (e) {
        if (fault !== null && e instanceof TermsRefused) throw new Error(`${fault} ${RESENT_UNCOVERED} (${e.message})`, { cause: e });
        if (!e.sendAgain || attempt >= maxRetries) throw e;
        fault = e.message;
        this.dispatchECEvent(
          `Operator-side failure: ${e.message} Resubmitting as a new request (retry ${attempt + 1}/${maxRetries})...`,
          ECLog.WARNING
        );
        await this.clock.sleep(retryDelayMs / 1000);
      }
    }
  }

  // One attempt of a task, its request recorded in `record`: the reads
  // before the request, the request, the wait for a node and the approval,
  // then the order's end and its result (getOrderResult).
  async processTaskAttempt(record, code) {
    await this.beforeRequest(record);
    await this.createRequest(record, code);
    await this.untilApproved(record);
    await this.getOrderResult(record);
    return this.result != null;
  }

  // What a request's add waits on, nothing sent: the check of the PoX
  // (verifyProtocol), the images and their key sets through the PoX's
  // registry (readImages) and the reads of the terms (checkTerms).
  async beforeRequest(record) {
    await this.verifyProtocol(record);
    await this.readImages(record);
    await this.checkTerms(record);
  }

  // The request on the terms checkTerms read: its challenge, code and input
  // sealed to the trustedzone's key set (getV3ImageMetadata,
  // getV3CodeMetadata, getV3InputMedata), each added to the caller's IPFS
  // API and held to the CID the runner gives its bytes before anything names
  // it, and its DO request added (addRequest); metadata4 names the pinned
  // node, empty for none.
  async createRequest(record, code) {
    record.clientChallenge = generateClientChallenge();
    const imageMetadata = await this.getV3ImageMetadata(record);
    const codeMetadata = await this.getV3CodeMetadata(record, code);
    const inputMetadata = await this.getV3InputMedata(record);
    await this.addRequest(record, [imageMetadata, codeMetadata, inputMetadata, record.requestedNode || '']);
  }

  // The wait for a node (waitForOrder) and the approval of its order
  // (approveTask), answering approveTask's { block, status } of the read at
  // which the order is approved. An error of theirs that names no request (a
  // RequestError does, and the FeeCeilingError of its cancel and of its
  // order's rejection) is thrown as a RequestError of the request, its text
  // ending with what the request stands at and how its escrow comes back
  // (RECOVER of a session's request, RECOVER_TASK of a task's); the end
  // close() makes keeps its code, ECError.CLOSED.
  async untilApproved(record) {
    const recover = record.session ? RECOVER : RECOVER_TASK;
    try {
      await this.waitForOrder(record);
      return await this.approveTask(record);
    } catch (error) {
      if (error instanceof RequestError || (error instanceof FeeCeilingError && error.doRequestId !== null)) throw error;
      if (error.code === ECError.CLOSED) {
        throw Object.assign(new RequestError(`${error.message} Its DO request ${record.doRequestId} was sent in transaction ${record.addHash} and holds its escrow: ${recover}`, record.doRequestId, record.orderId, { cause: error }), { code: ECError.CLOSED, transactionHash: error.transactionHash });
      }
      throw new RequestError(`${error.message} Request ${record.doRequestId} holds its escrow: ${recover}`, record.doRequestId, record.orderId, { cause: error });
    }
  }

  handleError(error) {
    this.status = ECStatus.ERROR;
    this.dispatchECEvent(error.message);
    throw error;
  }

  getLog = () => {
    return this.log;
  }

  getStatus = () => {
    return this.status;
  }

  // Why the last run that kept a result ended in ERROR: the sentence of its
  // end (finish), in LOCAL mode the task code the local test API gave; null
  // otherwise, and from a run's start (beginRun) until it ends.
  getLastError = () => {
    return this.lastError;
  }

  // The enclave's task code of the last result ({ code, name }); null before
  // a result, and from a run's start (beginRun) until it keeps its own.
  getResultTaskCode = () => {
    return this.resultTaskCode == null ? null : { code: this.resultTaskCode, name: this.resultTaskCodeName };
  }


  // Appends `message` to the log at `log_level`, or the lines `lines`
  // ([text, level] each) where given, and dispatches one event named by the
  // runner's status, its detail { message, status, progress }.
  dispatchECEvent = (message, log_level, lines = [[message, log_level]]) => {
    for (const [line, level] of lines) this.logAppend(line, level);
    const { status, progress } = this;
    this.dispatchEvent(new CustomEvent(status, { detail: { message, status, progress } }));
  };

  // Whether the runner's network is an -unsafe network (setNetwork()).
  isUnsafe = () => !!this.entry && this.entry.type.endsWith(UNSAFE_NETWORK_SUFFIX);

  // The trustedzone a run uses: the run's own trustedZoneEnclave, else the
  // network's (the entry's pynithy trustedzone), held to the network
  // (holdTrustedZone).
  selectTrustedZone(trustedZoneEnclave) {
    return this.holdTrustedZone(this.resolveTrustedZoneImage(trustedZoneEnclave));
  }

  // The trustedzone `name` held to the runner's network, an Error before
  // anything is read or sent where it does not hold: an -unsafe trustedzone
  // runs without a CAS, and runs only on an -unsafe network, which runs no
  // other. Answers the name.
  holdTrustedZone(name) {
    const unsafeZone = name.endsWith(UNSAFE_TRUSTEDZONE_SUFFIX);
    if (unsafeZone && !this.isUnsafe()) {
      const key = this.entry.networkKey;
      const twin = ECNetworkTable[key] && ECNetworkTable[key][`${this.entry.type}${UNSAFE_NETWORK_SUFFIX}`];
      throw new Error(twin
        ? `${name} runs without a CAS: run it on the -unsafe network, setNetwork('${key}', '${this.entry.type}${UNSAFE_NETWORK_SUFFIX}')`
        : `${name} runs without a CAS, and this network has no -unsafe network`);
    }
    if (!unsafeZone && this.isUnsafe()) {
      throw new Error(
        `${this.entry.name} runs only -unsafe trustedzones, and ${name} is provisioned by a CAS: ` +
        `run it on setNetwork('${this.entry.networkKey}', '${this.entry.type.slice(0, -UNSAFE_NETWORK_SUFFIX.length)}')`);
    }
    return name;
  }

  // The trustedzone `trustedZoneEnclave` names, else the network's.
  resolveTrustedZoneImage(trustedZoneEnclave = null) {
    return trustedZoneEnclave || this.entry.trustedZone;
  }

  // What refuses a request before anything is read or sent, once its
  // settings are taken (requestTerms.settingsOf): a code that is no string
  // (TypeError), an input that is no string, a code or an input whose first
  // bytes are a reserved prefix (suitePrefix.reservedPrefix), which both
  // trustedzones end an order of under 6 or 7, paid; and a runner whose
  // storage is no IPFS API of the caller's own (NO_STORAGE).
  refuseRequest(code, inputData) {
    if (typeof code !== 'string') throw new TypeError(`code must be a string, not ${typeName(code)}`);
    if (inputData !== null && typeof inputData !== 'string') throw new TypeError('options.inputData must be a string');
    for (const [name, data] of [['code', code], ['input', inputData || '']]) {
      const prefix = reservedPrefix(data);
      if (prefix !== null) {
        throw new TermsRefused(`the ${name} begins with the reserved prefix '${prefix}', the prefix of a statement an enclave signs: an order of it ends under code 6 or 7, and is paid`);
      }
    }
    if (!this.storage || !this.storage.api) throw new Error(NO_STORAGE);
  }

  // `read()`, made again every CHAIN_POLL_SECONDS while it fails: a read of
  // a wait decides nothing when it fails. The end close() makes ends it. A
  // read of an id the caller passed names the ChainReads it reads through
  // (`idReads`): a call of it that reverts with the contract's reason at a
  // block not below a head they read is the contract's answer and ends the
  // read with chainReads.ReadReverted. A node's error answer is told at INFO
  // with the read it met (chainReads.NodeError), every other failure at
  // DEBUG; reads of the call that fail for READS_FAILING_SECONDS with none
  // answering are told at WARNING (FailedReads, 'the wait').
  async polled(read, idReads = null) {
    const failures = new FailedReads(this, 'the wait');
    for (;;) {
      if (this.closed) throw runEnded();
      try {
        const answer = await read();
        failures.answered();
        return answer;
      } catch (error) {
        if (error.code === ECError.CLOSED) throw error;
        const reverted = idReads === null ? null : idReads.reverted(error);
        if (reverted !== null) throw reverted;
        if (error instanceof NodeError) {
          this.dispatchECEvent(`${error.message}; it is made again in ${CHAIN_POLL_SECONDS} s.`, ECLog.INFO);
        } else {
          this.dispatchECEvent(`A read of the wait failed (${providerMessage(error)}); it is made again`, ECLog.DEBUG);
        }
        failures.failed(error);
      }
      await this.clock.sleep(CHAIN_POLL_SECONDS);
    }
  }

  // The count of the failed reads of the wait `wait` (FailedReads).
  failedReads(wait) {
    return new FailedReads(this, wait);
  }

  // [the ledger balance, the token balance, the allowance] of the request's
  // wallet at one block, tried as the reads before a request are.
  async funds(record) {
    const { reads } = record.terms;
    return this.readBeforeRequest(async () => {
      const block = (await reads.reads.head()).number;
      return [await reads.ledgerBalance(block, record.account), await reads.tokenBalance(block, record.account), await reads.allowance(block, record.account)];
    });
  }

  // [taken, pulled] of the escrow `escrow` before the add: what the balance
  // inside the PoX pays and what the token's balance pays. A wallet whose
  // token balance does not cover the rest draws the token's faucet (on an
  // entry that holds faucetBelow only while it holds less), else the run is
  // refused with both figures. The PoX is approved for the whole escrow
  // where the allowance is below the rest (runner-terms.json rules.sends).
  async cover(record, escrow) {
    let [ledger, balance, allowance] = await this.funds(record);
    let [taken, pulled] = ledgerCharge(ledger, escrow);
    const token = this.entry.tokenName;
    const tokenContract = this.pox.getToken();
    if (balance < pulled) {
      const below = this.entry.faucetBelow;
      if (below === null || below === undefined || balance < BigInt(below) * 10n ** 18n) {
        this.dispatchECEvent(`The wallet holds ${balance} wei of ${token}; it draws the token's faucet.`);
        await this.sender().send({ what: 'The faucet', build: () => callOf(tokenContract, 'faucet'), effect: async () => true });
        [ledger, balance, allowance] = await this.funds(record);
        [taken, pulled] = ledgerCharge(ledger, escrow);
      }
      if (balance < pulled) {
        throw new TermsRefused(`the escrow is ${escrow} wei, and the wallet ${record.account} holds ${ledger} wei inside the PoX and ${balance} wei of ${token}: a transfer of ${pulled - balance} wei of ${token} or more covers it`);
      }
    }
    if (allowance < pulled) {
      const { pox } = this.pox.requireDeployment();
      const { reads } = record.terms;
      this.dispatchECEvent(`Approving the PoX ${pox} for the escrow of ${escrow} wei of ${token}`);
      await this.sender().send({
        what: "The token's approval",
        build: () => callOf(tokenContract, 'approve', pox, escrow),
        effect: async (block) => (await reads.allowance(block, record.account)) >= escrow
      });
    }
    return [taken, pulled];
  }

  // The add of the request whose strings are `metadata`: its terms held to
  // the PoX's bounds (requestTerms.addTerms), its escrow at one block,
  // covered (cover) and held to options.v2.escrowWei, and addDORequestV2
  // through a send whose effect is the request of this wallet that names the
  // challenge (chainReads.requestOf), judged at the network's reading depth.
  // An add refused at its estimate or mined reverted took nothing: the
  // escrow and the funds are read again, and where one moved the add is
  // tried again, ADD_ATTEMPTS times at most. The record keeps the ask of the
  // add's offers (requestTerms.offerAsk), the add's hash, the count read
  // before it and the request's id; told: the request, its escrow and what
  // came from the balance inside the PoX.
  async addRequest(record, metadata) {
    const t = record.terms;
    const terms = addTerms(t.settings, t.epc, t.memory, t.bid, metadata, false, t.gflopsMax, t.maxOrderHours);
    const args = addArguments(terms, metadata);
    record.ask = offerAsk(terms);
    const pox = this.pox.getContract();
    const escrowNow = async () => {
      const [networkFee, validatorFee, publisher, chainFee, count] = await this.readBeforeRequest(async () => {
        const block = (await t.reads.reads.head()).number;
        const fees = await t.reads.fees(block, metadata[0]);
        const [fee] = await t.reads.chainFee(block, t.settings);
        return [...fees, fee, Number(await t.reads.call(block, pox, '_getDORequestsCount'))];
      });
      return [...escrowOf(t.bid, t.settings.maxGflops, t.gflopsDefault, t.settings.hours, networkFee, validatorFee, publisher, chainFee), count];
    };
    const same = (a, b) => a.every((value, i) => value === b[i]);
    let last = null;
    for (let attempt = 0; attempt < ADD_ATTEMPTS; attempt += 1) {
      const [escrow, parts, before] = await escrowNow();
      if (t.settings.escrowWei !== null && escrow > t.settings.escrowWei) {
        throw new TermsRefused(`the escrow is ${escrow} wei, above options.v2.escrowWei, ${t.settings.escrowWei} wei`);
      }
      this.dispatchECEvent(`The escrow: ${escrow} wei, of which the work ${parts.work}, the network's fee ${parts.network}, the validators' ${parts.validators}, the trustedzone's ${parts.trustedzone}, the securelock's ${parts.securelock} and the chain fee ${parts.chain}.`);
      const [taken] = await this.cover(record, escrow);
      const funds = await this.funds(record);
      const effectReads = this.chainReads();
      this.progress = ECEvent.SENDING;
      let landed;
      try {
        landed = await this.sender().send({
          what: 'The request',
          build: () => callOf(pox, 'addDORequestV2', ...args),
          effect: (block) => requestOf(effectReads, pox, record.account, record.challenge.cid, before, block),
          depth: this.entry.readingDepth
        });
      } catch (refused) {
        if (!(refused instanceof SendRefused || refused instanceof SendReverted)) throw refused;
        last = refused;
        if ((await escrowNow())[0] === escrow && same(await this.funds(record), funds)) throw refused;
        continue;
      }
      record.addHash = landed.transactionHash;
      record.countBefore = before;
      record.doRequestId = this.addedId(pox, landed);
      if (record.doRequestId === null) record.doRequestId = await this.requestFound(record, effectReads, landed);
      this.holdRequest(record.doRequestId);
      this.progress = ECEvent.CREATED;
      this.dispatchECEvent(`Request ${record.doRequestId} is on chain; escrow ${escrow} wei, ${taken} of it from the balance inside the PoX.`);
      return;
    }
    throw last;
  }

  // The id `_addDORequestEV` of the PoX names in the receipt of `landed`, null
  // where it carries none.
  // eslint-disable-next-line class-methods-use-this
  addedId(pox, landed) {
    const added = landed.receipt ? receiptLogs(pox, landed.receipt).find((log) => log.name === '_addDORequestEV') : undefined;
    return added === undefined ? null : Number(added.args[1]);
  }

  // The id of the request an add landed without its _addDORequestEV: the
  // effect that decided it, or, for a receipt that carries no such log, the
  // request of this wallet that names the challenge among those from the
  // count read before the add, at the receipt's block (chainReads.requestOf).
  async requestFound(record, reads, landed) {
    let found = landed.effect;
    if (found === null || found === undefined) {
      const block = Number(BigInt(landed.receipt.blockNumber));
      found = await this.polled(() => requestOf(reads, this.pox.getContract(), record.account, record.challenge.cid, record.countBefore, block));
      if (found === false) {
        throw new Error(`The request's transaction ${landed.transactionHash} was mined in block ${block}, and no request of this wallet names its challenge there.`);
      }
    }
    return Number(found);
  }

  // Holds request `id` of this runner's chain and PoX for the run in
  // progress: tellOpenRequests tells it as no other run's; releaseRequests
  // lets it go at the run's end.
  holdRequest(id) {
    const key = `${this.requestsKey()}|${id}`;
    HELD_REQUESTS.add(key);
    this.heldRequests = this.heldRequests || new Set();
    this.heldRequests.add(key);
  }

  releaseRequests() {
    for (const key of this.heldRequests || []) HELD_REQUESTS.delete(key);
    this.heldRequests = new Set();
  }

  // The RequestError of the request of `record` whose text is `text` and
  // ends with the request, its order where one is known, and `call`.
  // eslint-disable-next-line class-methods-use-this
  requestFailed(record, text, call) {
    const order = record.orderId === null ? '' : `, order ${record.orderId}`;
    return new RequestError(`${text} Request ${record.doRequestId}${order}: ${call}.`, record.doRequestId, record.orderId);
  }

  // The wait for a node's order on the request: orderOfDORequest at one
  // block every CHAIN_POLL_SECONDS, `booked` deciding (a request keeps a
  // rejected order's id until the next is placed); told every minute. After
  // record.orderWaitSeconds of chain time from `since` (the request's
  // createdAt where null is given) the request is cancelled at a block at
  // least CANCEL_AFTER_SECONDS of chain time after the first one read past
  // that time, once it is held to this run's challenge (heldToRequest: where
  // its id names another request, the wait starts again for the request
  // found again); a cancel a node's placement overtook takes the order. A
  // request no order books whose status is CANCELED at that block, held to
  // the challenge in the same way, takes no order: the wait ends and
  // nothing is sent (IS_CANCELED), whoever cancelled it. Where the
  // record holds the ask of its add (addRequest), each line of the wait adds
  // what the PoX's reader answered of the AVAILABLE offers when the wait
  // began and at every OFFERS_EVERY-th line after (offersNote). The record
  // holds the order once one is placed; NoNodeError once the request is
  // cancelled; cancelAvailable's error, naming the request and the record's
  // order, where the cancel is not sent, for the fee ceiling or the node's
  // answer to its estimate.
  async waitForOrder(record, since = null) {
    this.progress = ECEvent.CREATED;
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    const id = record.doRequestId;
    let from = since;
    if (from === null) from = Number((await this.polled(async () => reads.call((await reads.head()).number, pox, 'getDORequestStamp', id)))[6]);
    const started = this.clock.now();
    let told = started;
    let past = null;
    let note = (await this.offersNote(record)) ?? '';
    let lines = 0;
    for (;;) {
      const head = await this.polled(() => reads.head());
      const [booked, orderId] = await this.polled(() => reads.call(head.number, pox, 'orderOfDORequest', id));
      if (booked) return this.takeOrder(record, Number(orderId), head.number);
      if (await this.polled(() => this.requestStatus(reads, head.number, id)) === REQUEST_CANCELED) {
        if (!(await this.heldToRequest(record, reads, head.number))) return this.waitForOrder(record);
        const { orderId: last, came } = await this.canceled(reads, head.number, id);
        throw new NoNodeError(IS_CANCELED(id, came), id, last);
      }
      if (head.timestamp >= from + record.orderWaitSeconds) {
        past = past || head;
        if (head.timestamp >= past.timestamp + CANCEL_AFTER_SECONDS) {
          if (!(await this.heldToRequest(record, reads, head.number))) return this.waitForOrder(record);
          const came = await this.cancelAvailable(id, { orderId: record.orderId });
          if (came !== null) throw new NoNodeError(WAS_CANCELLED(id, came), id, null);
          continue;
        }
      }
      if (this.clock.now() - told >= ORDER_WAIT_TOLD_SECONDS) {
        told = this.clock.now();
        lines += 1;
        if (lines % OFFERS_EVERY === 0) note = (await this.offersNote(record)) ?? note;
        this.dispatchECEvent(`Request ${id}: no node has placed an order on it for ${Math.floor((told - started) / 60)} min.${note}`);
      }
      await this.clock.sleep(CHAIN_POLL_SECONDS);
    }
  }

  // What a line of the wait for a node adds of the AVAILABLE offers of the
  // request of `record`, by the ask of its add (record.ask), read with the
  // PoX's reader (cheapestOffer) at one block, the head read first, over the
  // newest OFFERS_READ DP requests at the most, OFFER_WINDOW a call: '' where
  // one covers the request's resources within its ceiling; NO_OFFER_WITHIN,
  // naming the ceiling and the GFLOPS of the cheapest that covers its
  // resources under no ceiling; NO_OFFER where none covers them. Null where
  // the record holds no ask, and where a read fails (told at DEBUG).
  async offersNote(record) {
    if (record.ask === null) return null;
    const [ask, ceiling] = record.ask;
    const terms = record.terms.reads;
    let block;
    let count;
    let above = null;
    try {
      block = (await terms.reads.head()).number;
      count = await terms.dpRequests(block);
      const first = Math.max(0, count - OFFERS_READ);
      if (await terms.cheapestOffer(block, ask, ceiling, first, count, OFFER_WINDOW) !== null) return '';
      if (ceiling) above = await terms.cheapestOffer(block, ask, 0, first, count, OFFER_WINDOW);
    } catch (error) {
      this.dispatchECEvent(`The offers of request ${record.doRequestId} were not read (${providerMessage(error)})`, ECLog.DEBUG);
      return null;
    }
    const scope = count > OFFERS_READ ? OFFERS_NEWEST(block) : OFFERS_AT(block);
    return above === null ? NO_OFFER(scope) : NO_OFFER_WITHIN(scope, ceiling, above.gflops);
  }

  // The order a node placed on the request, read at `block`.
  async takeOrder(record, orderId, block) {
    const reads = this.chainReads();
    record.orderId = orderId;
    record.order = await this.polled(() => reads.call(block, this.pox.getContract(), '_getOrder', orderId));
    record.node = record.order[1];
    this.progress = ECEvent.ORDER_PLACED;
    this.dispatchECEvent(`Order ${orderId} of node ${record.order[1]} is placed on request ${record.doRequestId}.`);
  }

  // Whether the DORequestData of the record's request, read at `block`,
  // names this run's challenge. Where it names another (a reorganization of
  // the chain gave the id to another add), the request is looked for again
  // among those from the count read before the add (chainReads.requestOf):
  // found, the record names it, the order in hand is dropped and false is
  // answered; not found, a RequestError.
  async heldToRequest(record, reads, block) {
    const pox = this.pox.getContract();
    const [metadata1] = await this.polled(() => requestStrings(reads, pox, record.doRequestId, block));
    if (challengeOf(metadata1) === record.challenge.cid) return true;
    let found = false;
    if (record.countBefore !== null) {
      found = await this.polled(() => requestOf(reads, pox, record.account, record.challenge.cid, record.countBefore, block));
    }
    if (found === false) {
      throw this.requestFailed(record, "The request's id names another request after a reorganization of the chain, and no request of this wallet names this run's challenge.", "listRequests names this wallet's requests");
    }
    this.dispatchECEvent(`Request ${record.doRequestId} names another request after a reorganization of the chain; this run's request is ${found}.`, ECLog.WARNING);
    record.doRequestId = Number(found);
    record.orderId = null;
    record.order = null;
    this.holdRequest(record.doRequestId);
    return false;
  }

  // The status of request `id` at `block` (getDORequestStamp's:
  // requestTerms.REQUEST_AVAILABLE, REQUEST_BOOKED, REQUEST_CANCELED).
  async requestStatus(reads, block, id) {
    return Number((await reads.call(block, this.pox.getContract(), 'getDORequestStamp', id))[9]);
  }

  // The id of the last order placed on request `id`, read at `block`: the
  // order orderOfDORequest names, while it books the request and once it was
  // rejected; null for a request no order was placed on, for which
  // orderOfDORequest names an order of another request, or none.
  async lastOrder(reads, block, id) {
    const pox = this.pox.getContract();
    const [booked, ordered] = await reads.call(block, pox, 'orderOfDORequest', id);
    if (booked) return Number(ordered);
    try {
      const order = await reads.call(block, pox, '_getOrder', ordered);
      return Number(order[2]) === Number(id) ? Number(ordered) : null;
    } catch (error) {
      if (error.code !== 'CALL_EXCEPTION') throw error;
      return null;
    }
  }

  // What stands of request `id`, CANCELED at `block`: { orderId, came }, the
  // last order placed on it (lastOrder) and what came back of its escrow.
  // Its data owner's cancel returns the whole escrow (CAME_BACK). A request
  // whose last order was rejected (settlementOutcome OUTCOME_REJECTED) was
  // cancelled by its data owner after that rejection, or ended by the
  // rejection where the order's node sent it and was credited: no view of
  // the PoX tells the two apart, and the logs do (cancelOf: CAME_BACK_LESS
  // with the refund and the node's credit). A read of them that fails, or
  // that a replica behind answers with no log or no receipt, is made again
  // CHAIN_POLL_SECONDS later, CANCEL_LOG_READS times in all; then
  // CAME_BACK_UNREAD, the failure told at DEBUG.
  async canceled(reads, block, id) {
    const pox = this.pox.getContract();
    const [orderId, outcome, created] = await this.polled(async () => {
      const last = await this.lastOrder(reads, block, id);
      return [
        last, last === null ? 0 : Number(await reads.call(block, pox, 'settlementOutcome', last)),
        Number((await reads.call(block, pox, 'getDORequestStamp', id))[7])
      ];
    });
    if (outcome !== OUTCOME_REJECTED) return { orderId, came: CAME_BACK };
    for (let read = 1; ; read += 1) {
      try {
        const { refundWei, creditWei } = await this.cancelOf(reads, created, block, id, orderId);
        return { orderId, came: creditWei === null ? CAME_BACK : CAME_BACK_LESS(orderId, refundWei, creditWei) };
      } catch (error) {
        if (read === CANCEL_LOG_READS || this.closed) {
          this.dispatchECEvent(`The logs of the cancel of request ${id} were not read (${providerMessage(error)})`, ECLog.DEBUG);
          return { orderId, came: CAME_BACK_UNREAD };
        }
      }
      await this.clock.sleep(CHAIN_POLL_SECONDS);
    }
  }

  // { refundWei, creditWei } of the cancel of request `id`, added in block
  // `created` and CANCELED at `block` after its order `orderId` was
  // rejected: the refund its one DORequestCancelled log states, and the
  // amount of the order's LedgerCredited of kind CREDIT_REJECTION in the
  // receipt of the same transaction, null where it holds none. The cancel is
  // the last thing that happens to a request: its log is looked for from
  // `block` down to `created`, in queries of at most LOG_RANGE_BLOCKS
  // blocks, the newest first, up to the first that holds it. NotHeld where
  // none does, and where no receipt is answered: a replica behind answers so.
  async cancelOf(reads, created, block, id, orderId) {
    const pox = this.pox.getContract();
    for (let to = block; to >= created; to -= LOG_RANGE_BLOCKS) {
      const [log] = await pox.queryFilter(pox.filters.DORequestCancelled(id), Math.max(created, to - LOG_RANGE_BLOCKS + 1), to);
      if (!log) continue;
      const receipt = await reads.receipt(log.transactionHash);
      if (!receipt) throw new NotHeld(`no receipt of transaction ${log.transactionHash}`);
      const credit = receiptLogs(pox, receipt).find(({ name, args }) => name === 'LedgerCredited' && Number(args.kind) === CREDIT_REJECTION && Number(args.orderId) === orderId);
      return { refundWei: BigInt(log.args.refundWei), creditWei: credit === undefined ? null : BigInt(credit.args.amount) };
    }
    throw new NotHeld(`no DORequestCancelled of request ${id} in blocks ${created} to ${block}`);
  }

  // Cancels the AVAILABLE request `id` (_cancelDORequest, its effect the
  // request's status CANCELED). Answers what came back of its escrow once
  // cancelled, told (WAS_CANCELLED): CAME_BACK for a cancel its receipt
  // landed, and for one its effect alone did, which the end of the request
  // by its order's node gives too, what canceled reads; null where a node's
  // placement booked it first. After a cancel refused or reverted, or not
  // sent (sends.notSent: a fee above the ceiling, a node's error answer to
  // its gas estimate), the request's status is read at a head, which is not
  // below the block the cancel was refused or mined at (chainReads): one
  // that reads CANCELED is answered as cancelled, with what came back of it
  // (canceled), told (IS_CANCELED); one that reads AVAILABLE after a refusal
  // over its status (STATUS_REFUSED) has the cancel sent again
  // CHAIN_POLL_SECONDS later, CANCEL_ATTEMPTS times in all; one that reads
  // AVAILABLE after a cancel not sent ends with the error of the request and
  // of `orderId`, the order the caller names with it (unsentError,
  // CANCEL_UNSENT, naming the call that cancels the request unless `call` is
  // false); else RequestError with the refusal's reason.
  async cancelAvailable(id, { orderId = null, call = true } = {}) {
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    for (let attempt = 1; ; attempt += 1) {
      let refused;
      try {
        const landed = await this.sender().send({
          what: `The cancel of request ${id}`,
          build: () => callOf(pox, '_cancelDORequest', id),
          effect: async (block) => (await this.requestStatus(reads, block, id)) === REQUEST_CANCELED
        });
        const came = landed.receipt !== null ? CAME_BACK : (await this.canceled(reads, (await this.polled(() => reads.head())).number, id)).came;
        this.dispatchECEvent(WAS_CANCELLED(id, came));
        return came;
      } catch (error) {
        if (!(error instanceof SendRefused || error instanceof SendReverted || notSent(error))) throw error;
        refused = error;
      }
      const head = await this.polled(() => reads.head());
      const status = await this.polled(() => this.requestStatus(reads, head.number, id));
      if (status === REQUEST_BOOKED) return null;
      if (status === REQUEST_CANCELED) {
        const { came } = await this.canceled(reads, head.number, id);
        this.dispatchECEvent(IS_CANCELED(id, came));
        return came;
      }
      if (notSent(refused)) throw unsentError(refused, (message, once) => CANCEL_UNSENT(message, id, call ? once : null), id, orderId);
      if (attempt === CANCEL_ATTEMPTS || !String(refused.reason).includes(STATUS_REFUSED)) {
        throw new RequestError(`The cancel of request ${id} was refused (${refused.reason}).`, id, null, { cause: refused });
      }
      await this.clock.sleep(CHAIN_POLL_SECONDS);
    }
  }

  // Rejects the OPEN order `orderId` of request `requestId` (rejectOrder,
  // its effect settlementOutcome OUTCOME_REJECTED): the data owner's
  // rejection credits nobody and leaves its request AVAILABLE again with its
  // whole escrow. A rejection that is refused is told. Neither end decides
  // what follows: the caller reads the order and its request again, at a
  // head not below the block the rejection was mined or refused at
  // (chainReads). A rejection the wallet's user refuses (SendRefused,
  // byWallet) is thrown: it ends the call, and the order and its request
  // stand as they are. After a rejection not sent (sends.notSent: a fee above
  // the ceiling, a node's error answer to its gas estimate) the order's
  // status, its request's and the order that books it are read at such a
  // head: an OPEN order that books its request ends the call with the error
  // of the two (unsentError, REJECTION_UNSENT); any other standing is told,
  // and the caller goes on as after a rejection that is refused.
  async reject(orderId, requestId) {
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    let refused;
    try {
      await this.sender().send({
        what: `The rejection of order ${orderId}`,
        build: () => callOf(pox, 'rejectOrder', orderId),
        effect: async (block) => Number(await reads.call(block, pox, 'settlementOutcome', orderId)) === OUTCOME_REJECTED
      });
      return;
    } catch (error) {
      if (!(error instanceof SendRefused || error instanceof SendReverted || notSent(error)) || error.byWallet) throw error;
      refused = error;
    }
    if (!notSent(refused)) {
      this.dispatchECEvent(`The rejection of order ${orderId} was refused (${refused.reason}).`);
      return;
    }
    const [block, status, requestStatus, booking] = await this.polled(async () => {
      const { number } = await reads.head();
      return [
        number, Number(await reads.call(number, pox, 'getOrderStatus', orderId)), await this.requestStatus(reads, number, requestId),
        Number((await reads.call(number, pox, 'orderOfDORequest', requestId))[1])
      ];
    });
    if (status === ORDER_OPEN && requestStatus === REQUEST_BOOKED && booking === Number(orderId)) {
      throw unsentError(refused, (message, once) => REJECTION_UNSENT(message, orderId, requestId, once), requestId, Number(orderId));
    }
    this.dispatchECEvent(`The rejection of order ${orderId} was not sent, and at block ${block} it is no OPEN order of request ${requestId}: its status decides.`);
  }

  // The end of attachSession() and attachTask() (`call`, the call that
  // serves another order of the request) over the OPEN order `orderId` of
  // request `requestId`, whose end lies too near to run (tooLate): the order
  // is rejected (reject, which ends the call where the wallet's user refuses
  // it, and where it is not sent and the order stands OPEN).
  // settlementOutcome of the order, the status of its request and the
  // order that books it (orderOfDORequest) are then read at one block, the
  // head read first, which is not below the block the rejection was mined or
  // refused at (chainReads). An outcome other than OUTCOME_REJECTED is an
  // order that is not rejected: nothing is cancelled and null is answered
  // CHAIN_POLL_SECONDS later, so that its status decides; OUTCOME_REJECTED is
  // a rejection that stands, whoever sent it. The request is then cancelled
  // where it is AVAILABLE (cancelAvailable), and not where it is CANCELED:
  // NoNodeError (TOO_NEAR_CANCELLED, with what came back of its escrow).
  // Where it is BOOKED at that block, or a node's placement booked it before
  // the cancel (the three are read again), RequestError (TOO_NEAR_BOOKED)
  // naming the order that books it. A rejected order books no request: an
  // answer that names it is a replica's behind, and is asked again. A cancel
  // that is not sent, for the fee ceiling or the node's answer to its
  // estimate, ends the call with cancelAvailable's error, naming the request
  // and the order rejected.
  async rejectedTooNear(reads, orderId, requestId, call) {
    const pox = this.pox.getContract();
    await this.reject(orderId, requestId);
    for (;;) {
      const [block, outcome, status, placed] = await this.polled(async () => {
        const { number } = await reads.head();
        const read = [
          number, Number(await reads.call(number, pox, 'settlementOutcome', orderId)), await this.requestStatus(reads, number, requestId),
          Number((await reads.call(number, pox, 'orderOfDORequest', requestId))[1])
        ];
        if (read[1] === OUTCOME_REJECTED && read[2] === REQUEST_BOOKED && read[3] === Number(orderId)) {
          throw new NotHeld(`request ${requestId} is booked by its rejected order ${orderId} at block ${number}`);
        }
        return read;
      });
      if (outcome !== OUTCOME_REJECTED) {
        await this.clock.sleep(CHAIN_POLL_SECONDS);
        return null;
      }
      if (status === REQUEST_BOOKED) return new RequestError(TOO_NEAR_BOOKED(orderId, requestId, placed, call), requestId, orderId);
      const came = status === REQUEST_CANCELED ? (await this.canceled(reads, block, requestId)).came : await this.cancelAvailable(requestId, { orderId });
      if (came !== null) return new NoNodeError(TOO_NEAR_CANCELLED(orderId, requestId, came), requestId, orderId);
    }
  }

  // The RequestError of request `requestId` (of order `orderId`, null where
  // the call was given the request) whose keys the key store does not give:
  // KEYS_NOT_HELD, naming the call that serves its order by the status read
  // at `block`: KEYS_CANCEL for a request AVAILABLE or whose order is OPEN,
  // KEYS_TERMINATE for an order PROCESSING, nothing for an order that has
  // ended and for a request canceled.
  async keysNotHeld(reads, block, requestId, orderId) {
    const pox = this.pox.getContract();
    const instead = await this.polled(async () => {
      let order = orderId;
      if (order === null) {
        const status = await this.requestStatus(reads, block, requestId);
        if (status === REQUEST_AVAILABLE) return KEYS_CANCEL(requestId);
        if (status !== REQUEST_BOOKED) return '';
        order = Number((await reads.call(block, pox, 'orderOfDORequest', requestId))[1]);
      }
      const status = Number(await reads.call(block, pox, 'getOrderStatus', order));
      if (status === ORDER_OPEN) return KEYS_CANCEL(requestId);
      if (status === ORDER_PROCESSING) return KEYS_TERMINATE(order);
      return '';
    }, reads);
    return new RequestError(KEYS_NOT_HELD(requestId, openResultKeyStore().location(), instead), requestId, orderId);
  }

  // Approves the OPEN order of `record` (_approveOrder, its effect
  // orderApprovedAt not 0). An approval refused or reverted (SendRefused,
  // SendReverted) is told and decides nothing, and one the fee ceiling
  // refuses (FeeCeilingError) is told: the caller reads the order again
  // CHAIN_POLL_SECONDS later and, while its end lies far enough ahead, tries
  // again, so a ceiling raised meanwhile holds from the next try. An approval
  // the wallet's user refuses (SendRefused, byWallet) is asked for once: the
  // order's status is then read at a head, and an OPEN order ends the call
  // with a RequestError of the order and its request (APPROVAL_REFUSED), the
  // refusal its cause; of any other its status decides, as after every
  // refusal.
  async approve(record) {
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    const { orderId, doRequestId: id } = record;
    try {
      await this.sender().send({
        what: `The approval of order ${orderId}`,
        build: () => callOf(pox, '_approveOrder', orderId),
        effect: async (block) => Number(await reads.call(block, pox, 'orderApprovedAt', orderId)) !== 0
      });
      return;
    } catch (refused) {
      if (refused.byWallet) {
        const status = Number(await this.polled(async () => reads.call((await reads.head()).number, pox, 'getOrderStatus', orderId)));
        if (status === ORDER_OPEN) {
          throw new RequestError(APPROVAL_REFUSED(refused.message, orderId, id, record.session ? 'attachSession' : 'attachTask'), id, orderId, { cause: refused });
        }
      }
      if (refused instanceof SendRefused || refused instanceof SendReverted) {
        this.dispatchECEvent(`The approval of order ${orderId} was refused (${refused.reason}); its status decides.`);
      } else if (refused instanceof FeeCeilingError) {
        this.dispatchECEvent(`The approval of order ${orderId} was not sent: ${refused.message} It is tried again in ${CHAIN_POLL_SECONDS} s while the order's end lies far enough ahead.`, ECLog.WARNING);
      } else {
        throw refused;
      }
    }
    await this.clock.sleep(CHAIN_POLL_SECONDS);
  }

  // The approval of the order a node placed. Its status and orderApprovedAt
  // are read at one block, the head read first: PROCESSING, or neither OPEN
  // nor PROCESSING with an approval time, is an approved order (`Order
  // <order> is approved.` told), whose end is read next. Neither OPEN nor
  // PROCESSING with no approval time is read by its settlementOutcome and
  // its request's status at that block: OUTCOME_REJECTED, whoever rejected
  // it, has the wait for a node go on (waitForOrder) from that time where
  // the request stands, and ends the run as a cancelled request's where it
  // is CANCELED: NoNodeError (UNAPPROVED_CANCELED, with what came back of
  // its escrow), nothing sent. A node's rejection from the order's placement
  // plus its start time-out on leaves the request CANCELED where it was
  // credited, and AVAILABLE where its credit is 0. Any other outcome ends
  // the run with a RequestError of the request (ENDED_BEFORE_APPROVAL),
  // whose order takes no other. A pinned request's order is born approved:
  // its status is waited for. Any other order, OPEN at one block, is
  // approved (approve, which ends the call where the wallet's user refuses
  // it) while its end, orderPlacedAt plus the request's duration, lies at
  // least its start time-out (orderDeclared's third value) and
  // APPROVAL_MARGIN_SECONDS ahead of the block's time; otherwise it is
  // rejected (reject, which ends the call where the wallet's user refuses
  // it, and where it is not sent and the order stands OPEN), and the wait
  // for a node goes on (waitForOrder) from that time, which ends where the
  // request is CANCELED. Before the approval, the rejection and the end of a
  // request CANCELED the request is held to this run's challenge
  // (heldToRequest): where its id names another request, the wait goes on
  // for the request found again. Where the wait for a node answers the order
  // just read again, the next read is CHAIN_POLL_SECONDS later. Answers
  // { block, status } of the read at which the order is approved.
  async approveTask(record) {
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    // The wait for a node from `since` (waitForOrder), and a pause where it
    // answers the order `ended` again.
    const waitAgain = async (since, ended) => {
      await this.waitForOrder(record, since);
      if (record.orderId === ended) await this.clock.sleep(CHAIN_POLL_SECONDS);
    };
    for (;;) {
      const head = await this.polled(() => reads.head());
      const { orderId } = record;
      const [status, approvedAt] = await this.polled(async () => [
        Number(await reads.call(head.number, pox, 'getOrderStatus', orderId)),
        Number(await reads.call(head.number, pox, 'orderApprovedAt', orderId))
      ]);
      if (status === ORDER_PROCESSING || (status !== ORDER_OPEN && approvedAt !== 0)) {
        this.dispatchECEvent(`Order ${orderId} is approved.`);
        return { block: head.number, status };
      }
      if (status !== ORDER_OPEN) {
        const requestId = record.doRequestId;
        const [outcome, requestStatus] = await this.polled(async () => [
          Number(await reads.call(head.number, pox, 'settlementOutcome', orderId)),
          await this.requestStatus(reads, head.number, requestId)
        ]);
        if (outcome !== OUTCOME_REJECTED) throw this.requestFailed(record, ENDED_BEFORE_APPROVAL(orderId, outcome), `settlement(${orderId}) reads what was decided of it`);
        if (requestStatus === REQUEST_CANCELED) {
          if (!(await this.heldToRequest(record, reads, head.number))) {
            await this.waitForOrder(record);
            continue;
          }
          const { came } = await this.canceled(reads, head.number, requestId);
          throw new NoNodeError(UNAPPROVED_CANCELED(orderId, requestId, came), requestId, orderId);
        }
        this.dispatchECEvent(`Order ${orderId} ended unapproved; the request waits for another node.`);
        await waitAgain(head.timestamp, orderId);
        continue;
      }
      if (record.requestedNode) {
        await this.clock.sleep(CHAIN_POLL_SECONDS);
        continue;
      }
      if (!(await this.heldToRequest(record, reads, head.number))) {
        await this.waitForOrder(record);
        continue;
      }
      const [placed, declared, stamp] = await this.polled(async () => [
        Number(await reads.call(head.number, pox, 'orderPlacedAt', orderId)),
        await reads.call(head.number, pox, 'orderDeclared', orderId),
        await reads.call(head.number, pox, 'getDORequestStamp', record.doRequestId)
      ]);
      const startTimeout = Number(declared[2]);
      const end = placed + Number(stamp[4]);
      if (end >= head.timestamp + startTimeout + APPROVAL_MARGIN_SECONDS) {
        await this.approve(record);
        continue;
      }
      this.dispatchECEvent(`Order ${orderId} ends at ${end}, too near to run its start time-out of ${startTimeout} s: it is rejected, and the request waits for another node.`, ECLog.WARNING);
      await this.reject(orderId, record.doRequestId);
      await waitAgain(head.timestamp, orderId);
    }
  }

  // Cancels request `id` of this wallet, whose escrow returns to its balance
  // inside the PoX: an AVAILABLE request is cancelled; one BOOKED by an OPEN
  // order has the order rejected and is then cancelled, again where a node
  // placed in between, CANCEL_ATTEMPTS times at most; an order that reads
  // OPEN after its rejection, which no node took, is rejected again
  // CHAIN_POLL_SECONDS after that read. After the last of the rejections the
  // request is read once more: it is cancelled where it is AVAILABLE, and no
  // further order is rejected. True once cancelled, or where it is
  // CANCELED already, by its order's node's rejection as by a cancel: no
  // cancel is sent then, and what came back of its escrow is told (canceled,
  // IS_CANCELED). RequestError for a request whose order is running
  // (terminateOrder ends it, not this call) or has ended, and after
  // CANCEL_ATTEMPTS placements; the SendRefused, byWallet, of a rejection
  // the wallet's user refuses; where a send is not made, for the fee ceiling
  // or the node's answer to its estimate, reject's error of an order that
  // stands OPEN, naming the request and that order, and cancelAvailable's of
  // a request that stands AVAILABLE, naming it and the order this call
  // rejected; chainReads.ReadReverted, the PoX's reason, for an id the PoX
  // does not hold. Nothing is sent where the request's state refuses.
  async cancelRequest(id) {
    await this.resolveNetworkContext();
    this.pox.requireDeployment();
    const pox = this.pox.getContract();
    const reads = this.chainReads();
    let rejected = null;
    for (let attempt = 0; attempt <= CANCEL_ATTEMPTS; attempt += 1) {
      const head = await this.polled(() => reads.head());
      const status = await this.polled(() => this.requestStatus(reads, head.number, id), reads);
      if (status === REQUEST_CANCELED) {
        this.dispatchECEvent(IS_CANCELED(id, (await this.canceled(reads, head.number, id)).came));
        return true;
      }
      if (status === REQUEST_AVAILABLE) {
        if (await this.cancelAvailable(id, { orderId: rejected, call: false }) !== null) return true;
        continue;
      }
      const [, ordered] = await this.polled(() => reads.call(head.number, pox, 'orderOfDORequest', id), reads);
      const orderId = Number(ordered);
      const orderStatus = Number(await this.polled(() => reads.call(head.number, pox, 'getOrderStatus', orderId), reads));
      if (orderStatus === ORDER_OPEN) {
        if (attempt < CANCEL_ATTEMPTS) {
          if (orderId === rejected) await this.clock.sleep(CHAIN_POLL_SECONDS);
          await this.reject(orderId, id);
          rejected = orderId;
        }
        continue;
      }
      if (orderStatus === ORDER_PROCESSING) {
        throw new RequestError(`Request ${id}'s order ${orderId} is running: terminateOrder(${orderId}) ends it, cancelRequest does not.`, Number(id), orderId);
      }
      throw new RequestError(`Request ${id}'s order ${orderId} has ended (status ${orderStatus}): the request is not cancelled.`, Number(id), orderId);
    }
    throw new RequestError(`Request ${id} was booked by a node each of ${CANCEL_ATTEMPTS} times it was to be cancelled: cancelRequest again.`, Number(id), null);
  }

  // The PoX's contract and reads of a call outside a run, the network
  // resolved and its deployment required.
  async poxReads() {
    await this.resolveNetworkContext();
    this.pox.requireDeployment();
    return [this.pox.getContract(), this.chainReads()];
  }

  // Terminates order `orderId` of this wallet while it is PROCESSING
  // (terminateOrder, its effect orderTerminatedAt not 0): its result counts
  // the hours served, at least one once it started (TERMINATED). True once
  // terminated, or where it is already. RequestError for an order of another
  // wallet or one not PROCESSING, and for a refusal; chainReads.ReadReverted,
  // the PoX's reason, for an order it does not hold. Nothing is sent where
  // the order refuses.
  async terminateOrder(orderId) {
    const [pox, reads] = await this.poxReads();
    const wallet = await this.pox.getSigner().getAddress();
    const head = await this.polled(() => reads.head());
    const [order, status, terminated] = await this.polled(async () => [
      await reads.call(head.number, pox, '_getOrder', orderId),
      Number(await reads.call(head.number, pox, 'getOrderStatus', orderId)),
      Number(await reads.call(head.number, pox, 'orderTerminatedAt', orderId))
    ], reads);
    const requestId = Number(order[2]);
    if (String(order[0]).toLowerCase() !== wallet.toLowerCase()) throw new RequestError(`Order ${orderId} is not of this wallet: nothing was sent.`, requestId, Number(orderId));
    if (terminated) return true;
    if (status !== ORDER_PROCESSING) throw new RequestError(`Order ${orderId} is not running (status ${status}): nothing was sent.`, requestId, Number(orderId));
    try {
      await this.sender().send({
        what: `The termination of order ${orderId}`,
        build: () => callOf(pox, 'terminateOrder', orderId),
        effect: async (block) => Number(await reads.call(block, pox, 'orderTerminatedAt', orderId)) !== 0
      });
    } catch (refused) {
      if (!(refused instanceof SendRefused || refused instanceof SendReverted)) throw refused;
      throw new RequestError(`The termination of order ${orderId} was refused (${refused.reason}).`, requestId, Number(orderId), { cause: refused });
    }
    this.dispatchECEvent(TERMINATED(orderId), ECLog.WARNING);
    return true;
  }

  // What was decided of order `orderId`, read at one block, nothing sent:
  // the reader's settlementOf ({ hoursBilled, workWei, feesWei,
  // chainPaidWei, refundWei, outcome }: 0 not judged yet, 1 validated, 2
  // invalidated, 3 expired, 4 rejected, 5 reclaimed; outcomeName its name)
  // and the PoX's verdictOf (verdictWord, the low 24 bits of the verdict's
  // word, and judgedAt, its time; 0 and 0 for none). For an order no verdict
  // has judged (outcome 0) hoursBilled is what a verdict that pays the order
  // with no bound would bill on the record as it stands. A session's spot
  // order that holds no termination answers its duration, the booked hours,
  // until its session holds a close row or the order a result, and from then
  // on the hours from its placement to the latest of the close row's time,
  // its last output row's and its result's, rounded up, one at least and the
  // duration at most, so that each output row that lands after the close
  // row, and then the result, moves the answer; a session with no close row
  // answers its duration until its result lands and the hours to its result
  // from then on; an order that ended before its session's start answers 0,
  // and a terminated one the hours to its termination (IPoxReader
  // settlementOf). A rejected order (outcome 4) answers zeros whoever
  // rejected it: what its node's rejection credited the node and refunded
  // stands in no view, and cancelRequest of its request tells it from the
  // logs (canceled). The figures in wei are bigints. The order is read first
  // (_getOrder) at the same block: an id the PoX does not hold ends the call
  // with chainReads.ReadReverted, the PoX's reason.
  async settlement(orderId) {
    const [pox, reads] = await this.poxReads();
    const head = await this.polled(() => reads.head());
    const [[hours, work, fees, chainPaid, refund, outcome], [word, judgedAt]] = await this.polled(async () => {
      await reads.call(head.number, pox, '_getOrder', orderId);
      const reader = this.pox.at(await reads.call(head.number, pox, 'readerAddress'), READER_ABI);
      return [
        [...(await reads.call(head.number, reader, 'settlementOf', orderId))],
        [...(await reads.call(head.number, pox, 'verdictOf', orderId))]
      ];
    }, reads);
    return {
      orderId: Number(orderId),
      hoursBilled: Number(hours),
      workWei: BigInt(work),
      feesWei: BigInt(fees),
      chainPaidWei: BigInt(chainPaid),
      refundWei: BigInt(refund),
      outcome: Number(outcome),
      outcomeName: OUTCOMES[Number(outcome)] || String(outcome),
      verdictWord: Number(word),
      judgedAt: Number(judgedAt)
    };
  }

  // The wallet's balance inside the PoX (balanceOfLedger), in wei (a
  // bigint), at the head: what refunds and cancels credit and the next
  // request draws on first.
  async ledgerBalance() {
    const [pox, reads] = await this.poxReads();
    const wallet = await this.pox.getSigner().getAddress();
    return BigInt(await this.polled(async () => reads.call((await reads.head()).number, pox, 'balanceOfLedger', wallet)));
  }

  // Takes `amountWei` of the wallet's balance inside the PoX out to the
  // wallet (withdraw), all of it where none is given; the amount withdrawn
  // (a bigint), 0 with nothing sent for a balance of 0. TypeError for an
  // amount of another form and RangeError for one above the balance, before
  // anything is sent; a withdrawal judged lost is not sent again
  // (sends.SendRefused).
  async withdraw(amountWei = null) {
    const whole = typeof amountWei === 'bigint' || Number.isSafeInteger(amountWei);
    if (amountWei !== null && amountWei !== undefined && (!whole || BigInt(amountWei) < 1n)) {
      throw new TypeError(`amountWei is a whole number of wei of 1 or more, not ${typeof amountWei === 'string' ? JSON.stringify(amountWei) : String(amountWei)}`);
    }
    const [pox, reads] = await this.poxReads();
    const wallet = await this.pox.getSigner().getAddress();
    const balance = await this.ledgerBalance();
    const amount = amountWei === null || amountWei === undefined ? balance : BigInt(amountWei);
    if (amount > balance) throw new RangeError(`The balance inside the PoX holds ${balance} wei, less than ${amount}: nothing was sent.`);
    if (amount === 0n) return 0n;
    await this.sender().send({
      what: `The withdrawal of ${amount} wei`,
      build: () => callOf(pox, 'withdraw', amount),
      effect: async (block) => BigInt(await reads.call(block, pox, 'balanceOfLedger', wallet)) <= balance - amount,
      again: false
    });
    this.dispatchECEvent(`${amount} wei of the balance inside the PoX are withdrawn to ${wallet}.`, ECLog.INFO);
    return amount;
  }

  // Takes back the whole escrow of order `orderId`, CLOSED with a result no
  // verdict judged within the end terms' judgingSeconds (reclaim, by anyone,
  // its effect settlementOutcome OUTCOME_RECLAIMED); waits while the
  // approvals contract holds a sealed verdict of it, which then decides. The
  // order's settlement once it is reclaimed or judged. RequestError for an
  // order not CLOSED with no outcome, where the end terms set no judging
  // time-out, and before its time, naming it; nothing is sent then.
  async reclaim(orderId) {
    const [pox, reads] = await this.poxReads();
    const record = { ...this.newRecord(), orderId: Number(orderId), poxContract: this.pox };
    let told = false;
    for (;;) {
      const head = await this.polled(() => reads.head());
      const [status, outcome, [resultAt], endTerms, held] = await this.polled(async () => [
        Number(await reads.call(head.number, pox, 'getOrderStatus', orderId)),
        Number(await reads.call(head.number, pox, 'settlementOutcome', orderId)),
        [...(await reads.call(head.number, pox, 'orderResultAt', orderId))].map(Number),
        await reads.call(head.number, pox, 'endTerms'),
        await this.verdictHeld(reads, head.number, record)
      ], reads);
      if (outcome !== 0 && told) return this.settlement(orderId);
      if (status !== ORDER_CLOSED || outcome !== 0) {
        throw new RequestError(`Order ${orderId} is not closed with a result no verdict judged (status ${status}, outcome ${outcome}): nothing was sent.`, null, Number(orderId));
      }
      const judging = Number(endTerms[2]);
      if (judging === 0) throw new RequestError('The end terms of this PoX set no judging time-out: no order is reclaimed. Nothing was sent.', null, Number(orderId));
      const opens = resultAt + judging;
      if (head.timestamp < opens) {
        throw new RequestError(`Order ${orderId} is reclaimable from ${opens}, its result's time and the judging time-out of ${judging} s, ${opens - head.timestamp} s from now: nothing was sent.`, null, Number(orderId));
      }
      if (held) {
        if (!told) {
          told = true;
          this.dispatchECEvent(`Order ${orderId}: ${VERDICT_HELD}`, ECLog.INFO);
        }
        await this.clock.sleep(CHAIN_POLL_SECONDS);
        continue;
      }
      try {
        await this.sender().send({
          what: `The reclaim of order ${orderId}`,
          build: () => callOf(pox, 'reclaim', orderId),
          effect: async (block) => Number(await reads.call(block, pox, 'settlementOutcome', orderId)) === OUTCOME_RECLAIMED
        });
      } catch (refused) {
        if (!(refused instanceof SendRefused || refused instanceof SendReverted)) throw refused;
        this.dispatchECEvent(`The reclaim of order ${orderId} was refused (${refused.reason}); the order is read again.`, ECLog.INFO);
        told = true;
        await this.clock.sleep(CHAIN_POLL_SECONDS);
        continue;
      }
      return this.settlement(orderId);
    }
  }

  // Goes on with a task of this wallet from where its request stands, and
  // never sends the task again: the runner does not hold its code.
  // attachTask(orderId) of an order, attachTask({ request: id }) of a
  // request without one. Before anything is approved, read at one block: the
  // request's strings (DORequestData in its createdBlock); the keys the key
  // ring gives under field 4 of its metadata1 (else RequestError,
  // KEYS_NOT_HELD, naming the call that serves its order: keysNotHeld); each
  // CID its strings name served by the storage, the first bytes read
  // (ipfs.Storage.serves; else RequestError, FILE_NOT_SERVED). Then: a
  // request AVAILABLE waits for a node (waitForOrder); an OPEN order is
  // approved (approveTask; RequestError, APPROVAL_REFUSED, where the wallet's
  // user refuses the approval), or, where its end lies too near to run
  // (APPROVAL_MARGIN_SECONDS past its start time-out), rejected and its
  // request cancelled (rejectedTooNear: NoNodeError, TOO_NEAR_CANCELLED;
  // RequestError, TOO_NEAR_BOOKED, where a node's order booked the request
  // before the cancel; where the rejection does not stand, approveTask as
  // for any order; the SendRefused, byWallet, of a rejection the wallet's
  // user refuses, nothing cancelled; where the rejection or the cancel is not
  // sent, for the fee ceiling or the node's answer to its estimate, the
  // error of reject or of cancelAvailable, which names the request and says
  // what stands); a PROCESSING or ended order's result is read
  // (getResultFromOrder), and answered. The call is the runner's run in
  // progress, as a run() is. TypeError for a target of another form; an
  // Error for an order or a request of another wallet; RequestError for a
  // request CANCELED already (IS_CANCELED, with what came back of its
  // escrow); chainReads.ReadReverted, the PoX's reason, for an id it does
  // not hold. An error once the run has begun leaves the runner's status
  // ECStatus.ERROR and is dispatched once (handleError), and is thrown as it
  // is.
  async attachTask(target) {
    const byRequest = target !== null && typeof target === 'object';
    const id = byRequest ? target.request : target;
    if (!Number.isSafeInteger(id) || id < 0 || (byRequest && Object.keys(target).join() !== 'request')) {
      throw new TypeError(`attachTask takes an order id, or { request: <request id> }, not ${JSON.stringify(target)}`);
    }
    if (this.localMode) throw new Error('attachTask is not available in LOCAL mode');
    const previous = this._runQueue || Promise.resolve();
    let release;
    this._runQueue = new Promise((r) => { release = r; });
    await previous.catch(() => {});
    this._runInFlight = true;
    try {
      this.beginRun();
      return await this.attached(byRequest ? null : id, byRequest ? id : null);
    } catch (error) {
      return this.handleError(error);
    } finally {
      this._runInFlight = false;
      release();
    }
  }

  // attachTask's work in the run it holds.
  async attached(orderId, requestId) {
    const [pox, reads] = await this.poxReads();
    const wallet = await this.pox.getSigner().getAddress();
    const head = await this.polled(() => reads.head());
    let id = requestId;
    let owner;
    if (orderId !== null) {
      const order = await this.polled(() => reads.call(head.number, pox, '_getOrder', orderId), reads);
      id = Number(order[2]);
      owner = String(order[0]);
    } else {
      owner = String((await this.polled(() => reads.call(head.number, pox, '_getDORequest', id), reads))[0]);
    }
    if (owner.toLowerCase() !== wallet.toLowerCase()) throw new Error(`Request ${id} is not of this wallet (${wallet}).`);
    const strings = await this.polled(() => requestStrings(reads, pox, id, head.number), reads);
    const fields = String(strings[0]).split(':');
    const record = this.newRecord({ secureLock: null, trustedZone: fields[2] || null });
    await this.requestBinding(record);
    await this.verifyProtocol(record);
    record.secureLock.imageHash = fields[1] || null;
    record.challenge = { line: null, cid: challengeOf(strings[0]), digest: null };
    record.doRequestId = id;
    record.orderId = orderId;
    const storage = record.storage || new ipfsClient.Storage(this.clock);
    const keys = record.challenge.cid ? await this.foundKeys(record) : null;
    if (!keys) throw await this.keysNotHeld(reads, head.number, id, orderId);
    [record.clientChallenge, record.seed] = [keys.clientChallenge, keys.seed];
    const files = [record.challenge.cid, ...strings.slice(1, 3).map((text) => String(text).split(':')[1]).filter(Boolean)];
    for (const cid of files) {
      if (!(await storage.serves(cid, ipfsClient.ETHERNITY_GATEWAY))) throw new RequestError(FILE_NOT_SERVED(cid, id), id, orderId);
    }
    this.holdRequest(id);
    try {
      const status = await this.polled(() => this.requestStatus(reads, head.number, id), reads);
      if (status === REQUEST_CANCELED) throw new RequestError(IS_CANCELED(id, (await this.canceled(reads, head.number, id)).came), id, orderId);
      const [booked, bookedId] = await this.polled(() => reads.call(head.number, pox, 'orderOfDORequest', id), reads);
      if (!booked) await this.waitForOrder(record);
      else await this.takeOrder(record, Number(bookedId), head.number);
      const now = await this.polled(() => reads.head());
      const orderStatus = Number(await this.polled(() => reads.call(now.number, pox, 'getOrderStatus', record.orderId), reads));
      if (orderStatus === ORDER_OPEN) {
        if (await this.tooLate(reads, record)) {
          const ended = await this.rejectedTooNear(reads, record.orderId, id, 'attachTask');
          if (ended !== null) throw ended;
        }
        await this.approveTask(record);
      }
      return await this.getResultFromOrder(record);
    } finally {
      this.releaseRequests();
    }
  }

  // Whether the OPEN order of `record`'s end, orderPlacedAt plus its
  // request's seconds, lies less than its start time-out and
  // APPROVAL_MARGIN_SECONDS ahead of the head's time (approveTask).
  async tooLate(reads, record) {
    const pox = record.poxContract.getContract();
    const head = await this.polled(() => reads.head());
    const [placed, declared, stamp] = await this.polled(async () => [
      Number(await reads.call(head.number, pox, 'orderPlacedAt', record.orderId)),
      await reads.call(head.number, pox, 'orderDeclared', record.orderId),
      await reads.call(head.number, pox, 'getDORequestStamp', record.doRequestId)
    ]);
    return placed + Number(stamp[4]) < head.timestamp + Number(declared[2]) + APPROVAL_MARGIN_SECONDS;
  }

  // This wallet's requests added in the last `hours` of chain time, by
  // default the longest order (params().maxOrderHours) and
  // LIST_REQUESTS_EXTRA_HOURS, read at one block B, the head read first,
  // and nothing sent. The ids: the wallet's _addDORequestEV logs from the
  // first block at or past the start time (requestTerms.blockAtTime) to the
  // network's reading depth below B, in queries of at most LOG_RANGE_BLOCKS
  // blocks (requestTerms.addedBy), and, of the requests added above that
  // depth (from the count at that block to the count at B), those whose
  // owner at B is the wallet and whose createdAt is at or past the start
  // time. A replica that answers a log query empty leaves out the requests
  // below that depth. An entry for each, in the order of the ids, read at B:
  // doRequestId; status (getDORequestStamp's: requestTerms.REQUEST_AVAILABLE,
  // REQUEST_BOOKED, REQUEST_CANCELED); escrowWei (escrowOf); orderId, the
  // last order placed on it (lastOrder: a request keeps a rejected order
  // until the next is placed), else null; orderStatus (getOrderStatus) and
  // outcome (settlementOutcome) of that order, null without one: a request
  // its data owner cancelled after its order's rejection and one its order's
  // node ended by the rejection answer alike, CANCELED with no escrow, the
  // order CANCELED with the outcome OUTCOME_REJECTED (cancelRequest tells
  // which, canceled); session, whether metadata3 of the request's
  // DORequestData, read in its createdBlock, names a session; keysHeld,
  // whether the key store gives the keys of the challenge field 4 of its
  // metadata1 names (the wallet's signature is asked for a sealed entry).
  // TypeError for `hours` that is no whole number of 1 or more, before any
  // read; a read that fails throws its error.
  async listRequests({ hours } = {}) {
    if (hours !== undefined && hours !== null && (!Number.isInteger(hours) || hours < 1)) {
      throw new TypeError(`hours is a whole number of 1 or more, not ${typeof hours === 'string' ? JSON.stringify(hours) : String(hours)}`);
    }
    await this.resolveNetworkContext();
    this.pox.requireDeployment();
    const pox = this.pox.getContract();
    const wallet = await this.pox.getSigner().getAddress();
    const reads = this.chainReads();
    const head = await reads.head();
    const block = head.number;
    let span = hours;
    if (span === undefined || span === null) {
      const pricing = this.pox.at(await reads.call(block, pox, 'pricingAddress'), PRICING_ABI);
      span = Number((await reads.call(block, pricing, 'params'))[PARAM_MAX_ORDER_HOURS]) + LIST_REQUESTS_EXTRA_HOURS;
    }
    const since = head.timestamp - span * 3600;
    const depth = this.entry.readingDepth;
    const settled = Math.min(block, depth === 'finalized' ? await reads.judged(depth) : Math.max(0, block - Number(depth)));
    const start = await blockAtTime(reads, since, head);
    const ids = start <= settled ? await addedBy(pox, wallet, start, settled, LOG_RANGE_BLOCKS) : [];
    const first = Number(await reads.call(settled, pox, '_getDORequestsCount'));
    const count = Number(await reads.call(block, pox, '_getDORequestsCount'));
    for (let id = first; id < count; id += 1) {
      if (String((await reads.call(block, pox, '_getDORequest', id))[0]).toLowerCase() !== wallet.toLowerCase()) continue;
      if (Number((await reads.call(block, pox, 'getDORequestStamp', id))[6]) >= since) ids.push(id);
    }
    const entries = [];
    for (const id of [...new Set(ids)].sort((a, b) => a - b)) entries.push(await this.requestEntry(reads, id, block));
    return entries;
  }

  // listRequests' entry of request `id`, read at `block`.
  async requestEntry(reads, id, block) {
    const pox = this.pox.getContract();
    const status = await this.requestStatus(reads, block, id);
    const escrowWei = BigInt(await reads.call(block, pox, 'escrowOf', id));
    const orderId = await this.lastOrder(reads, block, id);
    let orderStatus = null;
    let outcome = null;
    if (orderId !== null) {
      orderStatus = Number(await reads.call(block, pox, 'getOrderStatus', orderId));
      outcome = Number(await reads.call(block, pox, 'settlementOutcome', orderId));
    }
    const [metadata1, , metadata3] = await reads.at(block, (number) => requestStrings(reads, pox, id, number));
    return {
      doRequestId: id, status, escrowWei, orderId, orderStatus, outcome,
      session: readSuitePrefix(String(metadata3 || '')).session,
      keysHeld: await this.keysHeld(challengeOf(metadata1))
    };
  }

  // Whether the key store gives the keys kept under `challengeCid`.
  async keysHeld(challengeCid) {
    if (!challengeCid) return false;
    try {
      return (await (await this.keyRing()).find(challengeCid)) !== null;
    } catch (error) {
      if (error instanceof ResultKeyStoreError) return false;
      throw error;
    }
  }

  // The end of the order of `record` and its result (orderResult), kept as
  // the runner's last result: getResult() the string view,
  // getStructuredResult() the typed view with the result's members,
  // getResultTaskCode() its code. Where the end's row says the task is sent
  // again (resultReport) and the run sends it again (sendsAgain), nothing is
  // kept and an error whose `sendAgain` is true and whose text is the end's
  // (resultTold) is thrown: processTask sends the task again as a new
  // request. Where it is not sent again for the order's termination, the run
  // ends as its data owner's termination (terminatedEnd). The run then ends
  // (finish) with one event, the last of the run, named by the end's status:
  // its message the end's sentence, a space and MONEY_BACK; the log holds
  // the two as two lines, the sentence at its level and MONEY_BACK at
  // WARNING.
  async getOrderResult(record) {
    this.progress = ECEvent.IN_PROGRESS;
    this.dispatchECEvent(`Order ${record.orderId} of node ${record.node} is processing.`);
    const read = await this.orderResult(record, null, (answer, end) => this.sendsAgain(record, answer, end));
    if (read === null) throw this.requestFailed(record, `The keys of order ${record.orderId}'s request are not held: its result is not read.`, `attachTask(${record.orderId}) reads it where they are`);
    const { answer, view, end } = read;
    if (read.again) throw Object.assign(new RequestError(answer.resultTold, record.doRequestId, record.orderId), { sendAgain: true });
    const terminated = answer.report !== null && answer.report.sentAgain && end.terminatedAt !== 0;
    this.result = this._applyEnvelope(view);
    this.structuredResult = { ...this.structuredResult, ...resultMembers(answer) };
    this.resultTaskCode = answer.resultTaskCodeInt;
    this.resultTaskCodeName = answer.resultTaskCode;
    const [sentence, level] = await this.finish(answer, record, terminated);
    this.dispatchECEvent(`${sentence} ${MONEY_BACK}`, level, [[sentence, level], [MONEY_BACK, ECLog.WARNING]]);
  }

  // Whether a run sends the task of the order of `record` again, whose end
  // `answer` (orderResult's, its code, `ended` and `outcome` among it) read
  // at `end` (orderEnd's) has a row that sends it again: not where the order
  // holds a termination at the head its end was read at (orderTerminatedAt
  // above 0: TERMINATED_KEPT told), where its session holds an output row
  // (SAVES_STAND), nor where the request's files are above the validators'
  // bound and the end is a 45 or a 46, whatever row field 20 gives, or an
  // expiry of an order that never started (largeFilesFault:
  // LARGE_FILES_KEPT), each told at WARNING; otherwise where the order's
  // request serves it no more (servedNoMore).
  async sendsAgain(record, answer, end) {
    if (end.terminatedAt !== 0) {
      this.dispatchECEvent(TERMINATED_KEPT(record.orderId), ECLog.WARNING);
      return false;
    }
    const [servedNoMore, holdsRows] = await this.servedNoMore(record);
    if (holdsRows) {
      this.dispatchECEvent(SAVES_STAND, ECLog.WARNING);
      return false;
    }
    if (record.largeFiles && largeFilesFault(answer, end)) {
      this.dispatchECEvent(LARGE_FILES_KEPT, ECLog.WARNING);
      return false;
    }
    return servedNoMore;
  }

  // The end of a run of the result `answer` of the order of `record`, as
  // [its sentence, its log level]: SUCCESS where every test of its stored
  // result stands and its code is 0; else ERROR, the result kept, with
  // getLastError() the sentence of its end: an order that ended without a
  // result, a stored result that fails a test, a task its data owner
  // terminated (the row terminated, task code 43, and an end whose row sends
  // the task again of an order terminated, `terminated`: terminatedEnd), or
  // the task's own failure (an exception in the dApp, a checksum mismatch,
  // ...), whose result holds the enclave's error report. The status is set
  // once the sentence is made: an event the reads of the sentence tell is
  // named by the status of the run in progress.
  async finish(answer, record, terminated = false) {
    const sentence = answer.success ? null : await this.failedEnd(answer, record, terminated);
    this.progress = ECEvent.FINISHED;
    if (sentence === null) {
      this.status = ECStatus.SUCCESS;
      return ['Task completed successfully.', ECLog.INFO];
    }
    this.status = ECStatus.ERROR;
    this.lastError = sentence;
    return [sentence, ECLog.ERROR];
  }

  // The sentence of the end of a run of the result `answer` of the order of
  // `record` that is no success (finish), `terminated` as finish takes it.
  async failedEnd(answer, record, terminated) {
    if (terminated) return this.terminatedEnd(record);
    if (answer.ended !== undefined) return `Order ${answer.orderId} ended without a result: ${answer.ended}.`;
    if (answer.resultReading !== null) {
      return `The stored result of order ${answer.orderId} fails its test ${answer.resultReading}: ${readingClause(answer.resultReading)}.`;
    }
    if (answer.report !== null && answer.report.row === ROWS_BY_NAME.terminated.name) return this.terminatedEnd(record);
    return `The task failed in the enclave with ${answer.resultTaskCode} (${answer.resultTaskCodeInt}); the result holds its error report.`;
  }

  // TERMINATED_END of the order of `record`, with the hours billed the
  // reader's settlementOf answers at the head, the reader the PoX names
  // (record.contracts), where that read answers (TERMINATED_HOURS); else
  // without them, told at DEBUG.
  async terminatedEnd(record) {
    let hours = '';
    try {
      const reads = this.chainReads();
      const block = (await reads.head()).number;
      const settled = await reads.call(block, this.pox.at(record.contracts.reader, READER_ABI), 'settlementOf', record.orderId);
      hours = TERMINATED_HOURS(block, Number(settled[0]));
    } catch (error) {
      this.dispatchECEvent(`The settlement of order ${record.orderId} was not read (${providerMessage(error)})`, ECLog.DEBUG);
    }
    return TERMINATED_END(record.orderId, hours);
  }

  // [whether the order of `record`'s request serves it no more: the order
  // CLOSED, or CANCELED with a settlementOutcome other than OUTCOME_REJECTED;
  // whether its session holds an output row, sessionOf's lastOutputAt not
  // 0], read at one block.
  async servedNoMore(record) {
    const pox = record.poxContract.getContract();
    const reads = this.chainReads();
    const [status, outcome, session] = await this.polled(async () => {
      const block = (await reads.head()).number;
      return [
        Number(await reads.call(block, pox, 'getOrderStatus', record.orderId)),
        Number(await reads.call(block, pox, 'settlementOutcome', record.orderId)),
        await reads.call(block, pox, 'sessionOf', record.orderId)
      ];
    });
    return [status === ORDER_CLOSED || (status === ORDER_CANCELED && outcome !== OUTCOME_REJECTED), Number(session[8]) !== 0];
  }

  // The chain id, the PoX and the account of a request, recorded in
  // `record`: the values every payload and input seal names
  // (suite2-envelope.json binding), the account the one that signs and sends
  // the request.
  async requestBinding(record) {
    const pox = await record.poxContract.getContract().getAddress();
    const { chainId } = await record.poxContract.getProvider().getNetwork();
    const account = await record.poxContract.getSigner().getAddress();
    Object.assign(record, { chainId: BigInt(chainId), pox, account });
  }

  // The key ring of the runner's wallet in the key store of the process
  // (resultKeyStore.KeyRing): one ring a store and an account, which holds
  // the wallet's signature in memory once it gave it.
  async keyRing() {
    const signer = this.pox.getSigner();
    const account = (await signer.getAddress()).toLowerCase();
    const store = openResultKeyStore();
    const seal = resultKeySeal();
    this.rings = this.rings || new Map();
    const key = `${account}|${seal}`;
    let ring = this.rings.get(key);
    if (!ring || ring.store !== store) {
      ring = new KeyRing({
        store, seal, account, holdsKey: Boolean(signer.signingKey),
        sign: (text) => signer.signMessage(text),
        told: (text) => this.dispatchECEvent(text, ECLog.WARNING)
      });
      this.rings.set(key, ring);
    }
    return ring;
  }

  // The keys of `record`'s request: those the request holds in memory, else
  // those the key ring finds by its challenge CID; null where none is kept.
  async keysOf(record) {
    if (record.clientChallenge && record.seed) return { clientChallenge: record.clientChallenge, seed: record.seed };
    return (await this.keyRing()).find(record.challenge.cid);
  }

  // The not-sealed text of the entry of the request whose challenge CID is
  // `challengeCid`, for a copy the customer keeps where it chooses.
  async exportResultKey(challengeCid) {
    return (await this.keyRing()).export(challengeCid);
  }

  // The result digest key of the request whose challenge CID is
  // `challengeCid`, 64 lower-case hex digits, made from the client challenge
  // the key ring finds (taskDigest.resultDigestKey), and nothing else of the
  // entry: the key a party holds a result's text to field 2 with
  // (taskDigest.textIsField2). ResultKeyStoreError, the store's sentence,
  // where the store holds no keys of the request.
  async exportResultDigestKey(challengeCid) {
    const keys = await (await this.keyRing()).kept(challengeCid);
    return bytesToHex(await resultDigestKey(keys.clientChallenge));
  }

  // The image string of a suite-2 request, v3:<image>:<trustedzone>:<compose>:
  // <challenge CID>: with field 5 empty (challenge-blob.json). The challenge
  // is the blob of the record's client challenge and a new result key, sealed
  // to the trustedzone's suite-2 key as one line (kind 0x01); the result key
  // and the challenge are kept by the key ring under the line's CID before
  // the line is stored, and field 4 is the line's raw CIDv1. Where the store
  // can lose its keys the customer is told so first.
  async getV3ImageMetadata(record) {
    await this.requestBinding(record);
    const resultKey = newResultKey();
    const envelope = await sealEnvelope({
      kind: KIND.challenge,
      publicKey: record.trustedZone.keySet.publicKey,
      keyVersion: record.trustedZone.keySet.keyVersion,
      chainId: record.chainId,
      pox: record.pox,
      plaintext: utf8Bytes(challengeBlob(record.clientChallenge, resultKey.publicKey))
    });
    const line = challengeLine(envelope);
    const { cid, digest } = await challengeLineRefs(line);
    record.seed = resultKey.seed;
    record.challenge = { line, cid, digest };
    const ring = await this.keyRing();
    if (ring.store.losesKeys && ring.store.losesKeys()) this.dispatchECEvent(mayLose(ring.store.location()), ECLog.WARNING);
    await ring.keep(cid, { clientChallenge: record.clientChallenge, seed: resultKey.seed });
    const stored = await record.storage.uploadToIPFS(line);
    if (stored !== cid) throw new Error(`The storage named the challenge ${stored}, not ${cid}.`);
    this.dispatchECEvent(`Sealed challenge: ${cid}`);
    return imageString(record.secureLock.imageHash, record.trustedZone.name, record.secureLock.compose, cid);
  }

  // The payload string, v4:<CID>:<the payload's digest>, the code sealed as
  // a payload (kind 0x02); the digest is the request's digest of the bytes
  // sealRequestFile seals under the request digest key of the record's
  // client challenge (taskDigest.requestDigest), derived here and held
  // nowhere.
  async getV3CodeMetadata(record, code) {
    const digest = await requestDigest(await requestDigestKey(record.clientChallenge), 'payload', utf8Bytes(String(code)));
    record.codeCid = await this.sealRequestFile(record, code, KIND.payload);
    this.dispatchECEvent(`Sealed code: ${record.codeCid}`);
    return payloadString(record.codeCid, bytesToHex(digest));
  }

  // The input string: v4s::<the input's digest of the empty plaintext> for a
  // session, which takes its inputs as rows; v4::<the same> for a task
  // without an input dataset; else v4:<CID>:<the input's digest>, the dataset
  // sealed as an input (kind 0x03). The digest is the request's digest under
  // the request digest key of the record's client challenge
  // (taskDigest.requestDigest), derived here and held nowhere.
  async getV3InputMedata(record) {
    const key = await requestDigestKey(record.clientChallenge);
    if (record.session || !record.inputData) {
      record.inputCid = '';
      return inputString({ checksum: bytesToHex(await requestDigest(key, 'input', new Uint8Array(0))), session: record.session });
    }
    const digest = await requestDigest(key, 'input', utf8Bytes(String(record.inputData)));
    record.inputCid = await this.sealRequestFile(record, record.inputData, KIND.input);
    this.dispatchECEvent(`Sealed input: ${record.inputCid}`);
    return inputString({ cid: record.inputCid, checksum: bytesToHex(digest) });
  }

  // The keys of `record`'s request (keysOf), null where none is kept or the
  // key ring does not open them, told with the reason.
  async foundKeys(record) {
    try {
      return await this.keysOf(record);
    } catch (error) {
      if (!(error instanceof ResultKeyStoreError)) throw error;
      this.dispatchECEvent(`The keys of the request of ${record.challenge ? record.challenge.cid : null} are not read: ${error.message}`, ECLog.ERROR);
      return null;
    }
  }

  // The wait for the end of the order of `record`: getOrderStatus,
  // orderStartedAt, orderResultAt, orderTerminatedAt and sessionOf read at
  // one block every CHAIN_POLL_SECONDS, the head read first; STARTED is told
  // once with the start's time. The time of orderResultAt tells whether the
  // order holds a result: of an order a LIVE verdict ended while it ran it
  // answers the time 0 and the block of that verdict, which holds no
  // OrderResult, and of any other order with no result 0 and 0. Ends where
  // the time is not 0 and the block at or below the head ({ head, resultAt,
  // resultBlock, outcome: null, startedAt, terminatedAt }), or where the
  // order is CANCELED with no result ({ head, resultAt: 0, resultBlock: 0,
  // outcome, startedAt, terminatedAt }, its settlementOutcome at that block),
  // startedAt and terminatedAt orderStartedAt and orderTerminatedAt at that
  // head. A status below one already read is a
  // replica behind and is passed over. A PROCESSING order past its deadline
  // (overdue) is expired (expire) where expireOrders is on, at a head at
  // least CANCEL_AFTER_SECONDS of chain time past the first one read beyond
  // the deadline, and not while the approvals contract holds a sealed verdict
  // of it (VERDICT_HELD); an order whose session holds an output row is not
  // expired before its late end (VALIDATORS_JUDGE). With expireOrders off the
  // wait ends with a RequestError naming the order as live (EXPIRY_OFF).
  // `watch`, where given, is called at each read of an order that has not
  // ended with the read's head and sessionOf at its block (the test of a
  // waited close, session._closeGuard), and is awaited.
  async orderEnd(record, reads, watch = null) {
    const pox = record.poxContract.getContract();
    const id = record.orderId;
    const status = new Highest();
    let told = false;
    let figures = null;
    let past = null;
    let judged = false;
    let held = false;
    for (;;) {
      const head = await this.polled(() => reads.head());
      const [readStatus, started, [resultAt, resultBlock], terminated, session] = await this.polled(async () => [
        Number(await reads.call(head.number, pox, 'getOrderStatus', id)),
        Number(await reads.call(head.number, pox, 'orderStartedAt', id)),
        [...(await reads.call(head.number, pox, 'orderResultAt', id))].map(Number),
        Number(await reads.call(head.number, pox, 'orderTerminatedAt', id)),
        await reads.call(head.number, pox, 'sessionOf', id)
      ]);
      if (readStatus < status.keep(readStatus)) {
        await this.clock.sleep(CHAIN_POLL_SECONDS);
        continue;
      }
      if (started && !told) {
        told = true;
        this.dispatchECEvent(`${STARTED} Order ${id}, at ${started}.`, ECLog.INFO);
      }
      if (resultAt && resultBlock <= head.number) {
        return { head: head.number, resultAt, resultBlock, outcome: null, startedAt: started, terminatedAt: terminated };
      }
      if (readStatus === ORDER_CANCELED && !resultAt) {
        const outcome = Number(await this.polled(() => reads.call(head.number, pox, 'settlementOutcome', id)));
        return { head: head.number, resultAt: 0, resultBlock: 0, outcome, startedAt: started, terminatedAt: terminated };
      }
      if (watch !== null) await watch(head, session);
      if (readStatus === ORDER_PROCESSING && !resultAt) {
        figures = figures || await this.polled(() => this.endFigures(reads, head.number, record));
        const { due, lateAt, holdsRow } = overdue(figures, started, terminated, Number(session[8]));
        if (head.timestamp >= due) {
          if (!this.expireOrders) throw this.requestFailed(record, EXPIRY_OFF(id), `attachTask(${id}) waits for it again`);
          if (holdsRow && lateAt !== null && head.timestamp < lateAt) {
            if (!judged) {
              judged = true;
              this.dispatchECEvent(`Order ${id}: ${VALIDATORS_JUDGE}`, ECLog.WARNING);
            }
          } else {
            past = past !== null && past.due === due ? past : { due, at: head.timestamp };
            if (head.timestamp >= past.at + CANCEL_AFTER_SECONDS) {
              if (await this.polled(() => this.verdictHeld(reads, head.number, record))) {
                if (!held) {
                  held = true;
                  this.dispatchECEvent(`Order ${id}: ${VERDICT_HELD}`, ECLog.INFO);
                }
              } else {
                await this.expire(reads, record, figures, past, lateAt !== null && head.timestamp >= lateAt);
              }
            }
          }
        }
      }
      await this.clock.sleep(CHAIN_POLL_SECONDS);
    }
  }

  // What the deadlines of the order of `record` are made of, read at
  // `block`: orderApprovedAt and the start time-out frozen on it
  // (orderDeclared), orderPlacedAt and its request's seconds, the pricing's
  // epochSeconds and hasBaseFee(), the end terms' noticeSeconds and
  // judgingSeconds, the order's gasPriceCapWei (orderTerms).
  async endFigures(reads, block, record) {
    const pox = record.poxContract.getContract();
    const id = record.orderId;
    if (!record.contracts) await this.verifyProtocol(record);
    const pricing = this.pox.at(record.contracts.pricing, PRICING_ABI);
    const requestId = (await reads.call(block, pox, '_getOrder', id))[2];
    const endTerms = await reads.call(block, pox, 'endTerms');
    return {
      approvedAt: Number(await reads.call(block, pox, 'orderApprovedAt', id)),
      startTimeout: Number((await reads.call(block, pox, 'orderDeclared', id))[2]),
      placedAt: Number(await reads.call(block, pox, 'orderPlacedAt', id)),
      seconds: Number((await reads.call(block, pox, 'getDORequestStamp', requestId))[4]),
      epochSeconds: Number((await reads.call(block, pricing, 'params'))[PARAM_EPOCH_SECONDS]),
      hasBaseFee: Boolean(await reads.call(block, pricing, 'hasBaseFee')),
      noticeSeconds: Number(endTerms[1]),
      judgingSeconds: Number(endTerms[2]),
      gasCap: BigInt((await reads.call(block, pox, 'orderTerms', id))[3])
    };
  }

  // Whether the approvals contract the PoX names holds a sealed verdict of
  // the order of `record` at `block` (verdictHeld); false where it names
  // none.
  async verdictHeld(reads, block, record) {
    if (!record.contracts) await this.verifyProtocol(record);
    if (BigInt(record.contracts.approvals) === 0n) return false;
    return Boolean(await reads.call(block, this.pox.at(record.contracts.approvals, APPROVALS_ABI), 'verdictHeld', record.orderId));
  }

  // The expiry of the order of `record`, overdue at `past.due`: on a chain
  // with a base fee and before its late end (`late`), a notice first
  // (notice) and the expiry noticeSeconds and CANCEL_AFTER_SECONDS after it,
  // both within the order's gasPriceCapWei (a cap of 0 bounding nothing);
  // else the expiry alone, at any gas price. Its effect is the order
  // CANCELED. A refusal is no error: the wait reads the order again; nor is
  // a fee above the ceiling (endSendFailed). Told: EXPIRED, with the refund
  // the receipt's OrderExpired states.
  async expire(reads, record, figures, past, late) {
    const pox = record.poxContract.getContract();
    const id = record.orderId;
    const head = await this.polled(() => reads.head());
    const bounded = figures.hasBaseFee && !late;
    const cap = bounded && figures.gasCap !== 0n ? figures.gasCap : null;
    if (bounded) {
      const noticedAt = await this.notice(reads, record, past, cap);
      if (noticedAt === null || head.timestamp < noticedAt + figures.noticeSeconds + CANCEL_AFTER_SECONDS) return;
    }
    let landed;
    try {
      landed = await this.sender().send({
        what: `The expiry of order ${id}`,
        build: () => callOf(pox, 'expire', id),
        effect: async (block) => Number(await reads.call(block, pox, 'getOrderStatus', id)) === ORDER_CANCELED,
        feeCap: cap
      });
    } catch (refused) {
      if (refused instanceof SendRefused || refused instanceof SendReverted) {
        this.dispatchECEvent(`The expiry of order ${id} was refused (${refused.reason}); the order is read again.`, ECLog.INFO);
      } else {
        this.endSendFailed(record, `The expiry of order ${id}`, refused, past);
      }
      return;
    }
    this.dispatchECEvent(EXPIRED(id, this.receiptRefund(pox, landed, 'OrderExpired')), ECLog.WARNING);
  }

  // What the wait for the end of the order of `record` makes of an error of
  // the send of its notice or its expiry (`what`, the send's purpose) that
  // is no refusal and no revert, at the deadline `past`: a fee above the
  // ceiling (FeeCeilingError) is told at WARNING once the deadline
  // (END_FEE_CEILING), and the wait reads the order again; a node's error
  // answer (chainReads.nodeErrorMessage) is a RequestError of the request and
  // the order (END_NODE_ANSWER); any other error is thrown as it is.
  endSendFailed(record, what, error, past) {
    if (error instanceof FeeCeilingError) {
      if (!past.ceilingTold) {
        past.ceilingTold = true;
        this.dispatchECEvent(END_FEE_CEILING(what, record.orderId, error.message), ECLog.WARNING);
      }
      return;
    }
    const answered = error.code === ECError.CLOSED ? null : nodeErrorMessage(error);
    if (answered === null) throw error;
    throw this.requestFailed(record, END_NODE_ANSWER(what, answered), `attachTask(${record.orderId}) waits for it again`);
  }

  // The refundWei of the `name` log of the PoX in the receipt of `landed`,
  // null where it carries none.
  // eslint-disable-next-line class-methods-use-this
  receiptRefund(pox, landed, name) {
    const refund = landed.receipt ? receiptLogs(pox, landed.receipt).find((log) => log.name === name) : undefined;
    return refund === undefined ? null : BigInt(refund.args.refundWei);
  }

  // The time of the notice of the order of `record` at or after its
  // deadline `past.due`: the block time of its OrderNoticed log, read from
  // the first block at or past the deadline (kept as `past.first`), this
  // wallet's notice sent where none stands (within `cap`); null where none
  // is read yet. A notice refused because one stands (NOTICE_STANDS) is
  // another's, found by its log; a fee above the ceiling is told
  // (endSendFailed) and the log read again. Once one is known to stand, by
  // this wallet's that landed or by that refusal (kept as `past.noticed`),
  // logs without it are a replica's behind: they are read again at the block
  // (ChainReads.at), and where none of those answers holds it the logs alone
  // decide again.
  async notice(reads, record, past, cap) {
    const pox = record.poxContract.getContract();
    const id = record.orderId;
    const head = await this.polled(() => reads.head());
    if (past.first === undefined) past.first = await this.polled(() => blockAtTime(reads, past.due, head));
    const { first } = past;
    const noticed = async (block) => {
      let last = null;
      for (let from = first; from <= block; from += LOG_RANGE_BLOCKS) {
        const logs = await pox.queryFilter(pox.filters.OrderNoticed(id), from, Math.min(from + LOG_RANGE_BLOCKS - 1, block));
        if (logs.length) last = logs[logs.length - 1].blockNumber;
      }
      return last === null ? null : (await reads.block(Number(last))).timestamp;
    };
    const readNotice = (block) => this.polled(async () => {
      try {
        return await reads.at(block, async () => {
          const time = await noticed(block);
          if (time === null && past.noticed) throw new NotHeld(`no OrderNoticed of order ${id} in blocks ${first} to ${block}`);
          return time;
        });
      } catch (error) {
        if (error instanceof NotHeld) past.noticed = false;
        throw error;
      }
    });
    const at = await readNotice(head.number);
    if (at !== null) return at;
    try {
      await this.sender().send({
        what: `The notice of order ${id}`,
        build: () => callOf(pox, 'notice', id),
        effect: async (block) => (await noticed(block)) !== null,
        feeCap: cap
      });
      past.noticed = true;
    } catch (refused) {
      if (refused instanceof SendRefused || refused instanceof SendReverted) {
        this.dispatchECEvent(`The notice of order ${id} was refused (${refused.reason}).`, ECLog.INFO);
        past.noticed = String(refused.reason).includes(NOTICE_STANDS);
      } else {
        this.endSendFailed(record, `The notice of order ${id}`, refused, past);
      }
    }
    return readNotice((await this.polled(() => reads.head())).number);
  }

  // The stored result: the bytes of the one OrderResult log of the order of
  // `record` in block `block`, as the log holds them, with no string
  // decoding, and their keccak256 equal to orderResultDigest at `head`.
  // chainReads.NotHeld where the block holds
  // none of it, two or more, or bytes of another digest: no answer, and the
  // read is made again.
  async storedOf(reads, record, block, head) {
    const pox = record.poxContract.getContract();
    const id = record.orderId;
    const topics = [pox.interface.getEvent('OrderResult').topicHash, ethers.toBeHex(id, 32)];
    const logs = await reads.logsAt(block, await pox.getAddress(), topics);
    if (logs.length !== 1) throw new NotHeld(`${logs.length} OrderResult logs of order ${id} in block ${block}`);
    const [stored] = ethers.AbiCoder.defaultAbiCoder().decode(['bytes'], logs[0].data);
    const digest = await reads.call(head, pox, 'orderResultDigest', id);
    if (ethers.keccak256(stored) !== digest) throw new NotHeld(`the OrderResult log of order ${id} in block ${block} is not of its digest`);
    return ethers.getBytes(stored);
  }

  // [text, null] of the result.txt the stored result names, opened under the
  // result key of `keys` (resultSeal.openResult), or [null, what is told].
  // Where it names none: NO_RESULT_KEY under code 32 with field 2 the
  // SHA-256 of NO_RESULT_KEY_TEXT, else NO_RESULT_TEXT. Otherwise the storage
  // of the request is asked for it in rounds CHAIN_POLL_SECONDS apart
  // (ipfs.Storage.getFileContent: the caller's own API, the network's
  // gateway, the public one), each round's answer held to the CID, until
  // RESULT_READ_SECONDS of chain time after `resultAt` (NOT_SERVED); its
  // field 2 is held to the result digest key of `keys`' client challenge
  // with the task wallet the stored transaction's signer, and to a fixed text
  // only under the task code of a stored result every test of which stands
  // (`reading.why` null); bytes that do not open are told with the reader's
  // test they fail.
  async resultText(reads, reading, keys, record, resultAt, fields) {
    if (reading.cid === null) {
      if (reading.code === 32n && fields.length > 2 && fields[2] === sha256(NO_RESULT_KEY_TEXT)) return [null, NO_RESULT_KEY];
      return [null, NO_RESULT_TEXT];
    }
    const storage = record.storage || new ipfsClient.Storage(this.clock);
    this.progress = ECEvent.DOWNLOADING;
    this.dispatchECEvent(`Reading the result of order ${record.orderId}: ${reading.cid}`);
    for (;;) {
      const head = await this.polled(() => reads.head());
      const content = await storage.getFileContent(reading.cid, ipfsClient.ETHERNITY_GATEWAY, RESULT_TXT_MAX_BYTES);
      if (content !== null) {
        this.progress = ECEvent.VERIFYING;
        const opened = await openResult(content, {
          cid: reading.cid, orderId: record.orderId, seed: keys.seed, chainId: record.chainId, pox: record.pox, field2: fields.length > 2 ? fields[2] : '',
          resultDigestKey: await resultDigestKey(keys.clientChallenge), taskWallet: reading.read.signer, code: reading.why === null ? Number(reading.code) : null
        });
        return opened.why === null ? [opened.result, null] : [null, `its result.txt does not open (${opened.why})`];
      }
      if (head.timestamp >= resultAt + RESULT_READ_SECONDS) return [null, NOT_SERVED(record.orderId)];
      await this.clock.sleep(CHAIN_POLL_SECONDS);
    }
  }

  // The result's members of the run's block (field 20) of a result whose
  // reading stands (`read`): runBlock its number (null where the field is
  // outside its form), runStartedAt that block's time (null for none, or a
  // block above `head`), startRecordedAt the start's time (sessionOf
  // startedAt) at `head`. Told: STARTED_NO_PROGRAM for 0, and STARTED_LATE
  // where the run's block is past the order's run allowance from the start
  // (runAllowance); no result is refused for it.
  async runFields(reads, record, head, run, read) {
    const fields = { runBlock: typeof run === 'bigint' ? Number(run) : null, runStartedAt: null, startRecordedAt: null };
    if (!read || typeof run !== 'bigint') return fields;
    const pox = record.poxContract.getContract();
    const session = await this.polled(() => reads.call(head, pox, 'sessionOf', record.orderId));
    const startedAt = Number(session[1]);
    const startBlock = Number(session[2]);
    fields.startRecordedAt = startedAt;
    if (run === 0n) {
      this.dispatchECEvent(`Order ${record.orderId}: ${STARTED_NO_PROGRAM}`, ECLog.WARNING);
      return fields;
    }
    if (run > BigInt(head)) return fields;
    const runAt = (await this.polled(() => reads.block(Number(run)))).timestamp;
    fields.runStartedAt = runAt;
    const [seconds, blocks] = await this.runAllowance(reads, head, record);
    if (startedAt && runAt - startedAt > seconds && (blocks === 0 || Number(run) - startBlock > blocks)) {
      this.dispatchECEvent(`Order ${record.orderId}: ${STARTED_LATE(runAt - startedAt)}`, ECLog.WARNING);
    }
    return fields;
  }

  // [seconds, blocks] a program may start after its order's start was
  // recorded: allowanceSeconds and allowanceBlocks of the PoxMatching's
  // parameter set in force at the order's approval (the newest whose
  // effectAt is at or before orderApprovedAt), else the network's
  // runAllowance.
  async runAllowance(reads, head, record) {
    const pox = record.poxContract.getContract();
    const approved = Number(await this.polled(() => reads.call(head, pox, 'orderApprovedAt', record.orderId)));
    const set = await this.setInForce(head, record, approved);
    if (set === null) return [this.entry.runAllowance.seconds, this.entry.runAllowance.blocks];
    return [Number(set[SET_ALLOWANCE_SECONDS]), Number(set[SET_ALLOWANCE_BLOCKS])];
  }

  // The parameter set an order approved at `approvedAt` is held to: of the
  // PoxMatching the PoX names, read at `block`, the newest set whose
  // effectAt is at or before `approvedAt` (inForce); null where it names none
  // or no set is in force then.
  async setInForce(block, record, approvedAt) {
    if (!record.contracts) await this.verifyProtocol(record);
    return inForce(await this.polled(() => this.termsReads(record).parameterSets(block)), approvedAt);
  }

  // The limit of a final result of an order of `record` approved at
  // `approvedAt`, in seconds: limitSeconds of the parameter set in force
  // then (inForce), the PoxMatching's sets read once at `block`, else the
  // seconds of the network's run allowance, which result-fields.json
  // v6.limits.networksRule states equal to the network's limitSeconds. A
  // read that fails throws its error, and nothing here reads it again.
  async resultLimit(block, record, approvedAt) {
    if (!record.contracts) await this.verifyProtocol(record);
    const set = inForce(await this.termsReads(record).parameterSets(block), approvedAt);
    return set === null ? this.entry.runAllowance.seconds : Number(set[SET_LIMIT_SECONDS]);
  }

  // The result's members of its end's row `endRow` (resultReport.rowOf; null
  // for a code without a row): report, { row, liesWith, pays, sentAgain,
  // ends }, null for none; resultTold, what the runner tells of the end
  // (resultReport.told, `again` whether the call sends the task again), told
  // at WARNING. `code` the task code, null for none.
  report(endRow, orderId, code, again) {
    const resultTold = told(endRow, orderId, code, code === null ? null : taskStatusName(code), again);
    this.dispatchECEvent(resultTold, ECLog.WARNING);
    const report = endRow === null ? null : { row: endRow.name, liesWith: endRow.liesWith, pays: endRow.pays, sentAgain: endRow.sentAgain, ends: [...endRow.ends] };
    return { report, resultTold };
  }

  // The result of the order of `record` once the order has ended, read with
  // the keys of its request (keysOf: those the record holds, else those the
  // key ring gives under its challenge's CID): { answer, view, fields, head,
  // end, again }, null where no keys are held, read nothing then: a result
  // whose signer is not checked is not taken. `answer` is
  // getResultFromOrder's; `view` the typed view of its text
  // (stateCache.parseResultEnvelope): an envelope bound to the order and the
  // run's enclave challenge on a result whose every test stands and whose
  // code is 0, else the text as it stands; `fields` the fields of the stored
  // result's result string, none where it holds none; `head` the block at
  // which the order's end was read and `end` what orderEnd answered; `again`
  // whether the call sends the task again: for an end whose row sends it
  // again, what `sendsAgain(answer, end)` answers where the call gives it,
  // else false, and resultTold says it.
  //
  // The order's end is waited for at one block (orderEnd). An order CANCELED
  // with no result answers the result's members with no code, `ended`, what
  // ended it, and `outcome`, its settlementOutcome; of one that was rejected
  // (OUTCOME_REJECTED), which no verdict judges, resultTold is REJECTED_UNRUN
  // and what stands of its request at that block (requestStands), told at
  // WARNING, and report null. An order with a result:
  // the stored result is the bytes of the one OrderResult log of the block
  // orderResultAt names, held to orderResultDigest (storedOf), read in the
  // members' order with the keys' client challenge (storedResult.readResult:
  // resultReading the first test that fails, null where every one stands);
  // where the signer and the tag stand its result.txt is read and opened
  // (resultText: resultValue and result its text, resultNote why there is
  // none). `success` where every test stands and the code is 0. The run's
  // block and the start's time (runFields), the row of the end
  // (resultReport.rowOf, the class storedResult.classFields reads: its
  // report and resultTold, report) and what the
  // result gains of its saves (resultSaves: resultStates, outputsCounted,
  // outputHead, landedAt; [] and three nulls on an order with no stored
  // result and on a stored result that fails a test) stand beside them. A
  // figure of a member is a Number, or its decimal text where JavaScript
  // does not write it back, and no member is a bigint. `watch` is the wait's
  // (orderEnd).
  async orderResult(record, watch = null, sendsAgain = null) {
    const keys = await this.foundKeys(record);
    if (!keys) {
      this.dispatchECEvent(`The signer of the result of order ${record.orderId} cannot be checked: no keys of its request are held. The result is not read.`, ECLog.ERROR);
      return null;
    }
    const reads = this.chainReads();
    const end = await this.orderEnd(record, reads, watch);
    const answer = {
      success: false,
      contractAddress: record.poxContract.deployment ? record.poxContract.deployment.token : null,
      inputTransactionHash: record.addHash,
      orderId: record.orderId,
      imageHash: `${record.secureLock.imageHash}:${record.secureLock.name}`,
      scriptHash: record.codeCid,
      fileSetHash: record.inputCid,
      resultHash: '',
      resultTaskCode: null,
      resultTaskCodeInt: null,
      resultValue: null,
      result: null,
      resultReading: null,
      resultNote: null,
      runBlock: null,
      runStartedAt: null,
      startRecordedAt: null,
      report: null,
      resultTold: null,
      resultStates: [],
      outputsCounted: null,
      outputHead: null,
      landedAt: null
    };
    if (end.resultAt === 0) {
      const ended = ENDED_UNRESULTED[end.outcome] || `its settlement outcome is ${end.outcome}`;
      this.dispatchECEvent(`Order ${record.orderId} was canceled without a result: ${ended}.`, ECLog.WARNING);
      const endRow = end.outcome === 2 || end.outcome === 3 ? ROWS_BY_NAME.ended : null;
      const facts = { ...answer, ended, outcome: end.outcome };
      if (end.outcome === OUTCOME_REJECTED) {
        const stands = await this.requestStands(reads, end.head, record.orderId, record.doRequestId, record.session);
        const resultTold = `${REJECTED_UNRUN(record.orderId, end.head, record.doRequestId)}${stands}`;
        this.dispatchECEvent(resultTold, ECLog.WARNING);
        return { answer: { ...facts, resultTold }, view: textResult(null), fields: [], head: end.head, end, again: false };
      }
      const again = endRow !== null && endRow.sentAgain && sendsAgain !== null && await sendsAgain(facts, end);
      return { answer: { ...facts, ...this.report(endRow, record.orderId, null, again) }, view: textResult(null), fields: [], head: end.head, end, again };
    }
    const stored = await this.polled(() => this.storedOf(reads, record, end.resultBlock, end.head));
    const reading = await readResult(stored, record.orderId, record.chainId, record.pox, keys.clientChallenge);
    const fields = reading.read.result === null ? [] : reading.read.result.split(':');
    if (reading.why !== null) {
      this.dispatchECEvent(`The stored result of order ${record.orderId} fails its test ${reading.why} (storedResult.READ_TESTS): ${readingClause(reading.why)}.`, ECLog.ERROR);
    }
    let [text, note] = [null, null];
    if (TEXT_READ.includes(reading.why)) [text, note] = await this.resultText(reads, reading, keys, record, end.resultAt, fields);
    const code = reading.code === null ? null : Number(reading.code);
    if (note !== null) this.dispatchECEvent(`Order ${record.orderId}, task code ${reading.code}: ${note}.`, ECLog.WARNING);
    const run = runBlock(fields.slice(0, -1));
    const classes = classFields(fields);
    const slClass = classes.slClass === undefined ? null : classes.slClass;
    const endRow = rowOf(reading.why, code, slClass, run, fields.length > 2 ? fields[2] : '', plainField(fields, 8), this.isUnsafe());
    const again = endRow !== null && endRow.sentAgain && sendsAgain !== null && await sendsAgain({ ...answer, resultTaskCodeInt: code }, end);
    Object.assign(answer, {
      success: reading.why === null && code === 0,
      resultHash: reading.cid || '',
      resultTaskCode: code === null ? null : taskStatusName(reading.code),
      resultTaskCodeInt: code,
      resultValue: text,
      result: text,
      resultReading: reading.why,
      resultNote: note,
      ...(await this.runFields(reads, record, end.head, run, reading.why === null)),
      ...this.report(endRow, record.orderId, reading.code, again)
    });
    const view = reading.why === null && code === 0 ? parseResultEnvelope(text, record.orderId, fields[3]) : textResult(text);
    Object.assign(answer, await this.resultSaves(record, reads, end, fields, reading.why === null, view));
    return { answer, view, fields, head: end.head, end, again };
  }

  // The four members a result gains of its saves, of the order of `record`
  // read at its end `end` (orderEnd): resultStates, the states the esr of
  // the bound envelope `view` names held to the chain (holdStates; [] for
  // every other result); and of a stored result whose every test stands
  // (`read`) the output rows its fields 10, 9 and 15 state
  // (storedResult.statedRows: outputsCounted, outputHead, landedAt; null for
  // each on every other result). Of such a result, a plain task's and a
  // session's alike, fields 10 and 9 are held to sessionOf's outputs and
  // outputHead at end.head: the PoX took the result with that cover, and a
  // difference, a field outside its form among them, is told at WARNING
  // (OUTPUT_COVER) and changes nothing else.
  async resultSaves(record, reads, end, fields, read, view) {
    const rows = read ? statedRows(fields) : { outputsCounted: null, outputHead: null, landedAt: null };
    if (read) {
      const pox = record.poxContract.getContract();
      const session = await this.polled(() => reads.call(end.head, pox, 'sessionOf', record.orderId));
      const outputs = Number(session[4]);
      const head = String(session[10]).slice(2).toLowerCase();
      if (rows.outputsCounted !== outputs || rows.outputHead !== head) {
        this.dispatchECEvent(OUTPUT_COVER(record.orderId, fields[OUTPUTS_FIELD], fields[OUTPUT_HEAD_FIELD], outputs, head), ECLog.WARNING);
      }
    }
    return { resultStates: view.isEnvelope ? await this.holdStates(record, reads, end, view) : [], ...rows };
  }

  // The resultStates of the result of the order of `record`, its order's end
  // `end` (orderEnd) and its typed view `view`, an envelope bound to the
  // order: one item an entry of its esr, in their order (stateItem), the
  // first MAX_ENTRIES held to the chain, the state registry the PoX names
  // (record.contracts, verifyProtocol where the record holds none) read at
  // end.head (resultStates.standingOf, through polled), sessionOf's
  // startBlock read at that head before the first entry held to it, the
  // CommitRefused logs of the order and the wallet when the first entry asks
  // for its key's rows (refusedRows). An item with no standing says why:
  // PAST_ENTRIES, the wallet's refusal, the entry's refusal, the
  // NoStateRegistry sentence. Told at WARNING, in this order: STATES_PAST
  // once a result, ESR_NO_STATE or STATES_UNREAD once, then for each entry
  // NO_STATE, STATE_REPLACED, STATE_REFUSED or STATE_UNSAVED (STATE_WALKED
  // after it where the walk ended above the entry's version). A saved entry
  // that holds a state enters the state cache under the chain, the registry,
  // the securelock the record names, the wallet and the key, and none does
  // where the record names no securelock (an attach's). [] where the esr is
  // no object or its entries no array.
  async holdStates(record, reads, end, view) {
    const entries = esrEntries(view);
    if (entries === null) return [];
    const id = record.orderId;
    const secureLock = record.secureLock.name;
    const warn = (text) => this.dispatchECEvent(text, ECLog.WARNING);
    const items = entries.map(stateItem);
    const walletWhy = entries.length ? walletRefusal(view.esr) : null;
    let registry = null;
    let unread = null;
    if (entries.length && walletWhy === null) {
      if (!record.contracts) await this.verifyProtocol(record);
      try {
        registry = new StateRegistry(reads, registryAddress(record.contracts, record.pox));
      } catch (error) {
        if (!(error instanceof NoStateRegistry)) throw error;
        unread = error.message;
      }
    }
    if (entries.length > MAX_ENTRIES) warn(STATES_PAST(id, entries.length));
    if (walletWhy !== null) warn(ESR_NO_STATE(id, walletWhy));
    else if (unread !== null) warn(STATES_UNREAD(id, unread));
    const cache = this._getStateCache();
    let refused = null;
    for (const [index, node] of entries.entries()) {
      const item = items[index];
      if (index >= MAX_ENTRIES) {
        item.why = PAST_ENTRIES;
        continue;
      }
      const entryWhy = walletWhy === null ? entryRefusal(node) : null;
      if (entryWhy !== null) warn(NO_STATE(id, index, entryWhy));
      item.why = walletWhy || entryWhy || unread;
      if (item.why !== null) continue;
      const { wallet } = view.esr;
      const entry = { key: item.key, version: versionOf(node.members.get('version')), cid: item.cid };
      if (refused === null) {
        const pox = record.poxContract.getContract();
        const start = Number((await this.polled(() => reads.call(end.head, pox, 'sessionOf', id)))[2]);
        refused = this.refusedRows(record, wallet, start, end.resultBlock);
      }
      const standing = await this.polled(() => standingOf(registry, end.head, wallet, entry, refused));
      const held = String(standing.registry.version);
      Object.assign(item, { standing: standing.standing, registryVersion: numberOf(held), registryCid: standing.registry.cid, refusedRows: standing.rows });
      const version = String(entry.version);
      if (standing.standing === SAVED) {
        if (cache && secureLock && node.members.has('state')) {
          cache.set(this.cacheChain(), registry.address, secureLock, wallet, entry.key, node.members.get('state').value, item.version, item.cid);
        }
      } else if (standing.standing === REPLACED) {
        warn(STATE_REPLACED(id, entry.key, version, held));
      } else if (standing.standing === REFUSED) {
        warn(STATE_REFUSED(id, entry.key, version, held, standing.rows));
      } else {
        const walked = standing.lowest === null || standing.lowest <= entry.version ? '' : STATE_WALKED(standing.walked, String(standing.lowest));
        warn(`${STATE_UNSAVED(id, entry.key, version, held)}${walked}`);
      }
    }
    return items;
  }

  // (key) -> the output rows, in their order, of the order of `record` whose
  // CommitRefused names `wallet` (0x and 40 hex digits of either case, read
  // in lower case) and the key (a promise): the PoX's
  // CommitRefused logs of the order and the wallet (the event's first two
  // indexed topics) from block `start` to `resultBlock`, in queries of at
  // most LOG_RANGE_BLOCKS blocks, read when the first key is asked for and
  // kept, grouped by the key's hash; none where `start` is 0, the order's
  // session never started, before which no row of it lands.
  refusedRows(record, wallet, start, resultBlock) {
    const pox = record.poxContract.getContract();
    let found = null;
    return async (key) => {
      if (found === null) {
        const rows = new Map();
        for (let from = start; start !== 0 && from <= resultBlock; from += LOG_RANGE_BLOCKS) {
          const logs = await pox.queryFilter(pox.filters.CommitRefused(record.orderId, wallet.toLowerCase()), from, Math.min(from + LOG_RANGE_BLOCKS - 1, resultBlock));
          for (const log of logs) {
            const hash = String(log.args.key).toLowerCase();
            rows.set(hash, [...(rows.get(hash) || []), Number(log.args.position)]);
          }
        }
        found = rows;
      }
      return [...(found.get(keyHash(key)) || [])].sort((a, b) => a - b);
    };
  }

  // The chain the state cache keeps the runner's states under: its network's
  // chain id.
  cacheChain() {
    return String(this.entry.chainId);
  }

  // The resultStates of a result of the local test API, whose typed view is
  // `view` (LOCAL mode reads no chain): each entry of its esr with no
  // standing, its why LOCAL_STATES; each entry that is a state by its form,
  // of an esr whose wallet is in its form, and that holds a state is cached
  // as the result states it, under LOCAL_CHAIN, no registry and no
  // securelock (the empty name).
  _localStates(view) {
    const entries = esrEntries(view);
    if (entries === null) return [];
    const cache = this._getStateCache();
    const keyed = walletRefusal(view.esr) === null;
    return entries.map((node) => {
      const item = { ...stateItem(node), why: LOCAL_STATES };
      if (cache && keyed && entryRefusal(node) === null && node.members.has('state')) {
        cache.set(LOCAL_CHAIN, '', '', view.esr.wallet, item.key, node.members.get('state').value, item.version, item.cid);
      }
      return item;
    });
  }

  // The result of the order of `record` (orderResult's answer): the
  // request's fields (contractAddress, inputTransactionHash, orderId,
  // imageHash, scriptHash, fileSetHash), the stored result's (success,
  // resultHash its object's CID, resultTaskCode, resultTaskCodeInt,
  // resultValue and result its text, resultReading, resultNote), the run's
  // (runBlock, runStartedAt, startRecordedAt), the end's (report, resultTold),
  // the states its esr names held to the chain (resultStates), the output
  // rows it states (outputsCounted, outputHead, landedAt), and on an order
  // CANCELED with no result `ended` and `outcome`; null where no keys of the
  // request are held.
  async getResultFromOrder(record) {
    const read = await this.orderResult(record);
    return read === null ? null : read.answer;
  }

  // The string view of the last result; null before a result, and from a
  // run's start (beginRun) until it keeps its own.
  async getResult() {
    return this.result;
  }

  /**
   * Typed view of the last result: { type, data, esr, raw }, and of a result
   * read from the chain its members beside them (resultReading, resultNote,
   * runBlock, runStartedAt, startRecordedAt, report, resultTold,
   * resultStates, outputsCounted, outputHead, landedAt; on an order canceled
   * with no result ended and outcome), of
   * a result of the local test API resultStates beside them; null before a
   * result, and from a run's start (beginRun) until it keeps its own. Every
   * member is JSON's: JSON.stringify gives it whole.
   */
  getStructuredResult() {
    return this.structuredResult || null;
  }

  /**
   * Keep the typed view `parsed` of a result's text
   * (stateCache.parseResultEnvelope) as the last result's. Returns the legacy
   * STRING view for this.result so string-treating dApps keep working; the
   * typed view is kept on this.structuredResult. The wallet of the result's
   * esr, where it is 0x and 40 hex digits, is kept as the wallet of the run's
   * securelock (esrWallet). No state is cached here: holdStates caches a
   * state the chain shows saved, _localStates one of the local test API.
   */
  _applyEnvelope(parsed) {
    this.structuredResult = {
      type: parsed.type,
      data: parsed.data,
      esr: parsed.esr,
      raw: parsed.raw,
    };
    if (this.secureLockEnclave && walletRefusal(parsed.esr) === null) {
      this._esrWalletMemo = this._esrWalletMemo || {};
      this._esrWalletMemo[this.secureLockEnclave] = parsed.esr.wallet;
    }
    return parsed.legacy;
  }

  /**
   * The active state cache, creating the default one on first use. The cache
   * is ON BY DEFAULT and keeps its entries in memory; enableStateCache(backend)
   * names a storage. Returns null only after disableStateCache().
   */
  _getStateCache() {
    if (this._stateCacheDisabled) return null;
    if (!this.stateCache) this.stateCache = new StateCache();
    return this.stateCache;
  }

  /**
   * Configure the ESR state cache (it is already ON BY DEFAULT). Use this only
   * to choose a backend: `backend` is any { get(k), set(k, v) } store, the
   * two calls the cache makes; defaults to an in-memory Map.
   * A state a result carries that the chain shows saved enters the cache
   * (holdStates), and esrRead() serves it after a free check of the state
   * registry.
   */
  enableStateCache(backend = null) {
    this._stateCacheDisabled = false;
    this.stateCache = new StateCache(backend);
    return this.stateCache;
  }

  /** Turn the ESR state cache OFF — esrRead then always runs a task. */
  disableStateCache() {
    this._stateCacheDisabled = true;
    this.stateCache = null;
  }

  /**
   * Cache-gated ESR read: { state, version, cid, wallet, fromCache,
   * checkedOnChain, standing }.
   *
   * Outside LOCAL mode the state registry the PoX names is learned first,
   * before the cache is read and before any task (callRegistry): a PoX that
   * names none ends the call with stateRegistry.NoStateRegistry, and a
   * `registryAddress` other than the PoX's with an Error. Where `force` is
   * not given, the cache is on, the securelock the task would run on is
   * known (`secureLockEnclave`, else the last run's), a wallet is known
   * (`enclaveWallet`, else the one the results of the securelock named) and
   * the cache holds an entry of the key under the runner's chain, that
   * registry and that securelock, a FREE check reads the key's state in the
   * registry at the head the registry was read at, tried as the reads before
   * a request are; the entry is served (fromCache and checkedOnChain true,
   * standing resultStates.SAVED) where its CID and the registry's are both
   * known and equal, and where a CID is missing on one side, where the two
   * versions are equal: checkedOnChain holds the CID and the version to the
   * registry, and the state's bytes to nothing. A check that fails is told
   * at DEBUG and the task runs; close() ends the call (ECError.CLOSED).
   *
   * Otherwise one state-fetch task runs by run(), on the securelock, the
   * node, the trustedzone, the resources and the options the caller gives:
   * its payload is ecld.fetch of the key as one JSON string literal, or
   * `readCode` as the caller wrote it. An error run() throws passes as it
   * is; a run that ends otherwise than in ECStatus.SUCCESS throws naming the
   * key and getLastError(), else the task code's name. The entry of the
   * result whose key is the key is answered with its item's standing
   * (resultStates; checkedOnChain whether it has one), and only a saved one
   * entered the cache. In LOCAL mode no registry is read and every read runs
   * the task.
   */
  async esrRead({
    key,
    registryAddress = null,
    enclaveWallet = null,
    readCode = null,
    force = false,
    secureLockEnclave = null,
    nodeAddress = '',
    trustedZoneEnclave = null,
    resources = null,
    options = {},
  } = {}) {
    refuseKey('esrRead', key);
    const enclave = secureLockEnclave || this.secureLockEnclave;
    let wallet = enclaveWallet || this.esrWallet(enclave);
    const found = this.localMode ? null : await this.callRegistry('esrRead', registryAddress);
    const cache = this._getStateCache();
    const entry = !force && cache && enclave && wallet && found ? cache.get(this.cacheChain(), found.registry.address, enclave, wallet, key) : null;
    if (entry) {
      try {
        const state = await this.readBeforeRequest(() => found.registry.state(found.block, wallet, key));
        if (cachedStands(entry, state)) {
          return { state: entry.state, version: entry.version, cid: entry.cid, wallet, fromCache: true, checkedOnChain: true, standing: SAVED };
        }
      } catch (error) {
        if (error.code === ECError.CLOSED) throw error;
        this.dispatchECEvent(`esrRead free check failed (${providerMessage(error)}); running task`, ECLog.DEBUG);
      }
    }
    if (!enclave) throw new Error('esrRead needs secureLockEnclave (no previous run to inherit from)');
    await this.run(resources, enclave, readCode || `ecld.fetch(${JSON.stringify(key)})`, nodeAddress, trustedZoneEnclave, options);
    if (this.status !== ECStatus.SUCCESS) {
      throw new Error(`esrRead task failed for key ${JSON.stringify(key)}: ${this.lastError || this.resultTaskCodeName}`);
    }
    const structured = this.getStructuredResult();
    const esr = (structured && structured.esr) || null;
    if (!esr) {
      throw new Error(`esrRead: result carried no state for key ${JSON.stringify(key)} (is the enclave built with ESR and the new result API?)`);
    }
    wallet = esr.wallet || wallet;
    const entries = Array.isArray(esr.entries) ? esr.entries : [];
    const index = entries.findIndex((e) => e !== null && typeof e === 'object' && e.key === key);
    if (index < 0) throw new Error(`esrRead: result carried no state entry for key ${JSON.stringify(key)}`);
    const { standing } = structured.resultStates[index];
    const { state, version, cid } = entries[index];
    return { state, version, cid, wallet, fromCache: false, checkedOnChain: standing !== null, standing };
  }

  // The ESR wallet the results of the securelock `enclave` named last
  // (_applyEnvelope); undefined for none.
  esrWallet(enclave) {
    return (this._esrWalletMemo || {})[enclave || ''];
  }

  // The state registry at `address`, the one the PoX names, read through
  // `reads` for the esr call `call`: stateRegistry.NoStateRegistry where it
  // is the zero address; where the caller gave `given`, an address other than
  // it (compared without case), an Error naming the call, `given` and the
  // PoX's registry, before any state is read and before anything is sent.
  namedRegistry(reads, call, address, given) {
    const named = registryAddress({ stateRegistry: address }, this.pox.requireDeployment().pox);
    if (given !== null && given !== undefined && String(given).toLowerCase() !== named.toLowerCase()) {
      throw new Error(`${call} was given the state registry ${given}, not ${named}, the one the PoX names: no state is read, and nothing is sent.`);
    }
    return new StateRegistry(reads, named);
  }

  // { block, registry } of the esr call `call` outside a run: the head's
  // number and the registry the PoX names at it (its stateRegistryAddress(),
  // through poxReads(), tried as the reads before a request are), held by
  // namedRegistry with the caller's `given`.
  async callRegistry(call, given) {
    const [pox, reads] = await this.poxReads();
    const [block, address] = await this.readBeforeRequest(() => headRegistry(reads, pox));
    return { block, registry: this.namedRegistry(reads, call, address, given) };
  }

  // { wallet, state } of `key` for the esr call `call` outside a run, after
  // its refusals (a key that is no string or the empty string, a TypeError;
  // LOCAL mode, which reads no chain; no wallet): `wallet`, else the one the
  // results of the last run's securelock named; the state of the key in the
  // registry the PoX names, read at the block the registry is read at
  // (callRegistry), tried as the reads before a request are.
  async esrState(call, key, wallet, given) {
    refuseKey(call, key);
    if (this.localMode) throw new Error(`${call} is not available in LOCAL mode`);
    const of = wallet || this.esrWallet(this.secureLockEnclave);
    if (!of) throw new Error(`${call} requires enclaveAddress (no previous run to learn it from)`);
    const { block, registry } = await this.callRegistry(call, given);
    return { wallet: of, state: await this.readBeforeRequest(() => registry.state(block, of, key)) };
  }

  /**
   * The state of an ESR key in the state registry the PoX names, read at the
   * head and nothing sent: { wallet, version, cid, committedBlock }, version
   * 0, cid null and block 0 for a key never committed, cid the CID of the
   * registry's pointer (ipfs.stateCid), each number by jsonText.numberOf's
   * rule.
   *
   * `enclaveAddress` (or `enclaveWallet`) is the securelock's ESR wallet, the
   * namespace its states live under; when omitted, the wallet the results of
   * the last run's securelock named. `registryAddress`, where given, is held
   * to the PoX's registry (namedRegistry). A PoX that names no registry ends
   * the call with stateRegistry.NoStateRegistry, not asked again.
   */
  async esrVersion({ key, enclaveAddress = null, enclaveWallet = null, registryAddress: given = null } = {}) {
    const { wallet, state } = await this.esrState('esrVersion', key, enclaveAddress || enclaveWallet, given);
    return stateAnswer(wallet, state);
  }

  /**
   * { wallet, nonce } of an ESR key: the nonce is the version getState gives
   * at the head (session-commits.json idempotency.rule), read as esrVersion
   * reads it, by jsonText.numberOf's rule. The idempotency number of the
   * key's next save is that and 1: a save under any other number ends the
   * step or the task under task code 36, whose text names the next number.
   */
  async esrNonce({ key, enclaveAddress = null, enclaveWallet = null, registryAddress: given = null } = {}) {
    const { wallet, state } = await this.esrState('esrNonce', key, enclaveAddress || enclaveWallet, given);
    return { wallet, nonce: numberOf(String(state.version)) };
  }

  /**
   * Waits until the version of an ESR key in the state registry the PoX
   * names is above `sinceVersion`, and answers its state as esrVersion does.
   * Every `pollMs` the head is read, the PoX's registry at it and the state
   * at it; the pauses and the time-out count on the runner's clock. A read
   * the RPC does not serve, or that a replica answers for a block it does not
   * hold, is made again at the next interval (told at DEBUG); close() ends
   * the wait (ECError.CLOSED), and so does a PoX that names no registry
   * (stateRegistry.NoStateRegistry). Past `timeoutMs` it throws.
   *
   *   const { version } = await runner.esrVersion({ key, enclaveAddress });
   *   await runner.run(...);                      // a task that saves the key
   *   await runner.esrWaitForVersion({ key, sinceVersion: version, enclaveAddress });
   */
  async esrWaitForVersion({
    key, sinceVersion, enclaveAddress = null, enclaveWallet = null, registryAddress: given = null, timeoutMs = 120000, pollMs = 3000
  } = {}) {
    const call = 'esrWaitForVersion';
    refuseKey(call, key);
    if (this.localMode) throw new Error(`${call} is not available in LOCAL mode`);
    if (sinceVersion == null) throw new Error(`${call} requires sinceVersion`);
    const wallet = enclaveAddress || enclaveWallet || this.esrWallet(this.secureLockEnclave);
    if (!wallet) throw new Error(`${call} requires enclaveAddress (no previous run to learn it from)`);
    const since = BigInt(sinceVersion);
    const [pox, reads] = await this.poxReads();
    const deadline = this.clock.now() + timeoutMs / 1000;
    // The value of a read of the wait, null where it failed (told).
    const tried = async (read) => {
      try {
        return await read();
      } catch (error) {
        if (error.code === ECError.CLOSED) throw error;
        this.dispatchECEvent(`The state of ${JSON.stringify(key)} was not read (${providerMessage(error)})`, ECLog.DEBUG);
        return null;
      }
    };
    for (;;) {
      if (this.closed) throw runEnded();
      const found = await tried(() => headRegistry(reads, pox));
      if (found !== null) {
        const registry = this.namedRegistry(reads, call, found[1], given);
        const state = await tried(() => registry.state(found[0], wallet, key));
        if (state !== null && state.version > since) return stateAnswer(wallet, state);
      }
      if (this.clock.now() >= deadline) throw new Error(`The state of ${JSON.stringify(key)} did not pass version ${sinceVersion} within ${timeoutMs} ms`);
      await this.clock.sleep(pollMs / 1000);
    }
  }

  // The CID of the request's payload (kind 0x02) or input (0x03), sealed to
  // the trustedzone's suite-2 key bound to the request's account, chain, PoX
  // and challenge, through the storage of `record`'s request. A sealed file
  // above the bound of a file the terms read (checkTerms) is refused before
  // it is stored, requestTerms.LARGE_FILE its text, unless
  // options.allowLargeFiles, where that text is told and record.largeFiles
  // is set.
  async sealRequestFile(record, plaintext, kind) {
    const envelope = await sealEnvelope({
      kind,
      publicKey: record.trustedZone.keySet.publicKey,
      keyVersion: record.trustedZone.keySet.keyVersion,
      chainId: record.chainId,
      pox: record.pox,
      plaintext: utf8Bytes(String(plaintext)),
      account: record.account,
      challengeDigest: record.challenge.digest
    });
    const { terms } = record;
    if (envelope.length > terms.fileMaxBytes) {
      if (!terms.settings.allowLargeFiles) throw new TermsRefused(LARGE_FILE, `a sealed file of ${envelope.length} bytes, above ${terms.fileMaxBytes}`);
      this.dispatchECEvent(LARGE_FILE, ECLog.WARNING);
      record.largeFiles = true;
    }
    return record.storage.uploadToIPFS(envelope);
  }

  // Upload and read through a Kubo RPC API of the application's own (or the
  // public API with a writer token): the runner's storage from now on, which
  // each request it makes names, and to which a session's inputs are added.
  async initializeStorage(ipfsAddress, protocol, port, token) {
    const storage = new ipfsClient.Storage(this.clock);
    storage.initialize(ipfsAddress, protocol, port, token);
    this.storage = storage;
  }

  // Names the payload intake as the runner's storage, on a network whose
  // entry names its intake route (agentNetwork), else an Error: a storage
  // with no API of the caller's own, which reads through the gateways. No
  // intake serves a network of this release:
  // a run and a session are refused with it before anything is sent
  // (NO_STORAGE), and a session's input is not sent (session.NO_INPUT_STORAGE).
  initializePublicIntake() {
    if (!this.networkConfig || !this.networkConfig.agentNetwork) {
      throw new Error('initializePublicIntake: this network has no payload intake route');
    }
    const storage = new ipfsClient.Storage(this.clock);
    storage.initializeIntake();
    this.storage = storage;
  }


  // The network a run names, by the table's keys (enums.ECNetworkTable):
  // ('BLOXBERG', 'TESTNET'), or an -unsafe network such as
  // ('BLOXBERG', 'TESTNET_UNSAFE'), whose trustedzones run without a CAS, with
  // `contracts`, { pox, token }, for a deployment the table does not hold. It
  // sets the default trustedzone and the contracts; the chain stays the one
  // the constructor's word names, and a network of another word or chain is
  // refused, and so is any while a run of the runner is in flight
  // (SET_NETWORK_IN_FLIGHT). A 1.x word throws, naming the package that
  // serves it.
  async setNetwork(network, type, contracts = undefined) {
    if (this._runInFlight) throw new Error(SET_NETWORK_IN_FLIGHT);
    const entry = networkEntry(network, type);
    if (String(ECAddress[entry.networkKey].TESTNET_ADDRESS).toLowerCase() !== String(this.networkAddress).toLowerCase() ||
        (this.entry && this.entry.chainId !== entry.chainId)) {
      throw new Error(`setNetwork: ${entry.name} is not on the chain of this runner's address${this.entry ? ` (${this.entry.name})` : ''}`);
    }
    deploymentOf(entry, contracts);
    this.entry = entry;
    this.contracts = contracts;
    this.initializeContracts();
  }

  // trustedZoneEnclave: the trustedzone the securelock was built against, e.g.
  // etny-nodenithy-testnet for a nodenithy dApp. Default: the one setNetwork()
  // chose, else the network's pynithy trustedzone. A securelock published
  // without a CAS runs on the -unsafe network (setNetwork('BLOXBERG',
  // 'TESTNET_UNSAFE')) against an -unsafe trustedzone, and only there.
  async run(resources, secureLockEnclave, code, nodeAddress = '', trustedZoneEnclave = null, options = {}) {
    // options.inputData: the task's input dataset, a string the payload reads
    // as ___etny_data_set___ (ecld.input). options.v2 and the switches: the
    // settings of the request (requestTerms.settingsOf).
    const inputData = options.inputData == null ? null : options.inputData;
    if (inputData !== null && typeof inputData !== 'string') {
      throw new TypeError('options.inputData must be a string');
    }
    if (this.localMode) {
      this.beginRun();
      this.inputData = inputData;
      return this.runLocal(code);
    }
    // SERIALIZE concurrent run() calls on this instance: the status, the log
    // and the result a run reports are the runner's, and each call queues
    // and gets its own request, in submission order. For truly parallel tasks
    // use one runner instance per task (or per wallet).
    const previous = this._runQueue || Promise.resolve();
    let release;
    this._runQueue = new Promise((r) => { release = r; });
    const queued = previous !== null && this._runInFlight;
    if (queued) {
      this.dispatchECEvent('Another task is in flight on this runner -- queued; it will get its own order when the current one finishes.');
    }
    await previous.catch(() => {});
    this._runInFlight = true;
    try {
      this.beginRun();
      return await this._runExclusive(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, { ...options, inputData });
    } finally {
      this._runInFlight = false;
      release();
    }
  }

  /**
   * Start an INTERACTIVE SESSION task and return its handle. Same submission
   * flow and trustedzone selection as run() up to order approval, but the
   * request's input string names a session of suite 2 (v4s:), so the
   * enclaves stay alive for the order duration and take inputs and give
   * outputs as rows of the order's session. Resolves
   * once the order is approved (approveTask) and its handle made, and where
   * the approval's read held it PROCESSING session.CLOSE_BILLS is told at
   * WARNING; use the returned EthernityCloudSession to
   * sendInput / pollOutputs / close. The settings are run()'s.
   */
  async runSession(resources, secureLockEnclave, code, nodeAddress = '', trustedZoneEnclave = null, options = {}) {
    if (this.localMode) throw new Error('Sessions are not available in LOCAL mode');
    const previous = this._runQueue || Promise.resolve();
    let release;
    this._runQueue = new Promise((r) => { release = r; });
    await previous.catch(() => {});
    this._runInFlight = true;
    try {
      this.beginRun();
      const record = await this._submission(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options, true);
      await this.beforeRequest(record);
      await this.createRequest(record, code);
      const approved = await this.untilApproved(record);
      const processing = approved.status === ORDER_PROCESSING;
      if (processing) this.dispatchECEvent(`Session order ${record.orderId} is processing`);
      const session = await EthernityCloudSession.create(this, record, { block: approved.block, processing });
      if (processing) this.dispatchECEvent(CLOSE_BILLS(record.orderId, session.durationHours), ECLog.WARNING);
      return session;
    } catch (error) {
      this.handleError(error);
    } finally {
      this.releaseRequests();
      this._runInFlight = false;
      release();
    }
  }

  /**
   * The handle of a session order of this wallet, made in this process or
   * another: the order and its request read at one block, the head read
   * first (an id the PoX does not hold ends with chainReads.ReadReverted);
   * the account the signer's own (an Error for an order of another wallet);
   * the request's strings in its createdBlock, a session's by
   * getDORequestImages (an Error for a request of no session); its keys the
   * key ring gives under field 4 of its image string (else RequestError,
   * KEYS_NOT_HELD, naming the call that serves the order: keysNotHeld). The
   * trustedzone is field 2's name, held to the runner's network as a run's
   * is (holdTrustedZone: an Error before anything is approved or sent), and
   * its road is kept with the handle's record; the certificate and the key set its
   * inputs are sealed to are those of the build of that name under which
   * the session's start verifies (trustedZoneBuilds). The order named is
   * acted on, and no other: neither approveTask nor waitForOrder is called.
   * An order PROCESSING at that block, and one neither OPEN nor PROCESSING,
   * gets its handle and nothing is sent. With `approve` (true by default) an
   * OPEN order is approved (approveAttached): where it ends unapproved,
   * RequestError (ENDED_UNAPPROVED, what stands of its request) and no
   * handle; where the wallet's user refuses the approval, RequestError
   * (APPROVAL_REFUSED); where its end lies too near to run, it is rejected
   * and its request cancelled (rejectedTooNear: NoNodeError,
   * TOO_NEAR_CANCELLED; RequestError, TOO_NEAR_BOOKED, where a node's order
   * booked the request before the cancel; SendRefused, byWallet, where the
   * wallet's user refuses the rejection, nothing cancelled; where the
   * rejection or the cancel is not sent, for the fee ceiling or the node's
   * answer to its estimate, the error of reject or of cancelAvailable, which
   * names the request and says what stands), and its status decides where
   * the rejection does not stand. With `approve` false an OPEN order is
   * neither approved nor rejected, nothing is sent for it, NOT_APPROVED is
   * told at WARNING and the handle is made: it sends nothing while the order
   * holds no approval time (session.WAITS_FOR_APPROVAL; once the order has
   * ended so, endedUnapproved). Where the last read of the order's status
   * held it PROCESSING, session.CLOSE_BILLS is told at WARNING once the
   * handle is made. The handle reads the order's figures at a block not
   * below that read (EthernityCloudSession.create) and through the runner's
   * storage; without an IPFS API of the caller's own it sends no input
   * (session.NO_INPUT_STORAGE). Its handles() are the order's input rows.
   */
  async attachSession(orderId, { approve = true } = {}) {
    if (this.localMode) throw new Error('Sessions are not available in LOCAL mode');
    const [pox, reads] = await this.poxReads();
    const wallet = await this.pox.getSigner().getAddress();
    const head = await this.polled(() => reads.head());
    const order = await this.polled(() => reads.call(head.number, pox, '_getOrder', orderId), reads);
    const id = Number(order[2]);
    if (String(order[0]).toLowerCase() !== wallet.toLowerCase()) throw new Error(`Order ${orderId} is not of this wallet (${wallet}).`);
    const [strings, images] = await this.polled(async () => [
      await requestStrings(reads, pox, id, head.number),
      await reads.call(head.number, pox, 'getDORequestImages', id)
    ], reads);
    if (!images[3]) throw new Error(`Order ${orderId} is not a session's: its request ${id} names no session.`);
    const fields = String(strings[0]).split(':');
    this.holdTrustedZone(fields[2] || '');
    const record = this.newRecord({ secureLock: null, trustedZone: fields[2] || null, session: true });
    await this.requestBinding(record);
    await this.verifyProtocol(record);
    const cid = challengeOf(strings[0]);
    const pointer = ipfsClient.cidPointer(cid);
    record.secureLock.imageHash = fields[1] || null;
    record.challenge = { line: null, cid, digest: pointer ? pointer.digest : null };
    record.doRequestId = id;
    record.orderId = Number(orderId);
    record.node = order[1];
    const keys = cid ? await this.foundKeys(record) : null;
    if (!keys) throw await this.keysNotHeld(reads, head.number, id, record.orderId);
    [record.clientChallenge, record.seed] = [keys.clientChallenge, keys.seed];
    let read = { block: head.number, status: Number(await this.polled(() => reads.call(head.number, pox, 'getOrderStatus', orderId), reads)) };
    if (read.status === ORDER_OPEN && !approve) this.dispatchECEvent(NOT_APPROVED(record.orderId), ECLog.WARNING);
    else if (read.status === ORDER_OPEN) read = await this.approveAttached(reads, record);
    const processing = read.status === ORDER_PROCESSING;
    const session = await EthernityCloudSession.create(this, record, { block: read.block, processing });
    if (processing) this.dispatchECEvent(CLOSE_BILLS(record.orderId, session.durationHours), ECLog.WARNING);
    return session;
  }

  // attachSession()'s approval of the OPEN order of `record`, and of no
  // other: its status and orderApprovedAt read at one block, the head read
  // first, again and again. Answers { block, status } of the read at which
  // the order is PROCESSING, or neither OPEN nor PROCESSING with an approval
  // time (`Order <order> is approved.` told). Neither OPEN nor PROCESSING
  // with no approval time ends the call (endedUnapproved). An OPEN order
  // whose end lies too near to run (tooLate) is rejected and its request
  // cancelled (rejectedTooNear); where the rejection does not stand its
  // status decides at the next read, CHAIN_POLL_SECONDS later; a rejection
  // the wallet's user refuses ends the call with its SendRefused (byWallet),
  // and one that is not sent, the order OPEN, with reject's error. Any other
  // OPEN order has its request held to the challenge the attach read
  // (heldToRequest: a request whose id names another challenge ends the call
  // with its RequestError), and is approved (approve, which ends the call
  // where the wallet's user refuses it).
  async approveAttached(reads, record) {
    const pox = this.pox.getContract();
    const { orderId, doRequestId: id } = record;
    for (;;) {
      const head = await this.polled(() => reads.head());
      const [status, approvedAt] = await this.polled(async () => [
        Number(await reads.call(head.number, pox, 'getOrderStatus', orderId)),
        Number(await reads.call(head.number, pox, 'orderApprovedAt', orderId))
      ], reads);
      if (status === ORDER_PROCESSING || (status !== ORDER_OPEN && approvedAt !== 0)) {
        this.dispatchECEvent(`Order ${orderId} is approved.`);
        return { block: head.number, status };
      }
      if (status !== ORDER_OPEN) throw await this.endedUnapproved(reads, head.number, orderId, id);
      if (await this.tooLate(reads, record)) {
        const ended = await this.rejectedTooNear(reads, orderId, id, 'attachSession');
        if (ended !== null) throw ended;
        continue;
      }
      await this.heldToRequest(record, reads, head.number);
      await this.approve(record);
    }
  }

  // The RequestError of attachSession() where the OPEN order `orderId` of
  // request `requestId` ended unapproved, and of a send of a handle of such
  // an order (`ends` its clause, ENDED_UNAPPROVED's): ENDED_UNAPPROVED and
  // what stands of the request at `block` (requestStands).
  async endedUnapproved(reads, block, orderId, requestId, ends = undefined) {
    const stands = await this.requestStands(reads, block, orderId, requestId, true);
    return new RequestError(`${ENDED_UNAPPROVED(orderId, block, requestId, ends)}${stands}`, requestId, orderId);
  }

  // What stands at `block` of request `requestId`, a session's where
  // `session`, whose order `orderId` ended with no approval: ENDED_STANDS by
  // its status, AVAILABLE, BOOKED with the order orderOfDORequest names
  // (STAYS_BOOKED where that is `orderId`), or CANCELED with what came back
  // of its escrow (canceled).
  async requestStands(reads, block, orderId, requestId, session) {
    const pox = this.pox.getContract();
    const [status, placed] = await this.polled(async () => [
      await this.requestStatus(reads, block, requestId),
      Number((await reads.call(block, pox, 'orderOfDORequest', requestId))[1])
    ], reads);
    if (status === REQUEST_BOOKED && placed === Number(orderId)) return STAYS_BOOKED(orderId);
    const came = status === REQUEST_CANCELED ? (await this.canceled(reads, block, requestId)).came : null;
    return ENDED_STANDS[status](requestId, placed, came, session);
  }

  /**
   * The entries of listRequests({ hours }) that are session requests whose
   * order is PROCESSING: the sessions attachSession(orderId) takes up.
   */
  async listSessions({ hours } = {}) {
    return (await this.listRequests({ hours })).filter((entry) => entry.session && entry.orderStatus === ORDER_PROCESSING);
  }

  // The builds of the trustedzone `record` names, read at `block` through the
  // image registry the PoX names, each { hash, certificate } once, those of
  // `seen` passed over: the newest certified build first
  // (getLatestTrustedZoneImageCertPublicKey; none where the name has none),
  // then the name's list from index 0 (trustedZoneVersionsHash and
  // getTrustedZoneImageCertPublicKey) until the list's getter reverts past
  // its end. The list grows at its end and names no length.
  async *trustedZoneBuilds(record, block, seen = new Set()) {
    if (!record.contracts) await this.verifyProtocol(record);
    const registry = this.pox.at(record.contracts.imageRegistry, REGISTRY_ABI);
    const reads = this.chainReads();
    const { name } = record.trustedZone;
    const past = (error) => error && error.code === 'CALL_EXCEPTION';
    let newest = null;
    try {
      newest = await reads.call(block, registry, 'getLatestTrustedZoneImageCertPublicKey', name, VERSION);
    } catch (error) {
      if (!past(error)) throw error;
    }
    if (newest && !seen.has(newest[0])) {
      seen.add(newest[0]);
      yield { hash: newest[0], certificate: newest[1] };
    }
    for (let index = 0; ; index += 1) {
      let hash;
      try {
        hash = await reads.call(block, registry, 'trustedZoneVersionsHash', name, VERSION, index);
      } catch (error) {
        if (past(error)) return;
        throw error;
      }
      if (seen.has(hash)) continue;
      seen.add(hash);
      yield { hash, certificate: await reads.call(block, registry, 'getTrustedZoneImageCertPublicKey', hash) };
    }
  }

  // The trustedzone's suite-2 key set a request is sealed to: the gate of the
  // key sets of the securelock image `securelockHash` and the trustedzone
  // image `trustedzoneHash` (keySet.readKeySets) at `block`, through the image
  // registry and the key store `contracts` names (the PoX's,
  // verifyProtocol), on the -unsafe road where `unsafe` is true (the record's
  // trustedZone.unsafe), each read made again at `block` while the replica
  // that answers holds no such block (chainReads.ChainReads.at);
  // keySet.KeySetRefusedError where either fails.
  async keySetOf(contracts, block, securelockHash, trustedzoneHash, unsafe) {
    const reads = this.chainReads();
    return readKeySets({
      registry: this.pox.at(contracts.imageRegistry, REGISTRY_ABI),
      keyStore: () => resolveKeyStore(contracts.approvals, this.pox.getProvider(), block),
      securelockHash,
      trustedzoneHash,
      unsafe: unsafe === true,
      blockTag: block,
      read: (call) => reads.at(block, () => call())
    });
  }

  // What a run and a session's submission check before their request, and
  // the record their request starts from: the settings, the code, the input
  // and the storage (refused before anything is read: refuseRequest), the
  // network, the trustedzone, the node asked for, the wait for a node and
  // the wallet's connection.
  async _submission(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options, session) {
    const settings = settingsOf(resources, options, session);
    if (session) refuseSessionRows(settings);
    const inputData = session || options.inputData == null ? null : options.inputData;
    this.refuseRequest(code, inputData);
    // Disambiguate the shared word of the IoTeX and the LitVM testnets from
    // the live provider before any contract call depends on the PoX address.
    await this.resolveNetworkContext();
    this.pox.requireDeployment();
    const trustedZone = this.selectTrustedZone(trustedZoneEnclave);
    this.secureLockEnclave = secureLockEnclave;
    await this.connect();
    return this.newRecord({
      resources, settings, secureLock: secureLockEnclave, trustedZone, node: normalizeNodeAddress(nodeAddress), inputData, session,
      orderWaitSeconds: Number.isFinite(options.orderWaitSeconds) ? options.orderWaitSeconds : DEFAULT_ORDER_WAIT_SECONDS
    });
  }

  async _runExclusive(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options) {
    try {
      // Operator-side failures are resubmitted as a new DO request up to
      // maxRetries times; failures caused by the submitted code never retry.
      this.maxTaskRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 2;
      this.taskRetryDelayMs = Number.isInteger(options.retryDelayMs) ? options.retryDelayMs : 30000;
      const record = await this._submission(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, options, false);
      await this.processTask(code, {
        resources, settings: record.settings, secureLock: secureLockEnclave, trustedZone: record.trustedZone.name,
        node: record.requestedNode, inputData: record.inputData, session: false, orderWaitSeconds: record.orderWaitSeconds
      });
    } catch (error) {
      this.handleError(error);
    } finally {
      this.releaseRequests();
    }
  }

}

export default EthernityCloudRunner;
