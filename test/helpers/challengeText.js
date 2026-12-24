// The reading of an opened challenge text by the grammar of
// pox-smart-contract-litvm spec/challenge-blob.json, as a trustedzone reads
// it: a text that is exactly challenge=<64 hex>;resultkey=647a:<key>, the key
// 1,216 bytes in canonical padded base64, is a two-field blob; any other text
// is a one-field challenge, read whole. The client challenge's bytes are the
// challenge field's 64 characters of a two-field blob and the whole text of a
// one-field one.
import { Buffer } from 'buffer';
import { RESULT_KEY_KEM } from '../../challengeBlob.js';
import { KEMS, KEM_MLKEM768_X25519 } from '../../suite2Crypto.js';

const RESULT_KEY_BYTES = KEMS[KEM_MLKEM768_X25519].publicKeyBytes;
const BLOB = new RegExp(`^challenge=([0-9a-f]{64});resultkey=${RESULT_KEY_KEM}:([A-Za-z0-9+/]+={0,2})$`);

// { fields: 2, clientChallenge: the challenge field, resultKey: the key's
// bytes } for a two-field blob, else { fields: 1, clientChallenge: the whole
// text, resultKey: null }.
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
