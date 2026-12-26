// The reading of the stored object an output row of a suite-2 session points
// to (pox-smart-contract-litvm spec/output-seal.json): the lower-case hex of
// an envelope ECO2 to the result key of the order's challenge blob (HPKE base
// mode, KEM MLKEM768-X25519, HKDF-SHA384, AES-256-GCM; one message), sealed
// for the order and the row's position. The row's pointer names the object by
// the CID Kubo's add gives its bytes (one raw block up to 262,144 bytes, else
// a balanced UnixFS tree).
import { cidPointer, unixfsCid } from './ipfs.js';
import { outputRowDigest } from './proofTags.js';
import { BACK_MAX_BYTES } from './resultSeal.js';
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
  equalBytes,
  hexToBytes,
  keySchedule,
  nonceOf,
  readBe,
  suite2Label
} from './suite2Crypto.js';

export const OUTPUT_MAGIC = 'ECO2';
export const OUTPUT_HEADER_BYTES = 34;
const ENC_BYTES = KEMS[KEM_MLKEM768_X25519].encBytes;
// The most bytes of a stored object an output row names: the lower-case hex
// of an envelope of at most BACK_MAX_BYTES of plaintext (output-seal.json
// bounds).
export const OUTPUT_OBJECT_MAX_BYTES = 2 * (OUTPUT_HEADER_BYTES + ENC_BYTES + BACK_MAX_BYTES + NT);

// "ecld-s2-output-seal" 0x00, chainId (32), pox (20) and the envelope's bytes
// 0 to 27: 100 bytes.
export const outputSealInfo = ({ chainId, pox, header }) =>
  concatBytes(suite2Label('ecld-s2-output-seal'), beBytes(chainId, 32), addressBytes(pox), header.subarray(0, 28));

const formOk = (b) =>
  b.length >= OUTPUT_HEADER_BYTES &&
  String.fromCharCode(b[0], b[1], b[2], b[3]) === OUTPUT_MAGIC &&
  b[4] === 0x01 &&
  Number(readBe(b, 5, 2)) === KEM_MLKEM768_X25519 &&
  Number(readBe(b, 7, 2)) === KDF_HKDF_SHA384 &&
  Number(readBe(b, 9, 2)) === AEAD_AES_256_GCM &&
  b[11] === MODE_BASE;

// The reading of an output row's object (spec/output-seal.json reader.tests
// c to l), after the start's and the row's tests (a and b: session.js,
// sessionRows.js): `row` the row's fields (sessionRows
// readOutputRow), `object` the bytes served under the row's pointer (null
// where none were served), the order, the row's position, the chain and the
// PoX, the result key's `seed`, the order's proof key `key` and the task
// wallet its start names. { why: null, plaintext } of an object that opens;
// { why: null, plaintext: null } of a row with no object; else { why } with
// the first test that fails: pointerKind, pointer (the bytes served are not
// the object the row names: not an answer yet), hex, form, orderId,
// position, lengths, aead, checksum (the row's bytes 47 to 78 are not the
// output row's digest of the plaintext at its position, proofTags
// outputRowDigest, compared as its 32 bytes).
export const readOutputObject = async ({ row, object, orderId, position, chainId, pox, seed, key, taskWallet }) => {
  if (row.digest.every((b) => b === 0)) return { why: null, plaintext: null };
  if (row.kind !== 2 && row.kind !== 3) return { why: 'pointerKind' };
  const served = object === null ? null : cidPointer(unixfsCid(object));
  if (!served || served.kind !== row.kind || !equalBytes(served.digest, row.digest)) return { why: 'pointer' };
  const lowerHexDigit = (c) => (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66);
  if (object.length % 2 !== 0 || !object.every(lowerHexDigit)) return { why: 'hex' };
  const b = hexToBytes(new TextDecoder().decode(object));
  if (!formOk(b)) return { why: 'form' };
  if (readBe(b, 12, 8) !== BigInt(orderId)) return { why: 'orderId' };
  if (readBe(b, 20, 8) !== BigInt(position)) return { why: 'position' };
  const ctLen = Number(readBe(b, 30, 4));
  if (Number(readBe(b, 28, 2)) !== ENC_BYTES || ctLen < NT || b.length !== OUTPUT_HEADER_BYTES + ENC_BYTES + ctLen) return { why: 'lengths' };
  const header = b.subarray(0, OUTPUT_HEADER_BYTES);
  let plaintext = null;
  try {
    const sharedSecret = decapsulate(KEM_MLKEM768_X25519, b.subarray(OUTPUT_HEADER_BYTES, OUTPUT_HEADER_BYTES + ENC_BYTES), seed);
    const { key, baseNonce } = await keySchedule(KEM_MLKEM768_X25519, sharedSecret, outputSealInfo({ chainId, pox, header }));
    plaintext = await aesGcmOpen(key, nonceOf(baseNonce, 0), header, b.subarray(OUTPUT_HEADER_BYTES + ENC_BYTES));
  } catch (e) {
    plaintext = null;
  }
  if (plaintext === null) return { why: 'aead' };
  if (!equalBytes(await outputRowDigest(key, { chainId, pox, orderId, taskWallet }, position, plaintext), row.sha256)) return { why: 'checksum' };
  return { why: null, plaintext };
};
