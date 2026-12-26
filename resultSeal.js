// The customer's side of the seal of a suite-2 order's result
// (pox-smart-contract-litvm spec/result-seal.json): the result key pair the
// runner makes for a request, and the reading of result.txt, the lower-case
// hex of an envelope ECR2 to that key (HPKE base mode, KEM MLKEM768-X25519,
// HKDF-SHA384, AES-256-GCM; one message). The trustedzone takes at most
// BACK_MAX_BYTES bytes of result from the securelock (handover.json
// objects.backMaxBytes), so a result.txt holds at most RESULT_TXT_MAX_BYTES.
import { unixfsCid } from './ipfs.js';
import { fixedTextOf } from './resultReport.js';
import { fieldIsDigest, resultDigest } from './taskDigest.js';
import {
  AEAD_AES_256_GCM,
  KDF_HKDF_SHA384,
  KEMS,
  KEM_MLKEM768_X25519,
  MODE_BASE,
  NT,
  addressBytes,
  aesGcmOpen,
  beBytes,
  concatBytes,
  decapsulate,
  hexToBytes,
  keySchedule,
  nonceOf,
  randomBytes,
  readBe,
  sha256,
  suite2Label,
  xwingKeyPair
} from './suite2Crypto.js';

export const RESULT_MAGIC = 'ECR2';
export const RESULT_HEADER_BYTES = 26;
const ENC_BYTES = KEMS[KEM_MLKEM768_X25519].encBytes;
export const BACK_MAX_BYTES = 8388608;
export const RESULT_TXT_MAX_BYTES = 2 * (RESULT_HEADER_BYTES + ENC_BYTES + BACK_MAX_BYTES + NT);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const isLowerHex = (c) => (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66);

// A new result key pair: a 32-byte seed of crypto.getRandomValues, the
// MLKEM768-X25519 decapsulation key, and its 1,216-byte public key.
export const newResultKey = () => xwingKeyPair(randomBytes(32));

// "ecld-s2-result-seal" 0x00, chainId (32), pox (20) and the envelope's
// bytes 0 to 19: 92 bytes.
export const resultSealInfo = ({ chainId, pox, header }) =>
  concatBytes(suite2Label('ecld-s2-result-seal'), beBytes(chainId, 32), addressBytes(pox), header.subarray(0, 20));

const formOk = (b) =>
  b.length >= RESULT_HEADER_BYTES &&
  String.fromCharCode(b[0], b[1], b[2], b[3]) === RESULT_MAGIC &&
  b[4] === 0x01 &&
  Number(readBe(b, 5, 2)) === KEM_MLKEM768_X25519 &&
  Number(readBe(b, 7, 2)) === KDF_HKDF_SHA384 &&
  Number(readBe(b, 9, 2)) === AEAD_AES_256_GCM &&
  b[11] === MODE_BASE;

// Whether the bytes `plaintext` are the UTF-8 of a fixed text under `code`
// (resultReport.fixedTextOf).
const fixedText = (plaintext, code) => {
  try {
    return fixedTextOf(code, utf8.decode(plaintext));
  } catch (error) {
    return false;
  }
};

// The reading of the bytes `resultTxt` (a Uint8Array) read where the stored
// result of order `orderId` on chain `chainId` and PoX `pox` names the CID
// `cid`, with the result key's `seed`, against `field2`, field 2 of the result
// string, by the reader's tests in their order (result-seal.json
// reader.tests): pointer, the bytes give `cid` by the pointer rule
// (ipfs.unixfsCid), a failure no answer yet; hex, lower-case hex of whole
// bytes; form, the magic, the format, kem_id, kdf_id, aead_id and mode;
// orderId, the order; lengths, encLen 1,120, ctLen at least 16 and the
// envelope's length; aead, decapsulation, the key schedule and the AEAD;
// checksum, `field2` is the result's digest of the plaintext under
// `resultDigestKey`, the result digest key of the request's client
// challenge, with the order's head, `taskWallet` the signer of the stored
// transaction (taskDigest.resultDigest), or, where `code` is not null (the
// task code of a stored result every test of which stands), the plaintext is
// a text of resultReport.FIXED_TEXTS under that code (fixedTextOf) and
// `field2` its SHA-256; utf8, the plaintext UTF-8, a byte order mark a
// character of it. Each digest is compared as its 32 bytes
// (taskDigest.fieldIsDigest). { why: null, result } with the result's text,
// or { why } with the first test that fails.
export const openResult = async (resultTxt, { cid, orderId, seed, chainId, pox, field2, resultDigestKey, taskWallet, code }) => {
  if (unixfsCid(resultTxt) !== cid) return { why: 'pointer' };
  if (resultTxt.length % 2 !== 0 || !resultTxt.every(isLowerHex)) return { why: 'hex' };
  const b = hexToBytes(new TextDecoder().decode(resultTxt));
  if (!formOk(b)) return { why: 'form' };
  if (readBe(b, 12, 8) !== BigInt(orderId)) return { why: 'orderId' };
  const ctLen = Number(readBe(b, 22, 4));
  if (Number(readBe(b, 20, 2)) !== ENC_BYTES || ctLen < NT || b.length !== RESULT_HEADER_BYTES + ENC_BYTES + ctLen) return { why: 'lengths' };
  const header = b.subarray(0, RESULT_HEADER_BYTES);
  let plaintext = null;
  try {
    const sharedSecret = decapsulate(KEM_MLKEM768_X25519, b.subarray(RESULT_HEADER_BYTES, RESULT_HEADER_BYTES + ENC_BYTES), seed);
    const { key, baseNonce } = await keySchedule(KEM_MLKEM768_X25519, sharedSecret, resultSealInfo({ chainId, pox, header }));
    plaintext = await aesGcmOpen(key, nonceOf(baseNonce, 0), header, b.subarray(RESULT_HEADER_BYTES + ENC_BYTES));
  } catch (e) {
    plaintext = null;
  }
  if (plaintext === null) return { why: 'aead' };
  const keyed = fieldIsDigest(field2, await resultDigest(resultDigestKey, { chainId, pox, orderId, taskWallet }, plaintext));
  if (!keyed && !(code !== null && fixedText(plaintext, code) && fieldIsDigest(field2, await sha256(plaintext)))) return { why: 'checksum' };
  try {
    return { why: null, result: utf8.decode(plaintext) };
  } catch (error) {
    return { why: 'utf8' };
  }
};
