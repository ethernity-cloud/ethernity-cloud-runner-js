// The client challenge of a suite-2 request (pox-smart-contract-litvm
// spec/challenge-blob.json): the text challenge=<64 hex>;resultkey=647a:<key>,
// the runner's 32-byte challenge in lower-case hex and the customer's
// MLKEM768-X25519 result key, 1,216 bytes in canonical padded base64 of 1,624
// characters; 1,714 bytes. The client challenge's bytes, which the task
// wallet's derivation and the proof key take, are the challenge field's 64
// characters.
import { Buffer } from 'buffer';
import { KEMS, KEM_MLKEM768_X25519 } from './suite2Crypto.js';

export const RESULT_KEY_KEM = '647a';
const RESULT_KEY_BYTES = KEMS[KEM_MLKEM768_X25519].publicKeyBytes;

// The blob of the runner's challenge `challenge` (64 lower-case hex digits)
// and the result key `resultPublicKey` (1,216 bytes).
export const challengeBlob = (challenge, resultPublicKey) => {
  if (!/^[0-9a-f]{64}$/.test(challenge)) throw new Error('the challenge field is 64 lower-case hex digits');
  if (resultPublicKey.length !== RESULT_KEY_BYTES) throw new Error(`a result key is ${RESULT_KEY_BYTES} bytes`);
  return `challenge=${challenge};resultkey=${RESULT_KEY_KEM}:${Buffer.from(resultPublicKey).toString('base64')}`;
};
