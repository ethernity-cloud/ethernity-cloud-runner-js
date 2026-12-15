// The client challenge of a suite-2 request (pox-smart-contract-litvm
// spec/challenge-blob.json): the text challenge=<64 hex>;resultkey=647a:<key>,
// the runner's 32-byte challenge in lower-case hex and the customer's
// MLKEM768-X25519 result key, 1,216 bytes in canonical padded base64 of 1,624
// characters; 1,714 bytes. A text that is exactly this grammar is a
// two-field blob; any other text is a one-field challenge, read whole. The
// client challenge's bytes, which the task wallet's derivation and the proof
// key take, are the challenge field's 64 characters of a two-field blob and
// the whole text of a one-field one.
import { Buffer } from 'buffer';
import { KEMS, KEM_MLKEM768_X25519 } from './suite2Crypto.js';

export const RESULT_KEY_KEM = '647a';
const RESULT_KEY_BYTES = KEMS[KEM_MLKEM768_X25519].publicKeyBytes;
const BLOB = /^challenge=([0-9a-f]{64});resultkey=647a:([A-Za-z0-9+/]{1622}==)$/;

// The blob of the runner's challenge `challenge` (64 lower-case hex digits)
// and the result key `resultPublicKey` (1,216 bytes).
export const challengeBlob = (challenge, resultPublicKey) => {
  if (!/^[0-9a-f]{64}$/.test(challenge)) throw new Error('the challenge field is 64 lower-case hex digits');
  if (resultPublicKey.length !== RESULT_KEY_BYTES) throw new Error(`a result key is ${RESULT_KEY_BYTES} bytes`);
  return `challenge=${challenge};resultkey=${RESULT_KEY_KEM}:${Buffer.from(resultPublicKey).toString('base64')}`;
};

// The reading of an opened challenge text by the grammar: { fields: 2,
// clientChallenge: the challenge field, resultKey: the key's bytes } for a
// two-field blob, else { fields: 1, clientChallenge: the whole text,
// resultKey: null }.
export const readChallengeText = (text) => {
  const m = BLOB.exec(text);
  if (m) {
    const key = Buffer.from(m[2], 'base64');
    if (key.length === RESULT_KEY_BYTES && key.toString('base64') === m[2]) {
      return { fields: 2, clientChallenge: m[1], resultKey: new Uint8Array(key) };
    }
  }
  return { fields: 1, clientChallenge: text, resultKey: null };
};
