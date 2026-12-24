// The rows of a suite-2 session (pox-smart-contract-litvm spec/session-rows.json,
// spec/matching.md section 20): the start's attestation, read by its DER
// signature, its length and its tag; output rows of version 2 (119 bytes),
// read by their length, their version and their tag at their position; the
// order's input rows, read as the trustedzone reads them; the runner's input
// rows of version 2 (114 bytes, 0x03 first) with their checksum and their
// tag, and its close row. No reader tests a row's signature: the PoX took it
// over the row and the fold of the commits the row carries, which the
// OutputRow log does not hold (signature.digestRule).
import { ethers } from 'ethers';
import jsrsasign from 'jsrsasign';
import { beBytes, bytesToHex, concatBytes, readBe, sha256, utf8Bytes } from './suite2Crypto.js';
import { inputTagMessage, outputTagMessage, startTagMessage, tag, tagVerifies } from './proofTags.js';

export const OUTPUT_ROW_BYTES = 119;
// An output row's bytes 0 to 86, its fields, which its tag covers
// (layouts.outputTagRule).
export const OUTPUT_BODY_BYTES = 87;
export const INPUT_ROW_BYTES = 114;
// An input row's bytes 0 to 81, which its tag covers (suite2Inputs.tagRule).
export const INPUT_BODY_BYTES = 82;
export const OUTPUT_ROW_VERSION = 0x02;
export const INPUT_ROW_VERSION = 0x03;
export const CLOSE_ROW_VERSION = 0x02;
export const CLOSE_ROW_BYTES = [9, 13];
export const TAG_BYTES = 32;
// session-rows.json outputStatus.
export const OUTPUT_STATUS = { 0: 'ok', 1: 'late', 2: 'error', 3: 'save' };
// The ack of an output row that answers no input, and the base of the ack of
// the answer of a predecessor's replay, 2^63 + its position
// (spec/output-seal.json rows.noInputAck, rows.replayAckBase).
export const NO_INPUT_ACK = 2n ** 64n - 1n;
export const REPLAY_ACK_BASE = 2n ** 63n;

// The statement of a start, in the statement form of a trustedzone's own
// statements (spec/reserved-prefixes.json statementForm): 0xFF, "ecld-stmt-1",
// 0x00 and the UTF-8 of etny-sw|<order>|<task wallet in lower case>.
export const startStatementBytes = (orderId, taskWallet) =>
  concatBytes(Uint8Array.of(0xff), utf8Bytes('ecld-stmt-1'), Uint8Array.of(0x00), utf8Bytes(`etny-sw|${BigInt(orderId)}|${taskWallet.toLowerCase()}`));

// Whether `der` is an ECDSA signature (SHA-256, DER) over `message` with the
// key of `keyPem`, the trustedzone's certificate or public key in PEM.
const derVerifies = (keyPem, message, der) => {
  try {
    const signature = new jsrsasign.KJUR.crypto.Signature({ alg: 'SHA256withECDSA' });
    signature.init(jsrsasign.KEYUTIL.getKey(keyPem));
    signature.updateHex(bytesToHex(message));
    return signature.verify(bytesToHex(der));
  } catch (e) {
    return false;
  }
};

// The first test a suite-2 start's attestation fails (spec/session-rows.json
// suite2Starts: der, the first 2 + DER[1] bytes verify as the trustedzone's
// signature of the start's statement; length, the attestation is exactly the
// DER signature and 32 bytes; tag, those 32 bytes are the start's tag), or
// null. `order` is { chainId, pox, orderId, taskWallet }.
export const startCheck = async ({ attestation, keyPem, key, order }) => {
  const derBytes = attestation.length >= 2 && attestation[0] === 0x30 ? 2 + attestation[1] : 0;
  if (derBytes === 0 || attestation.length < derBytes ||
    !derVerifies(keyPem, startStatementBytes(order.orderId, order.taskWallet), attestation.subarray(0, derBytes))) return 'der';
  if (attestation.length !== derBytes + TAG_BYTES) return 'length';
  return (await tagVerifies(key, startTagMessage(order), attestation.subarray(derBytes))) ? null : 'tag';
};

// The reading of an output row of a suite-2 session at `position`
// (spec/session-rows.json suite2Outputs, layouts.outputV2): { why } with the
// first test that fails (length, version, tag), or { why: null, ack, status,
// code, kind, digest, sha256, block } of its fields, the ack and the block as
// bigints of their 8 bytes, the status by outputStatus (status-<n> for
// another byte).
export const readOutputRow = async ({ row, position, key, order }) => {
  if (row.length !== OUTPUT_ROW_BYTES) return { why: 'length' };
  if (row[0] !== OUTPUT_ROW_VERSION) return { why: 'version' };
  if (!(await tagVerifies(key, outputTagMessage(order, position, row), row.subarray(OUTPUT_BODY_BYTES)))) return { why: 'tag' };
  return {
    why: null,
    ack: readBe(row, 1, 8),
    status: OUTPUT_STATUS[row[9]] || `status-${row[9]}`,
    code: Number(readBe(row, 10, 4)),
    kind: row[14],
    digest: row.subarray(15, 47),
    sha256: row.subarray(47, 79),
    block: readBe(row, 79, 8)
  };
};

// The reading of an input row of a suite-2 session of order `orderId`
// (spec/session-rows.json suite2Inputs.readingRule): its first byte first,
// then its length, the order, the pointer kind and the tag. { kind: 'input',
// seq, checksum, pointerKind, digest } of a row of 114 bytes with 0x03 first
// that names the order, with a pointer kind of 1 to 3 and a tag under `key`
// over the head of `order` ({ chainId, pox, orderId, taskWallet }) that
// verifies, seq a bigint; { kind: 'close', depth } of a row of 9 or 13 bytes
// with 0x02 first that names the order, depth its last four bytes (null in
// a row of 9); else { kind: null, why }, why one of length, version,
// otherOrder, pointerKind, tag.
export const readInputRow = async ({ row, key, order }) => {
  const orderId = BigInt(order.orderId);
  if (row.length >= 1 && row[0] === INPUT_ROW_VERSION) {
    if (row.length !== INPUT_ROW_BYTES) return { kind: null, why: 'length' };
    if (readBe(row, 9, 8) !== orderId) return { kind: null, why: 'otherOrder' };
    const pointerKind = row[49];
    if (pointerKind < 1 || pointerKind > 3) return { kind: null, why: 'pointerKind' };
    if (!(await tagVerifies(key, inputTagMessage(order, row), row.subarray(INPUT_BODY_BYTES)))) return { kind: null, why: 'tag' };
    return { kind: 'input', seq: readBe(row, 1, 8), checksum: row.subarray(17, 49), pointerKind, digest: row.subarray(50, 82) };
  }
  if (row.length >= 1 && row[0] === CLOSE_ROW_VERSION) {
    if (!CLOSE_ROW_BYTES.includes(row.length)) return { kind: null, why: 'length' };
    if (readBe(row, 1, 8) !== orderId) return { kind: null, why: 'otherOrder' };
    return { kind: 'close', depth: row.length === 13 ? Number(readBe(row, 9, 4)) : null };
  }
  return { kind: null, why: 'version' };
};

// The output head at a session's start: keccak256(abi.encode(
// "PoxSessions.start", chainId, pox, orderId, taskWallet, keccak256(attestation))).
export const startHead = ({ chainId, pox, orderId, taskWallet, attestation }) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
  ['string', 'uint256', 'address', 'uint256', 'address', 'bytes32'],
  ['PoxSessions.start', chainId, pox, orderId, taskWallet, ethers.keccak256(attestation)]
));

// A direction's head after `row`: keccak256(head || keccak256(row)).
export const foldHead = (head, row) => ethers.keccak256(ethers.concat([head, ethers.keccak256(row)]));

// The checksum of an input row of the runner, its bytes 17 to 48: the
// SHA-256 of the input's plaintext `plaintext` (spec/session-rows.json
// layouts.inputV2). It is computed here alone.
export const inputChecksum = (plaintext) => sha256(plaintext);

// The runner's input row of version 2: 0x03, seq (8), the order (8), the
// checksum of the input's plaintext (32, inputChecksum), the pointer kind
// and digest of its sealed object (1 and 32), and the row's tag (32): 114
// bytes.
export const inputRow = async ({ seq, checksum, kind, digest, key, order }) => {
  const fields = concatBytes(Uint8Array.of(INPUT_ROW_VERSION), beBytes(seq, 8), beBytes(order.orderId, 8), checksum, Uint8Array.of(kind), digest);
  return concatBytes(fields, await tag(key, inputTagMessage(order, fields)));
};

// The close row: 0x02 and the order (8), followed by the landing depth (4)
// where one is named.
export const closeRow = (orderId, depth = null) =>
  concatBytes(Uint8Array.of(CLOSE_ROW_VERSION), beBytes(orderId, 8), depth === null ? new Uint8Array(0) : beBytes(depth, 4));
