// The digests of a suite-2 request and of its result (pox-smart-contract-litvm
// spec/proof-tags.json requestDigestKey, resultDigestKey, digest): each
// HMAC-SHA-256, all 32 bytes, under a key of the request's client challenge,
// made as the proof key is made (HKDF-SHA-256 of RFC 5869 over the
// challenge's bytes, a salt of 32 zero bytes, 32 bytes) with an info of its
// own. The request digest key keys the payload's and the input's digest in
// the request's strings (reserved-prefixes.json requestStrings), the result
// digest key field 2 of the order's result (result-fields.json v6t.field2).
// In a string a digest is 64 lower-case hex digits.
import { concatBytes, equalBytes, hexToBytes, hmac, suite2Label, utf8Bytes } from './suite2Crypto.js';
import { hkdfSha256, orderHead } from './proofTags.js';

const KEY_BYTES = 32;
const DIGEST_TEXT = /^[0-9a-f]{64}$/;
// The label of each role's digest in a request's strings.
const REQUEST_LABELS = { payload: 'ecld-s2-request-payload-digest', input: 'ecld-s2-request-input-digest' };

const digestKey = async (clientChallenge, label) =>
  (await hkdfSha256(utf8Bytes(clientChallenge), new Uint8Array(KEY_BYTES), suite2Label(label), KEY_BYTES)).okm;

// The request digest key of a client challenge: the info
// "ecld-s2-request-digest-key" 0x00.
export const requestDigestKey = (clientChallenge) => digestKey(clientChallenge, 'ecld-s2-request-digest-key');

// The result digest key of a client challenge: the info
// "ecld-s2-result-digest-key" 0x00.
export const resultDigestKey = (clientChallenge) => digestKey(clientChallenge, 'ecld-s2-result-digest-key');

// The digest of `plaintext` (bytes) in a request's string under the request
// digest key `key`, `role` 'payload' or 'input': HMAC-SHA-256 over the role's
// label, 0x00 and the plaintext (the label and 0x00 alone for an empty one).
export const requestDigest = (key, role, plaintext) => {
  const label = REQUEST_LABELS[role];
  if (!label) throw new TypeError(`a request's digest is the payload's or the input's, not ${JSON.stringify(role)}'s`);
  return hmac('SHA-256', key, concatBytes(suite2Label(label), plaintext));
};

// The digest of a result's bytes `bytes` under the result digest key `key`:
// HMAC-SHA-256 over the head of ecld-s2-result-digest of `order`
// ({ chainId, pox, orderId, taskWallet }, 102 bytes) and the bytes.
export const resultDigest = (key, order, bytes) => hmac('SHA-256', key, concatBytes(orderHead('ecld-s2-result-digest', order), bytes));

// Whether the string `field` is the digest `digest` (32 bytes), compared as
// its 32 bytes in full; a field that is not 64 lower-case hex digits is no
// digest and equals none.
export const fieldIsDigest = (field, digest) => typeof field === 'string' && DIGEST_TEXT.test(field) && equalBytes(hexToBytes(field), digest);

const KEY_TEXT = /^(0x)?[0-9a-fA-F]{64}$/;
const ADDRESS_TEXT = /^0x[0-9a-fA-F]{40}$/;

// The whole number `value`, a safe integer or a bigint, of 0 to `max`, as a
// bigint; null outside that form.
const wholeOf = (value, max) => {
  let n = null;
  if (typeof value === 'bigint') n = value;
  else if (Number.isSafeInteger(value)) n = BigInt(value);
  return n !== null && n >= 0n && n <= max ? n : null;
};

// Whether `field2` is field 2 of the result string over `text`, the result's
// digest of the text under the result digest key `resultDigestKey` with the
// head of order `orderId` on chain `chainId` and the PoX `pox`, its task
// wallet `taskWallet` (sessionOf(orderId)'s, the signer of the order's
// stored transaction): how a party that holds the key holds a result's text
// to field 2 (result-fields.json v6t.field2.readers), with no runner and no
// key store. `text` is a string, taken as its UTF-8, or a Uint8Array, taken
// as it stands; `resultDigestKey` 64 hex digits of either case, 0x before
// them or not, or 32 bytes; `pox` and `taskWallet` 0x and 40 hex digits;
// `orderId` a whole number of 0 to 2^64 - 1 and `chainId` one of 0 to
// 2^256 - 1, each a safe integer or a bigint. It answers of the keyed form alone: a fixed text of
// resultReport.FIXED_TEXTS under its code is told by its SHA-256 and needs
// no key. TypeError for an argument outside its form, but for `field2`: a
// field 2 that is not 64 lower-case hex digits answers false.
export const textIsField2 = async ({ text, field2, resultDigestKey: key, chainId, pox, orderId, taskWallet }) => {
  let bytes;
  if (typeof text === 'string') bytes = utf8Bytes(text);
  else if (text instanceof Uint8Array) bytes = text;
  else throw new TypeError('textIsField2 takes text, a string or a Uint8Array');
  let keyBytes;
  if (key instanceof Uint8Array && key.length === KEY_BYTES) keyBytes = key;
  else if (typeof key === 'string' && KEY_TEXT.test(key)) keyBytes = hexToBytes(key);
  else throw new TypeError('textIsField2 takes resultDigestKey, 64 hex digits, 0x before them or not, or 32 bytes');
  for (const [name, address] of [['pox', pox], ['taskWallet', taskWallet]]) {
    if (typeof address !== 'string' || !ADDRESS_TEXT.test(address)) throw new TypeError(`textIsField2 takes ${name}, 0x and 40 hex digits`);
  }
  const order = wholeOf(orderId, 2n ** 64n - 1n);
  if (order === null) throw new TypeError('textIsField2 takes orderId, a whole number of 0 to 2^64 - 1');
  const chain = wholeOf(chainId, 2n ** 256n - 1n);
  if (chain === null) throw new TypeError('textIsField2 takes chainId, a whole number of 0 to 2^256 - 1');
  return fieldIsDigest(field2, await resultDigest(keyBytes, { chainId: chain, pox, orderId: order, taskWallet }, bytes));
};
