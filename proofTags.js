// The tags of a suite-2 order and the digests of its rows' plaintexts
// (pox-smart-contract-litvm spec/proof-tags.json): HMAC-SHA-256 under the
// order's proof key, HKDF-SHA-256 of RFC 5869 over the client challenge's
// bytes with a salt of 32 zero bytes. Each tag's and each digest's message
// begins with the order's head: its label and 0x00, the chain id (32 bytes),
// the PoX (20), the order (8) and the task wallet its start names (20). The
// runner checks the start's tag, each output row's tag and digest and the
// result's tag, and writes each input row's digest and tag.
import { beBytes, addressBytes, concatBytes, equalBytes, hexToBytes, hmac, sha256, suite2Label, utf8Bytes } from './suite2Crypto.js';

const HASH_BYTES = 32;
// The pointer of a result that stores no object: 33 zero bytes.
export const NO_POINTER = new Uint8Array(33);

// HKDF of RFC 5869 with SHA-256: `length` bytes from `ikm` under `salt` and
// `info`.
export const hkdfSha256 = async (ikm, salt, info, length) => {
  const prk = await hmac('SHA-256', salt, ikm);
  const blocks = [];
  let t = new Uint8Array(0);
  for (let i = 1; blocks.length * HASH_BYTES < length; i += 1) {
    t = await hmac('SHA-256', prk, concatBytes(t, info, Uint8Array.of(i)));
    blocks.push(t);
  }
  return { prk, okm: concatBytes(...blocks).subarray(0, length) };
};

// The proof key of an order: 32 bytes of HKDF-SHA-256 over the client
// challenge's bytes (the challenge field of a two-field blob), a salt of 32
// zero bytes and the info "ecld-s2-proof-key" 0x00.
export const proofKey = async (clientChallenge) =>
  (await hkdfSha256(utf8Bytes(clientChallenge), new Uint8Array(HASH_BYTES), suite2Label('ecld-s2-proof-key'), HASH_BYTES)).okm;

// The head of an order's tag message for `label`.
export const orderHead = (label, { chainId, pox, orderId, taskWallet }) =>
  concatBytes(suite2Label(label), beBytes(chainId, 32), addressBytes(pox), beBytes(orderId, 8), addressBytes(taskWallet));

export const tag = (key, message) => hmac('SHA-256', key, message);

// The start's message: the head of ecld-s2-start, 94 bytes.
export const startTagMessage = (order) => orderHead('ecld-s2-start', order);

// An output row's message: the head of ecld-s2-output, the row's position (8)
// and its bytes 0 to 86, its block among them, 190 bytes
// (spec/session-rows.json layouts.outputTagRule).
export const outputTagMessage = (order, position, row) =>
  concatBytes(orderHead('ecld-s2-output', order), beBytes(position, 8), row.subarray(0, 87));

// An input row's message: the head of ecld-s2-input and its bytes 0 to 81,
// 176 bytes.
export const inputTagMessage = (order, row) => concatBytes(orderHead('ecld-s2-input', order), row.subarray(0, 82));

// An output row's digest, its bytes 47 to 78: HMAC-SHA-256 under the proof
// key `key` over the head of ecld-s2-output-digest, the row's position (8)
// and the output's plaintext (session-rows.json layouts.outputV2).
export const outputRowDigest = (key, order, position, plaintext) =>
  hmac('SHA-256', key, concatBytes(orderHead('ecld-s2-output-digest', order), beBytes(position, 8), plaintext));

// An input row's digest, its bytes 17 to 48: HMAC-SHA-256 under the proof key
// `key` over the head of ecld-s2-input-digest, the row's seq (8) and the
// input's plaintext (session-rows.json layouts.inputV2).
export const inputRowDigest = (key, order, seq, plaintext) =>
  hmac('SHA-256', key, concatBytes(orderHead('ecld-s2-input-digest', order), beBytes(seq, 8), plaintext));

// The result's message: the head of ecld-s2-result, the SHA-256 of the
// body's bytes `body` (the result string up to and without its last colon)
// and the 33 bytes of the pointer of the result's stored object (its kind,
// 1 byte, and its digest, 32 bytes; NO_POINTER where none is stored), 160
// bytes (spec/result-fields.json v6t.tagRule).
export const resultTagMessage = async (order, body, pointer) =>
  concatBytes(orderHead('ecld-s2-result', order), await sha256(body), pointer);

// Whether `given` is the tag of `message` under `key`, compared in full.
export const tagVerifies = async (key, message, given) => equalBytes(await tag(key, message), given);

// The reading of a suite-2 result string (spec/result-fields.json v6t
// readers): the first test that fails, 'form' (field 0 does not end in t, or
// the last field is not 64 lower-case hex digits) or 'tag' (the last field is
// not the tag of the body's UTF-8 bytes and `pointer` under `key`), or null.
export const v6tCheck = async (result, key, order, pointer) => {
  const fields = result.split(':');
  const last = fields[fields.length - 1];
  if (fields.length < 2 || !fields[0].endsWith('t') || !/^[0-9a-f]{64}$/.test(last)) return 'form';
  const body = utf8Bytes(result.slice(0, result.lastIndexOf(':')));
  return (await tagVerifies(key, await resultTagMessage(order, body, pointer), hexToBytes(last))) ? null : 'tag';
};
