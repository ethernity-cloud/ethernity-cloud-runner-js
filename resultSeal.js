// The customer's side of the seal of a suite-2 order's result
// (pox-smart-contract-litvm spec/result-seal.json): the result key pair the
// runner makes for a request, and the reading of result.txt, the lower-case
// hex of an envelope ECR2 to that key (HPKE base mode, KEM MLKEM768-X25519,
// HKDF-SHA384, AES-256-GCM; one message).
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
  bytesToHex,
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

// The reading of `resultTxt` for order `orderId` on chain `chainId` and PoX
// `pox` with the result key's `seed`, against `field2`, field 2 of the result
// string (the SHA-256 of the result in lower-case hex), by the tests of
// result-seal.json in their order: { why: null, result } with the result's
// UTF-8 text, or { why } with the first test that fails (hex, form, orderId,
// lengths, aead, checksum).
export const openResult = async (resultTxt, { orderId, seed, chainId, pox, field2 }) => {
  if (typeof resultTxt !== 'string' || !/^([0-9a-f]{2})*$/.test(resultTxt)) return { why: 'hex' };
  const b = hexToBytes(resultTxt);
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
  if (bytesToHex(await sha256(plaintext)) !== field2) return { why: 'checksum' };
  return { why: null, result: new TextDecoder().decode(plaintext) };
};
