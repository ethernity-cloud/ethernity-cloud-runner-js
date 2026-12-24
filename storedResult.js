// The stored result of an order (pox-smart-contract-litvm
// spec/result-fields.json storedGrammar, v6t and v6): the bytes a node adds
// with _addResultToOrderV2 and the PoX logs in its OrderResult, read as the
// validators' members read them, byte for byte, nothing trimmed and no byte
// after the transaction decoded:
//
//     stored = "v3:" "0x" 1*( hexdig hexdig ) [ ":" rest ]
//
// The hex run, lower-case and of at most MAX_TRANSACTION_BYTES bytes, is one
// canonical RLP list of the nine items of a legacy transaction signed by the
// task wallet over the call _addResultToOrder(uint256 orderId, string
// result), read by its bytes with no ABI; the rest is the CID of the result's
// stored object (result.txt) where the order stores one.
//
// readResult reads a stored result for an order in the members' order
// (READ_TESTS): the grammar, the order, the PoX the transaction is sent to and
// its chain (0 beside the network's), the signer (the task wallet the client
// challenge and the result's field 3 derive), the form of a suite-2 result
// and its tag over the pointer of the CID after the transaction, its
// twenty-two fields, then the task code. The fields of the result string are
// read by position: closingPosition its fields 18 and 19 and runBlock its
// field 20, on a suite-2 result of twenty-two fields or more with its tag,
// and statedRows its fields 10, 9 and 15.
import { ethers } from 'ethers';
import { cidPointer } from './ipfs.js';
import { numberOf } from './jsonText.js';
import { NO_POINTER, proofKey, v6tCheck } from './proofTags.js';
import { bytesToHex, concatBytes } from './suite2Crypto.js';
import { generateWallet } from './utils.js';

// What the grammar reads (storedGrammar.statuses).
export const DECODED = 'decoded';
export const NOT_V3 = 'notV3';
export const NO_TRANSACTION = 'noTransaction';
export const OTHER_ORDER = 'otherOrder';
export const NO_CODE = 'noCode';
// The tests of readResult, in their order.
export const READ_TESTS = [NOT_V3, NO_TRANSACTION, OTHER_ORDER, 'pox', 'chain', 'signer', 'form', 'tag', 'fields', NO_CODE];
// The fields of a suite-2 result string the runner reads, its tag the last:
// a shorter one holds no run's block (v6.run.members absent).
export const RESULT_FIELDS = 22;
export const MAX_TRANSACTION_BYTES = 4096;
export const UINT64_MAX = 2n ** 64n - 1n;
const SECP256K1_HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
// The selector of _addResultToOrder(uint256,string), the call of the
// transaction a trustedzone signs for a result.
export const ADD_RESULT_SELECTOR = Uint8Array.of(0x14, 0xe9, 0xf3, 0x84);
// Field 20, the run's block, is read from a suite-2 result of twenty-two
// fields or more with its tag; fields 18 and 19, the closing position, from
// one of twenty or more; field 11 is the session's status, 0f on a plain
// task. Fields 10, 9 and 15 state the output rows of the order the run
// staged (result-fields.json v6.plainTaskRows and its session request's
// alike): their count, their head and the time the last of them landed.
export const RUN_FIELD = 20;
const CLOSE_FIELDS = [18, 19];
const CLOSING_READ_FIELDS = 20;
export const SESSION_STATUS_FIELD = 11;
export const PLAIN_STATUS = '0f';
export const OUTPUTS_FIELD = 10;
export const OUTPUT_HEAD_FIELD = 9;
const LANDED_AT_FIELD = 15;
const UINT32_MAX = 2n ** 32n - 1n;
const HEAD_TEXT = /^[0-9a-f]{64}$/;

const COLON = 0x3a;
const isLowerHex = (c) => (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66);
const isDigit = (c) => c >= '0' && c <= '9';
const big = (bytes) => (bytes.length === 0 ? 0n : BigInt(`0x${bytesToHex(bytes)}`));
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// [isList, offset, length] of the RLP item of `b` at `at` in canonical form,
// null otherwise: the short form below 56 bytes, the long form with no leading
// zero byte from 56 on, and a single byte below 0x80 written as itself, never
// as a one-byte string.
const rlpItem = (b, at) => {
  if (at >= b.length) return null;
  const c = b[at];
  if (c < 0x80) return [false, at, 1];
  const isList = c >= 0xc0;
  const short = isList ? c - 0xc0 : c - 0x80;
  let off;
  let length;
  if (short <= 55) {
    off = at + 1;
    length = short;
    if (!isList && length === 1 && (off >= b.length || b[off] < 0x80)) return null;
  } else {
    const n = short - 55;
    if (at + 1 + n > b.length || b[at + 1] === 0) return null;
    const stated = big(b.subarray(at + 1, at + 1 + n));
    if (stated < 56n || stated > BigInt(b.length)) return null;
    length = Number(stated);
    off = at + 1 + n;
  }
  if (off + length > b.length) return null;
  return [isList, off, length];
};

const rlpListHeader = (length) => {
  if (length <= 55) return Uint8Array.of(0xc0 + length);
  const size = ethers.getBytes(ethers.toBeHex(length));
  return concatBytes(Uint8Array.of(0xf7 + size.length), size);
};

const rlpInteger = (value) => {
  const data = value === 0n ? new Uint8Array(0) : ethers.getBytes(ethers.toBeHex(value));
  if (data.length === 1 && data[0] < 0x80) return data;
  return concatBytes(Uint8Array.of(0x80 + data.length), data);
};

// What the grammar reads from the stored result `stored` (its bytes, a
// Uint8Array, as the OrderResult log holds them) for order `orderId`:
// { status, orderId, code, signer, to, chainId, result, rest }. notV3 for
// bytes that do not begin v3:; noTransaction for bytes outside the grammar,
// or whose run is not one canonical RLP list of the nine items of a legacy
// transaction (to empty or 20 bytes; v, r and s of at most 8, 32 and 32
// bytes; v 27, 28 or 35 and above; s at most half the curve's order) signed
// over items 0 to 5 (with the chain id, 0 and 0 for EIP-155) and calling
// exactly _addResultToOrder(an order below 2^64, a valid UTF-8 string); else
// otherOrder for another order, noCode where field 1 of the result string is
// not a run of ASCII digits, and decoded with that task code (at most 2^64 -
// 1). For a transaction: its order (a bigint), its signer and its `to` (lower
// case, 0x; null for an empty to), its chain id (a bigint, 0 for v 27 or 28),
// its result string, and `rest`, the bytes after the transaction's colon
// (null where no colon follows it); the code a bigint where decoded, else
// null.
export const readStored = (stored, orderId) => {
  const s = stored;
  const none = { status: NO_TRANSACTION, orderId: null, code: null, signer: null, to: null, chainId: null, result: null, rest: null };
  if (s.length < 3 || s[0] !== 0x76 || s[1] !== 0x33 || s[2] !== COLON) return { ...none, status: NOT_V3 };
  if (s.length < 5 || s[3] !== 0x30 || s[4] !== 0x78) return none;
  const end = s.indexOf(COLON, 5);
  const run = end < 0 ? s.subarray(5) : s.subarray(5, end);
  if (run.length % 2 !== 0 || run.length / 2 > MAX_TRANSACTION_BYTES || !run.every(isLowerHex)) return none;
  const raw = ethers.getBytes(`0x${new TextDecoder().decode(run)}`);
  const top = rlpItem(raw, 0);
  if (top === null || !top[0] || top[1] + top[2] !== raw.length) return none;
  const items = [];
  for (let at = top[1]; at < raw.length;) {
    const item = rlpItem(raw, at);
    if (items.length === 9 || item === null || item[0]) return none;
    items.push(item);
    at = item[1] + item[2];
  }
  if (items.length !== 9) return none;
  const itemBytes = (i) => raw.subarray(items[i][1], items[i][1] + items[i][2]);
  if ((items[3][2] !== 0 && items[3][2] !== 20) || items[6][2] > 8 || items[7][2] > 32 || items[8][2] > 32) return none;
  const v = big(itemBytes(6));
  const r = big(itemBytes(7));
  const sigS = big(itemBytes(8));
  let chainId;
  let recid;
  let suffix;
  if (v >= 35n) {
    chainId = (v - 35n) / 2n;
    recid = Number((v - 35n) % 2n);
    suffix = concatBytes(rlpInteger(chainId), Uint8Array.of(0x80, 0x80));
  } else if (v === 27n || v === 28n) {
    chainId = 0n;
    recid = Number(v - 27n);
    suffix = new Uint8Array(0);
  } else {
    return none;
  }
  if (sigS > SECP256K1_HALF_ORDER) return none;
  const body = concatBytes(raw.subarray(top[1], items[5][1] + items[5][2]), suffix);
  const digest = ethers.keccak256(concatBytes(rlpListHeader(body.length), body));
  let signer;
  try {
    signer = ethers.recoverAddress(digest, { r: ethers.toBeHex(r, 32), s: ethers.toBeHex(sigS, 32), yParity: recid }).toLowerCase();
  } catch (error) {
    return none;
  }
  const data = itemBytes(5);
  if (data.length < 100 || !ADD_RESULT_SELECTOR.every((byte, i) => data[i] === byte)) return none;
  const called = big(data.subarray(4, 36));
  const length = big(data.subarray(68, 100));
  if (called > UINT64_MAX || big(data.subarray(36, 68)) !== 0x40n || length > BigInt(data.length)) return none;
  const n = Number(length);
  if (data.length !== 100 + Math.ceil(n / 32) * 32 || data.subarray(100 + n).some((byte) => byte !== 0)) return none;
  let text;
  try {
    text = utf8.decode(data.subarray(100, 100 + n));
  } catch (error) {
    return none;
  }
  const to = items[3][2] ? `0x${bytesToHex(itemBytes(3))}` : null;
  const read = { orderId: called, code: null, signer, to, chainId, result: text, rest: end < 0 ? null : s.subarray(end + 1) };
  if (called !== BigInt(orderId)) return { status: OTHER_ORDER, ...read };
  const fields = text.split(':');
  if (fields.length < 2 || fields[1] === '' || ![...fields[1]].every(isDigit)) return { status: NO_CODE, ...read };
  const code = BigInt(fields[1]);
  return { status: DECODED, ...read, code: code > UINT64_MAX ? UINT64_MAX : code };
};

// The CID the rest after the transaction names: a CIDv1 of codec raw or
// dag-pb over sha2-256 in its canonical lower-case base32 spelling of 59
// characters, the bytes it decodes to encoded again being the text
// (ipfs.cidPointer); null for any other rest and for none.
export const storedCid = (rest) => {
  if (rest === null || rest === undefined || rest.some((byte) => byte >= 0x80)) return null;
  const text = new TextDecoder().decode(rest);
  return cidPointer(text) === null ? null : text;
};

// The 33 bytes of the pointer of `cid` (storedCid's): its kind (2 for a raw
// block, 3 for a dag-pb root) and its digest; NO_POINTER for none.
export const pointerOf = (cid) => {
  if (cid === null || cid === undefined) return NO_POINTER;
  const { kind, digest } = cidPointer(cid);
  return concatBytes(Uint8Array.of(kind), digest);
};

// The reading of the stored result `stored` (its bytes) of order `orderId` on
// the PoX `pox` of chain `chainId`, whose request's client challenge is
// `clientChallenge`, in the order of READ_TESTS: { why, read, code, cid },
// `why` the first test that fails (null where every one stands), `read` the
// grammar's reading, `code` the task code (a bigint) where every test
// stands, `cid` the CID of the result's stored object the stored result
// names (null where it names none). The tests: the grammar (notV3,
// noTransaction); the order (otherOrder); the transaction's `to` the PoX,
// compared without case (pox); its chain id 0 or `chainId` (chain); its
// signer the task wallet the client challenge and the result's field 3
// derive (signer); the result's form and its tag under the order's proof key
// over the pointer of the CID after the transaction (form, tag); at least
// RESULT_FIELDS fields (fields); its task code (noCode).
export const readResult = async (stored, orderId, chainId, pox, clientChallenge) => {
  const read = readStored(stored, orderId);
  const cid = storedCid(read.rest);
  const failed = (why) => ({ why, read, code: null, cid });
  if (read.status === NOT_V3 || read.status === NO_TRANSACTION || read.status === OTHER_ORDER) return failed(read.status);
  if (read.to === null || read.to !== String(pox).toLowerCase()) return failed('pox');
  if (read.chainId !== 0n && read.chainId !== BigInt(chainId)) return failed('chain');
  const fields = read.result.split(':');
  const wallet = fields.length > 3 ? generateWallet(clientChallenge, fields[3]) : null;
  if (!wallet || wallet.toLowerCase() !== read.signer) return failed('signer');
  const order = { chainId, pox, orderId, taskWallet: read.signer };
  const why = await v6tCheck(read.result, await proofKey(clientChallenge), order, pointerOf(cid));
  if (why !== null) return failed(why);
  if (fields.length < RESULT_FIELDS) return failed('fields');
  if (read.status === NO_CODE) return failed(NO_CODE);
  return { why: null, read, code: read.code, cid };
};

// The test plain decimal field `text` fails, null where it is one of at most
// `maximum`: empty; leadingZero (a 0 followed by anything); notDigit (a
// character other than 0 to 9); aboveMax.
export const fieldRefusal = (text, maximum = UINT64_MAX) => {
  if (text === '') return 'empty';
  if (text[0] === '0' && text.length > 1) return 'leadingZero';
  if (![...text].every(isDigit)) return 'notDigit';
  if (BigInt(text) > maximum) return 'aboveMax';
  return null;
};

// A field of the result string outside its form: { invalid: { field, why } },
// its index and the test it fails (fieldRefusal's; absent for a result too
// short to hold it; rowsWithoutBlock, sessionDisagrees, pairWithoutSession of
// the closing position).
const refused = (field, why) => ({ invalid: { field, why } });

// The closing position of the result whose fields are `fields`, on a
// session request or not (its metadata3 names a session): null for fewer
// than twenty fields and for the pair 0 and 0; else { closeBlock, closeRows }
// (bigints) of fields 18 and 19, plain decimal at most 2^64 - 1, field 11 a
// session status on a session request and 0f on another, closeBlock 0 only
// with closeRows 0, and no pair under 0f; { invalid } for an invalid form.
export const closingPosition = (fields, sessionRequest) => {
  if (fields.length < CLOSING_READ_FIELDS) return null;
  for (const index of CLOSE_FIELDS) {
    const why = fieldRefusal(fields[index]);
    if (why) return refused(index, why);
  }
  const status = fields[SESSION_STATUS_FIELD];
  if ((status === PLAIN_STATUS) === sessionRequest) return refused(SESSION_STATUS_FIELD, 'sessionDisagrees');
  const closeBlock = BigInt(fields[18]);
  const closeRows = BigInt(fields[19]);
  if (closeBlock === 0n && closeRows !== 0n) return refused(18, 'rowsWithoutBlock');
  if (status === PLAIN_STATUS && closeBlock !== 0n) return refused(SESSION_STATUS_FIELD, 'pairWithoutSession');
  if (closeBlock === 0n) return null;
  return { closeBlock, closeRows };
};

// The output rows the result whose fields are `fields` states:
// { outputsCounted, field 10, a plain decimal of at most 2^32 - 1;
// outputHead, field 9, 64 lower-case hex digits; landedAt, field 15, a plain
// decimal of at most 2^64 - 1 }, each null where its field is absent or
// outside its form, each number by jsonText.numberOf's rule.
export const statedRows = (fields) => {
  const plain = (index, maximum) => (fields.length > index && fieldRefusal(fields[index], maximum) === null ? numberOf(fields[index]) : null);
  return {
    outputsCounted: plain(OUTPUTS_FIELD, UINT32_MAX),
    outputHead: fields.length > OUTPUT_HEAD_FIELD && HEAD_TEXT.test(fields[OUTPUT_HEAD_FIELD]) ? fields[OUTPUT_HEAD_FIELD] : null,
    landedAt: plain(LANDED_AT_FIELD, UINT64_MAX)
  };
};

// Field 20, the number of the run's block (a bigint), of the result whose
// body (the fields before a suite-2 result's tag) is `body`: 0 for no run;
// { invalid } for a body of twenty fields or fewer, a suite-2 result of fewer
// than twenty-two (absent), and for a field outside the form of fields 15 to
// 19.
export const runBlock = (body) => {
  if (body.length <= RUN_FIELD) return refused(RUN_FIELD, 'absent');
  const why = fieldRefusal(body[RUN_FIELD]);
  return why ? refused(RUN_FIELD, why) : BigInt(body[RUN_FIELD]);
};
