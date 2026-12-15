// The rows of a suite-2 session (pox-smart-contract-litvm spec/session-rows.json,
// spec/matching.md section 20): the start's attestation, read by its DER
// signature, its length and its tag; output rows of version 2 (111 bytes),
// read by their length, their version and their tag at their position, and
// signed by the task wallet over the output digest; the runner's input rows
// of version 2 (114 bytes, 0x03 first) with their tag, and its close row.
import { ethers } from 'ethers';
import jsrsasign from 'jsrsasign';
import { beBytes, bytesToHex, concatBytes, readBe, utf8Bytes } from './suite2Crypto.js';
import { inputTagMessage, outputTagMessage, startTagMessage, tag, tagVerifies } from './proofTags.js';

export const OUTPUT_ROW_BYTES = 111;
export const INPUT_ROW_BYTES = 114;
export const OUTPUT_ROW_VERSION = 0x02;
export const INPUT_ROW_VERSION = 0x03;
export const CLOSE_ROW_VERSION = 0x02;
export const TAG_BYTES = 32;
export const OUTPUT_STATUS = { 0: 'ok', 1: 'late', 2: 'error' };
// The ack of an output row that answers no input (spec/output-seal.json rows.noInput).
export const NO_INPUT_ACK = 2n ** 64n - 1n;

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
// (spec/session-rows.json suite2Outputs): { why } with the first test that
// fails (length, version, tag), or { why: null, ack, status, code, kind,
// digest, sha256 } of its fields.
export const readOutputRow = async ({ row, position, key, order }) => {
  if (row.length !== OUTPUT_ROW_BYTES) return { why: 'length' };
  if (row[0] !== OUTPUT_ROW_VERSION) return { why: 'version' };
  if (!(await tagVerifies(key, outputTagMessage(order, position, row), row.subarray(79)))) return { why: 'tag' };
  return {
    why: null,
    ack: readBe(row, 1, 8),
    status: OUTPUT_STATUS[row[9]] || `status-${row[9]}`,
    code: Number(readBe(row, 10, 4)),
    kind: row[14],
    digest: row.subarray(15, 47),
    sha256: row.subarray(47, 79)
  };
};

// The output digest the task wallet signs: keccak256(abi.encode(
// "PoxSessions.output", chainId, pox, orderId, position, keccak256(row))).
export const outputDigest = ({ chainId, pox, orderId, position, row }) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
  ['string', 'uint256', 'address', 'uint256', 'uint256', 'bytes32'],
  ['PoxSessions.output', chainId, pox, orderId, position, ethers.keccak256(row)]
));

// The signer of an output row: the EIP-191 signature `signature` of its
// output digest's 32 bytes; null for a signature that recovers no address.
export const outputSigner = (digest, signature) => {
  try {
    return ethers.verifyMessage(ethers.getBytes(digest), signature);
  } catch (e) {
    return null;
  }
};

// The output head at a session's start: keccak256(abi.encode(
// "PoxSessions.start", chainId, pox, orderId, taskWallet, keccak256(attestation))).
export const startHead = ({ chainId, pox, orderId, taskWallet, attestation }) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
  ['string', 'uint256', 'address', 'uint256', 'address', 'bytes32'],
  ['PoxSessions.start', chainId, pox, orderId, taskWallet, ethers.keccak256(attestation)]
));

// A direction's head after `row`: keccak256(head || keccak256(row)).
export const foldHead = (head, row) => ethers.keccak256(ethers.concat([head, ethers.keccak256(row)]));

// The runner's input row of version 2: 0x03, seq (8), the order (8), the
// SHA-256 of the input's plaintext (32), the pointer kind and digest of its
// sealed object (1 and 32), and the row's tag (32): 114 bytes.
export const inputRow = async ({ seq, checksum, kind, digest, key, order }) => {
  const fields = concatBytes(Uint8Array.of(INPUT_ROW_VERSION), beBytes(seq, 8), beBytes(order.orderId, 8), checksum, Uint8Array.of(kind), digest);
  return concatBytes(fields, await tag(key, inputTagMessage(order, fields)));
};

// The close row: 0x02 and the order (8), followed by the landing depth (4)
// where one is named.
export const closeRow = (orderId, depth = null) =>
  concatBytes(Uint8Array.of(CLOSE_ROW_VERSION), beBytes(orderId, 8), depth === null ? new Uint8Array(0) : beBytes(depth, 4));
