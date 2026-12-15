// The primitives of suite 2 (pox-smart-contract-litvm spec/proof-tags.json,
// spec/suite2-envelope.json, spec/result-seal.json): bytes, SHA-256, HMAC,
// AES-256-GCM and randomness of Web Crypto (globalThis.crypto, in browsers and
// in Node.js from 19.0.0); HPKE's key schedule with HKDF-SHA384 (RFC 9180
// section 5.1, draft-ietf-hpke-hpke-03); the hybrid KEMs of @noble/post-quantum
// (MLKEM1024-P384, HPKE kem_id 0x0051; MLKEM768-X25519, kem_id 0x647a); the
// modulus check of an ML-KEM encapsulation key (FIPS 203 section 7.2) and the
// test of a P-384 point.
import { ml_kem1024_p384 as mlkem1024P384, ml_kem768_x25519 as mlkem768X25519 } from '@noble/post-quantum/hybrid.js';

export const KEM_MLKEM1024_P384 = 0x0051;
export const KEM_MLKEM768_X25519 = 0x647a;
export const KDF_HKDF_SHA384 = 0x0002;
export const AEAD_AES_256_GCM = 0x0002;
export const MODE_BASE = 0x00;
const NH = 48;
const NK = 32;
const NN = 12;
export const NT = 16;

// Each KEM: the library's implementation, the bytes of its encapsulation and
// public key, and the bytes of encapsulation randomness it takes.
export const KEMS = {
  [KEM_MLKEM1024_P384]: { kem: mlkem1024P384, encBytes: 1665, publicKeyBytes: 1665, randomnessBytes: 80 },
  [KEM_MLKEM768_X25519]: { kem: mlkem768X25519, encBytes: 1120, publicKeyBytes: 1216, randomnessBytes: 64 }
};

/* ----------------------------------------------------------------- bytes */

const encoder = new TextEncoder();

export const utf8Bytes = (text) => encoder.encode(text);

export const concatBytes = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

// `value` (a number or a bigint, at least 0) as `length` bytes, unsigned
// big-endian; a value that does not fit throws.
export const beBytes = (value, length) => {
  let v = BigInt(value);
  if (v < 0n) throw new RangeError(`${value} is negative`);
  const out = new Uint8Array(length);
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n) throw new RangeError(`${value} does not fit in ${length} bytes`);
  return out;
};

// The bytes `bytes[at..at+length)` read as an unsigned big-endian bigint.
export const readBe = (bytes, at, length) => {
  let v = 0n;
  for (let i = at; i < at + length; i += 1) v = (v << 8n) | BigInt(bytes[i]);
  return v;
};

export const bytesToHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

// The bytes of a hex string, with or without 0x; throws on any other text.
export const hexToBytes = (hex) => {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (!/^([0-9a-fA-F]{2})*$/.test(h)) throw new Error('not a hex string of whole bytes');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
};

// The 20 bytes of an address of 40 hex digits after 0x, any case.
export const addressBytes = (address) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`${address} is not an address`);
  return hexToBytes(address);
};

// Whether two byte strings are equal, comparing every byte whatever the
// first difference.
export const equalBytes = (a, b) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
};

// An ASCII label of suite 2 followed by the byte 0x00 (proof-tags.json labels).
export const suite2Label = (label) => concatBytes(utf8Bytes(label), new Uint8Array(1));

/* ------------------------------------------------------------ Web Crypto */

const subtle = () => globalThis.crypto.subtle;

// `length` bytes of crypto.getRandomValues.
export const randomBytes = (length) => {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
};

export const sha256 = async (bytes) => new Uint8Array(await subtle().digest('SHA-256', bytes));

// HMAC under `hash` ('SHA-256' or 'SHA-384'). Web Crypto takes no key of zero
// bytes; HMAC pads a key shorter than the block with zero bytes, so the
// empty key and the key of one zero byte give the same HMAC.
export const hmac = async (hash, key, message) => {
  const k = await subtle().importKey('raw', key.length === 0 ? new Uint8Array(1) : key, { name: 'HMAC', hash }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', k, message));
};

// AES-256-GCM with a 16-byte tag: the ciphertext followed by the tag.
export const aesGcmSeal = async (key, nonce, aad, plaintext) => {
  const k = await subtle().importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  return new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 }, k, plaintext));
};

// The plaintext of `ciphertext` (the ciphertext followed by its tag), or null
// where the tag does not verify.
export const aesGcmOpen = async (key, nonce, aad, ciphertext) => {
  if (ciphertext.length < NT) return null;
  const k = await subtle().importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  try {
    return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 }, k, ciphertext));
  } catch (e) {
    return null;
  }
};

/* ------------------------------------------------------------------ HPKE */

const suiteId = (kemId) => concatBytes(utf8Bytes('HPKE'), beBytes(kemId, 2), beBytes(KDF_HKDF_SHA384, 2), beBytes(AEAD_AES_256_GCM, 2));

const labeledExtract = (kemId, salt, label, ikm) =>
  hmac('SHA-384', salt, concatBytes(utf8Bytes('HPKE-v1'), suiteId(kemId), utf8Bytes(label), ikm));

const labeledExpand = async (kemId, prk, label, info, length) => {
  const labeled = concatBytes(beBytes(length, 2), utf8Bytes('HPKE-v1'), suiteId(kemId), utf8Bytes(label), info);
  const blocks = [];
  let t = new Uint8Array(0);
  for (let i = 1; blocks.length * NH < length; i += 1) {
    t = await hmac('SHA-384', prk, concatBytes(t, labeled, Uint8Array.of(i)));
    blocks.push(t);
  }
  return concatBytes(...blocks).subarray(0, length);
};

// HPKE's KeySchedule in mode base (no PSK) over the KEM `kemId`, HKDF-SHA384
// and AES-256-GCM: { key, baseNonce }.
export const keySchedule = async (kemId, sharedSecret, info) => {
  const empty = new Uint8Array(0);
  const pskIdHash = await labeledExtract(kemId, empty, 'psk_id_hash', empty);
  const infoHash = await labeledExtract(kemId, empty, 'info_hash', info);
  const context = concatBytes(Uint8Array.of(MODE_BASE), pskIdHash, infoHash);
  const secret = await labeledExtract(kemId, sharedSecret, 'secret', empty);
  return {
    key: await labeledExpand(kemId, secret, 'key', context, NK),
    baseNonce: await labeledExpand(kemId, secret, 'base_nonce', context, NN)
  };
};

// The nonce of message `seq` of a context: base_nonce XOR seq, 12 bytes.
export const nonceOf = (baseNonce, seq) => {
  const counter = beBytes(seq, NN);
  return baseNonce.map((b, i) => b ^ counter[i]);
};

/* ------------------------------------------------------------------ KEMs */

// Encapsulation to `publicKey` with the KEM's randomness: { enc, sharedSecret }.
export const encapsulate = (kemId, publicKey, randomness) => {
  const { cipherText, sharedSecret } = KEMS[kemId].kem.encapsulate(publicKey, randomness);
  return { enc: cipherText, sharedSecret };
};

// The shared secret of encapsulation `enc` under the decapsulation key
// `secretKey`, the KEM's 32-byte seed.
export const decapsulate = (kemId, enc, secretKey) => KEMS[kemId].kem.decapsulate(enc, secretKey);

// The key pair of an MLKEM768-X25519 decapsulation key, a 32-byte seed:
// { seed, publicKey } with the 1,216-byte public key.
export const xwingKeyPair = (seed) => {
  if (seed.length !== 32) throw new Error('an MLKEM768-X25519 seed is 32 bytes');
  return { seed, publicKey: mlkem768X25519.keygen(seed).publicKey };
};

/* ----------------------------------------------------------- key checks */

const ML_KEM_Q = 3329;

// FIPS 203 section 7.2: every 12-bit coefficient of ek[0:384k] is below q,
// so ByteEncode12(ByteDecode12(ek[0:384k])) equals ek[0:384k].
export const modulusCheck = (ek, k) => {
  for (let i = 0; i < 384 * k; i += 3) {
    const a = ek[i] | ((ek[i + 1] & 0x0f) << 8);
    const b = (ek[i + 1] >> 4) | (ek[i + 2] << 4);
    if (a >= ML_KEM_Q || b >= ML_KEM_Q) return false;
  }
  return true;
};

// P-384 (SEC 2 secp384r1): y^2 = x^3 - 3x + b over the field of prime p; its
// cofactor is 1, so a point on the curve is a point of the group.
const P384_P = 2n ** 384n - 2n ** 128n - 2n ** 96n + 2n ** 32n - 1n;
const P384_B = 0xb3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aefn;

// Whether `point` is 97 bytes: 0x04 and two coordinates below the field
// prime of a point on P-384.
export const p384PointCheck = (point) => {
  if (point.length !== 97 || point[0] !== 0x04) return false;
  const x = readBe(point, 1, 48);
  const y = readBe(point, 49, 48);
  if (x >= P384_P || y >= P384_P) return false;
  return (y * y - (x * x * x - 3n * x + P384_B)) % P384_P === 0n;
};
