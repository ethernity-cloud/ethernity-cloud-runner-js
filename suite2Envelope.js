// The envelope ECE2 of a seal to an enclave's suite-2 key
// (pox-smart-contract-litvm spec/suite2-envelope.json): HPKE base mode with
// KEM MLKEM1024-P384, KDF HKDF-SHA384 and AEAD AES-256-GCM. The runner seals
// the client challenge (kind 0x01), the payload (0x02), the input (0x03) and
// each session input (0x04) to the trustedzone's key; a payload and an input
// name the sealing account, the chain, the PoX and the digest of the
// request's challenge line in their info (D304). The stored form of a
// challenge is one line, the canonical padded base64 of its envelope
// (spec/challenge-line.json), whose CID is the raw CIDv1 of the line's bytes
// and whose SHA-256 is the challenge digest (spec/challenge-binding.json).
import { Buffer } from 'buffer';
import { cidv1Raw } from './ipfs.js';
import {
  AEAD_AES_256_GCM,
  KDF_HKDF_SHA384,
  KEM_MLKEM1024_P384,
  KEMS,
  MODE_BASE,
  NT,
  addressBytes,
  aesGcmSeal,
  beBytes,
  concatBytes,
  encapsulate,
  keySchedule,
  nonceOf,
  randomBytes,
  sha256,
  suite2Label,
  utf8Bytes
} from './suite2Crypto.js';

export const ENVELOPE_MAGIC = 'ECE2';
export const ENVELOPE_FORMAT = 0x01;
export const HEADER_BYTES = 31;
export const CHUNK_BYTES = 1048576;
export const KIND = { challenge: 0x01, payload: 0x02, input: 0x03, sessionInput: 0x04 };
const CHUNKED = new Set([KIND.payload, KIND.input, KIND.sessionInput]);
const BOUND = new Set([KIND.payload, KIND.input]);
// A challenge's plaintext is 1 to 4,096 bytes (spec/suite2-envelope.json
// opener.lineBound).
export const CHALLENGE_MAX_BYTES = 4096;
// The one bound of a stored challenge line (spec/challenge-line.json).
export const CHALLENGE_LINE_MAX_BYTES = 65536;

// The envelope's bytes 0 to 30: magic, format, the suite's three ids, the
// mode, the kind, keyVersion (4), orderId (8), encLen (2) and ctLen (4).
export const envelopeHeader = ({ kind, keyVersion, orderId, ctLen }) => concatBytes(
  utf8Bytes(ENVELOPE_MAGIC),
  Uint8Array.of(ENVELOPE_FORMAT),
  beBytes(KEM_MLKEM1024_P384, 2),
  beBytes(KDF_HKDF_SHA384, 2),
  beBytes(AEAD_AES_256_GCM, 2),
  Uint8Array.of(MODE_BASE, kind),
  beBytes(keyVersion, 4),
  beBytes(orderId, 8),
  beBytes(KEMS[KEM_MLKEM1024_P384].encBytes, 2),
  beBytes(ctLen, 4)
);

// The info of a seal: "ecld-s2-seal" 0x00, chainId (32), pox (20) and the
// header's bytes 0 to 24, 90 bytes; for a payload and an input followed by
// the sealing account (20) and the challenge digest (32), 142 bytes.
export const sealInfo = ({ chainId, pox, header, account = null, challengeDigest = null }) => {
  const parts = [suite2Label('ecld-s2-seal'), beBytes(chainId, 32), addressBytes(pox), header.subarray(0, 25)];
  if (BOUND.has(header[12])) parts.push(addressBytes(account), challengeDigest);
  return concatBytes(...parts);
};

// The plaintext's chunks: 1,048,576 bytes each, the last 1 to 1,048,576 (an
// empty plaintext one empty chunk).
const chunksOf = (plaintext) => {
  if (plaintext.length === 0) return [plaintext];
  const out = [];
  for (let at = 0; at < plaintext.length; at += CHUNK_BYTES) out.push(plaintext.subarray(at, Math.min(at + CHUNK_BYTES, plaintext.length)));
  return out;
};

// The envelope of `plaintext` (bytes) as `kind` to the trustedzone's key
// `publicKey` (1,665 bytes) at `keyVersion`, for `orderId` (0 for kinds 0x01
// to 0x03), on chain `chainId` and PoX `pox`; a payload and an input also
// name `account` and `challengeDigest` (32 bytes). `randomness` is the
// encapsulation's 80 bytes, drawn from crypto.getRandomValues. Kind 0x01 is
// one message under the header as associated data; kinds 0x02 to 0x04 are
// sealed in chunks, each under the header and one byte, 0x01 on the last
// chunk and 0x00 on every other.
export const sealEnvelope = async ({
  kind, publicKey, keyVersion, orderId = 0, chainId, pox, plaintext, account = null, challengeDigest = null,
  randomness = randomBytes(KEMS[KEM_MLKEM1024_P384].randomnessBytes)
}) => {
  if (kind === KIND.challenge && (plaintext.length < 1 || plaintext.length > CHALLENGE_MAX_BYTES)) {
    throw new RangeError(`a challenge is 1 to ${CHALLENGE_MAX_BYTES} bytes`);
  }
  const chunks = CHUNKED.has(kind) ? chunksOf(plaintext) : [plaintext];
  const header = envelopeHeader({ kind, keyVersion, orderId, ctLen: plaintext.length + NT * chunks.length });
  const info = sealInfo({ chainId, pox, header, account, challengeDigest });
  const { enc, sharedSecret } = encapsulate(KEM_MLKEM1024_P384, publicKey, randomness);
  const { key, baseNonce } = await keySchedule(KEM_MLKEM1024_P384, sharedSecret, info);
  const sealed = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const aad = CHUNKED.has(kind) ? concatBytes(header, Uint8Array.of(i === chunks.length - 1 ? 1 : 0)) : header;
    sealed.push(await aesGcmSeal(key, nonceOf(baseNonce, i), aad, chunks[i]));
  }
  return concatBytes(header, enc, ...sealed);
};

// The stored line of a challenge's envelope: its canonical padded base64
// (RFC 4648 section 4), one line.
export const challengeLine = (envelope) => Buffer.from(envelope).toString('base64');

// The challenge line's CID, the raw CIDv1 (bafkrei) of its bytes, and its
// digest, their SHA-256, the digest the CID carries.
export const challengeLineRefs = async (line) => {
  const bytes = utf8Bytes(line);
  if (bytes.length > CHALLENGE_LINE_MAX_BYTES) throw new RangeError(`a challenge line is at most ${CHALLENGE_LINE_MAX_BYTES} bytes`);
  return { cid: cidv1Raw(bytes), digest: await sha256(bytes) };
};
