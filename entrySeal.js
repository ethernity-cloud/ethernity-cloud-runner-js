// The entry of a request's keys in the key store: one form for both runners
// and the browser, the lower-case hex, with no line end, of
//   bytes 0 to 3   ECRK
//   byte 4         the form, 0x01
//   byte 5         0x01 sealed by a wallet's signature, 0x00 not sealed
//   bytes 6 to 25  the account
// and, not sealed, the client challenge (its 64 hex digits as 32 bytes) and
// the result key's seed (32), 90 bytes; sealed, the salt (32), the nonce (12)
// and 80 bytes of AES-256-GCM of the challenge and the seed with the tag
// behind, its associated data bytes 0 to 69 and the 32-byte digest the
// request's challenge CID names, 150 bytes. The key of a sealed entry is
// HKDF-SHA-256 of r || s of the wallet's EIP-191 signature of sealText
// (s the lower of s and n - s), under the entry's salt, the info
// ecld-result-key-file-1, 0x00 and the account's 20 bytes, 32 bytes. A
// reader takes one LF or one CR LF behind the hex and nothing else.
import { ethers } from 'ethers';
import { hkdfSha256 } from './proofTags.js';
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8Bytes } from './suite2Crypto.js';

const MAGIC = utf8Bytes('ECRK');
const FORM = 0x01;
const SEALED = 0x01;
const NOT_SEALED = 0x00;
const INFO_LABEL = utf8Bytes('ecld-result-key-file-1\u0000');
const HEADER_BYTES = 70;
export const SEALED_BYTES = 150;
export const NOT_SEALED_BYTES = 90;
const SIGNATURE_BYTES = 65;
const SIGNATURE_V = [27, 28, 0, 1];
const SECP256K1_ORDER = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
const ENTRY_TEXT = /^(?:[0-9a-f]{2})+$/;

export const otherAccount = (entry, runner) => `This entry is sealed for the wallet ${entry}; this runner holds ${runner}.`;
export const NOT_OPENED = "The wallet's signature does not open this entry.";

// An entry that does not open: why, in the words the customer is told.
export class EntryRefused extends Error {
  constructor(message) {
    super(message);
    this.name = 'EntryRefused';
  }
}

// The text the wallet `account` signs, its signature the secret of its
// entries.
export const sealText = (account) => 'Ethernity Cloud result keys, version 1\n\nThis signature unlocks the keys that open your task results. '
  + 'It sends no transaction and costs no gas. Give it only to an application you trust with your results.'
  + `\n\nAccount: ${String(account).toLowerCase()}`;

// r || s of a signature (65 bytes, hex or bytes) of sealText(account), s the
// lower of s and n - s: 64 bytes. EntryRefused for a signature of another
// length, of another v, or that recovers to another account.
export const signatureSecret = (signature, account) => {
  const bytes = typeof signature === 'string' ? ethers.getBytes(signature) : Uint8Array.from(signature);
  if (bytes.length !== SIGNATURE_BYTES || !SIGNATURE_V.includes(bytes[64])) {
    throw new EntryRefused(`The wallet's signature is not 65 bytes of r, s and v: ${bytes.length} bytes.`);
  }
  const s = BigInt(ethers.hexlify(bytes.subarray(32, 64)));
  const high = s > SECP256K1_ORDER - s;
  const low = ethers.getBytes(ethers.toBeHex(high ? SECP256K1_ORDER - s : s, 32));
  // The signature (r, n - s) recovers with the other parity of v.
  const parity = (bytes[64] >= 27 ? bytes[64] - 27 : bytes[64]) ^ (high ? 1 : 0);
  let signer;
  try {
    signer = ethers.verifyMessage(sealText(account), ethers.hexlify(concatBytes(bytes.subarray(0, 32), low, Uint8Array.of(27 + parity))));
  } catch (error) {
    throw new EntryRefused(`The wallet's signature recovers to no account (${error.message}).`);
  }
  if (signer.toLowerCase() !== String(account).toLowerCase()) {
    throw new EntryRefused(`The wallet's signature is of the account ${signer.toLowerCase()}, not ${String(account).toLowerCase()}.`);
  }
  return concatBytes(bytes.subarray(0, 32), low);
};

// The key of an entry: HKDF-SHA-256 of `secret` (signatureSecret) under
// `salt`, the info INFO_LABEL and the account's 20 bytes, 32 bytes.
export const entryKey = async (secret, salt, account) =>
  (await hkdfSha256(secret, salt, concatBytes(INFO_LABEL, hexToBytes(String(account).slice(2))), 32)).okm;

const header = (account, sealed) => concatBytes(MAGIC, Uint8Array.of(FORM, sealed ? SEALED : NOT_SEALED), hexToBytes(String(account).toLowerCase().slice(2)));

const aes = async (key) => globalThis.crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);

// The text of the entry of `clientChallenge` and `seed` sealed for `account`
// under `secret`, bound to `digest` (the digest of the request's challenge
// CID); `salt` and `nonce` random where not given.
export const sealedEntry = async (account, clientChallenge, seed, digest, secret, salt = randomBytes(32), nonce = randomBytes(12)) => {
  const head = concatBytes(header(account, true), salt, nonce);
  const key = await aes(await entryKey(secret, salt, account));
  const sealed = new Uint8Array(await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: concatBytes(head, digest), tagLength: 128 },
    key,
    concatBytes(hexToBytes(clientChallenge), seed)
  ));
  return bytesToHex(concatBytes(head, sealed));
};

// The text of the entry of `clientChallenge` and `seed` of `account`, not
// sealed.
export const plainEntry = (account, clientChallenge, seed) => bytesToHex(concatBytes(header(account, false), hexToBytes(clientChallenge), seed));

// The bytes of an entry's text, null for a text of no entry's form.
const entryBytes = (text) => {
  let hex = String(text);
  if (hex.endsWith('\r\n')) hex = hex.slice(0, -2);
  else if (hex.endsWith('\n')) hex = hex.slice(0, -1);
  if (!ENTRY_TEXT.test(hex)) return null;
  const data = hexToBytes(hex);
  if (![SEALED_BYTES, NOT_SEALED_BYTES].includes(data.length) || bytesToHex(data.subarray(0, 4)) !== bytesToHex(MAGIC) || data[4] !== FORM) return null;
  if (!((data[5] === SEALED && data.length === SEALED_BYTES) || (data[5] === NOT_SEALED && data.length === NOT_SEALED_BYTES))) return null;
  return data;
};

// The account an entry's text names, null for a text of no entry's form.
export const entryAccount = (text) => {
  const data = entryBytes(text);
  return data === null ? null : `0x${bytesToHex(data.subarray(6, 26))}`;
};

// Whether an entry's text is sealed, null for a text of no entry's form.
export const entrySealed = (text) => {
  const data = entryBytes(text);
  return data === null ? null : data[5] === SEALED;
};

// The keys of the entry `text` of `account`, bound to `digest`, opened under
// `secret` where it is sealed: { account, clientChallenge, seed, sealed }.
// EntryRefused for a text of no entry's form, an entry of another account
// (otherAccount), and a sealed entry the secret does not open (NOT_OPENED)
// or none is given for.
export const openEntry = async (text, account, digest, secret) => {
  const data = entryBytes(text);
  if (data === null) throw new EntryRefused('The entry is of no form of the key store.');
  const named = `0x${bytesToHex(data.subarray(6, 26))}`;
  if (named !== String(account).toLowerCase()) throw new EntryRefused(otherAccount(named, String(account).toLowerCase()));
  if (data[5] === NOT_SEALED) return { account: named, clientChallenge: bytesToHex(data.subarray(26, 58)), seed: data.slice(58, 90), sealed: false };
  if (!secret) throw new EntryRefused(NOT_OPENED);
  const salt = data.subarray(26, 58);
  const nonce = data.subarray(58, 70);
  let plain;
  try {
    const key = await aes(await entryKey(secret, salt, named));
    plain = new Uint8Array(await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: concatBytes(data.subarray(0, HEADER_BYTES), digest), tagLength: 128 },
      key,
      data.subarray(HEADER_BYTES)
    ));
  } catch (error) {
    throw new EntryRefused(NOT_OPENED);
  }
  return { account: named, clientChallenge: bytesToHex(plain.subarray(0, 32)), seed: plain.slice(32, 64), sealed: true };
};
