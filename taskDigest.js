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
