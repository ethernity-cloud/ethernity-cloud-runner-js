// The tags of a suite-2 order (pox-smart-contract-litvm spec/proof-tags.json):
// HMAC-SHA-256 under the order's proof key, HKDF-SHA-256 of RFC 5869 over the
// client challenge's bytes with a salt of 32 zero bytes. Each tag's message
// begins with the order's head: its label and 0x00, the chain id (32 bytes),
// the PoX (20), the order (8) and the task wallet its start names (20). The
// runner checks the start's tag, each output row's tag and the result's tag,
// and tags the input rows it writes.
import { beBytes, addressBytes, concatBytes, equalBytes, hmac, sha256, suite2Label, utf8Bytes } from './suite2Crypto.js';

const HASH_BYTES = 32;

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
// and its bytes 0 to 78, 182 bytes.
export const outputTagMessage = (order, position, row) =>
  concatBytes(orderHead('ecld-s2-output', order), beBytes(position, 8), row.subarray(0, 79));

// An input row's message: the head of ecld-s2-input and its bytes 0 to 81,
// 176 bytes.
export const inputTagMessage = (order, row) => concatBytes(orderHead('ecld-s2-input', order), row.subarray(0, 82));

// The result's message: the head of ecld-s2-result and the SHA-256 of the
// result's body, 127 bytes.
export const resultTagMessage = async (order, body) => concatBytes(orderHead('ecld-s2-result', order), await sha256(utf8Bytes(body)));

// Whether `given` is the tag of `message` under `key`, compared in full.
export const tagVerifies = async (key, message, given) => equalBytes(await tag(key, message), given);

// The reading of a suite-2 result string (spec/result-fields.json v6t): the
// first test that fails, 'form' (field 0 does not end in t, or the last field
// is not 64 lower-case hex digits) or 'tag' (the last field is not the tag of
// the body, the string up to its last colon), or null.
export const v6tCheck = async (result, key, order) => {
  const at = result.lastIndexOf(':');
  const field0 = result.split(':')[0];
  const last = at < 0 ? '' : result.slice(at + 1);
  if (!field0.endsWith('t') || !/^[0-9a-f]{64}$/.test(last)) return 'form';
  const given = Uint8Array.from(last.match(/../g), (h) => parseInt(h, 16));
  return (await tagVerifies(key, await resultTagMessage(order, result.slice(0, at)), given)) ? null : 'tag';
};
