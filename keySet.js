// An image's suite-2 key set and the runner's gate before a request
// (pox-smart-contract-litvm spec/key-set.json; MATCHING-DESIGN.md D303, D306,
// D308). The Image Registry (ECImageRegistryV4) holds a securelock image's
// key set by imageKeySet(hash, 2) and a trustedzone image's by
// trustedZoneImageKeySet(hash, 2); the validators' members record the SHA-256
// of a session's value in their key store under the session's name followed
// by /keyset/2. Before it seals anything the runner reads both images' values
// and holds each to the checks K1 to K7 in their order (on the -unsafe road
// K1 to K5, with no session name and no record read); it seals to the
// trustedzone value's key at its keyVersion where both pass, and refuses the
// request otherwise: an image with no key set takes no order.
import { ethers } from 'ethers';
import { KEM_MLKEM1024_P384, equalBytes, hexToBytes, modulusCheck, p384PointCheck, readBe, sha256, utf8Bytes } from './suite2Crypto.js';

export const SUITE2 = 2;
export const KEY_SET_BYTES = 1677;
const PUBLIC_KEY_AT = 12;
const MLKEM1024_COEFFICIENT_BYTES = 1536;
const SESSION_NAME_MAX_BYTES = 247;

// The ABI fragments of the reads (ECImageRegistryV4 and IPoxApprovals at
// pox-smart-contract-litvm c7e8f4a9; the ValidatorRegistry's keyStore() and
// CasKeyStore's identityKey at ethernity-cas d5bf498).
export const REGISTRY_KEY_SET_ABI = [
  'function imageKeySet(string ipfsHash, uint8 suite) view returns (bytes)',
  'function trustedZoneImageKeySet(string ipfsHash, uint8 suite) view returns (bytes)',
  'function getImageSession(string ipfsHash) view returns (string)',
  'function getTrustedZoneImageSession(string ipfsHash) view returns (string)'
];
export const POX_APPROVALS_ABI = ['function approvalsAddress() view returns (address)'];
export const APPROVALS_REGISTRY_ABI = ['function registry() view returns (address)'];
export const VALIDATOR_REGISTRY_KEY_STORE_ABI = ['function keyStore() view returns (address)'];
export const KEY_STORE_ABI = ['function identityKey(string name) view returns (uint32 version, bytes publicKey, uint64 recordedAt)'];

// The record's name of a session's suite-2 key set.
export const keySetRecordName = (session) => `${session}/keyset/2`;

// The first of K1 to K5 that `value` (the registry's bytes) fails, or null.
export const valueCheck = (value) => {
  if (value.length === 0) return 'K1';
  if (value.length !== KEY_SET_BYTES || String.fromCharCode(value[0], value[1], value[2], value[3]) !== 'ECKS' || value[4] !== 0x01 || value[5] !== SUITE2) return 'K2';
  if (Number(readBe(value, 10, 2)) !== KEM_MLKEM1024_P384) return 'K3';
  const key = value.subarray(PUBLIC_KEY_AT);
  if (!p384PointCheck(key.subarray(key.length - 97)) || !modulusCheck(key.subarray(0, MLKEM1024_COEFFICIENT_BYTES), 4)) return 'K4';
  if (readBe(value, 6, 4) < 1n) return 'K5';
  return null;
};

// The first of K1 to K7 that a value, the session name of its entry and the
// key store's record at the record's name ({ version, key } with the key's
// bytes) fail, or null; with `unsafe`, the first of K1 to K5.
export const keySetCheck = async ({ value, session, record, unsafe = false }) => {
  const why = valueCheck(value);
  if (why || unsafe) return why;
  const name = utf8Bytes(session);
  if (name.length < 1 || name.length > SESSION_NAME_MAX_BYTES || session.includes('/')) return 'K6';
  if (Number(record.version) === 0) return 'K7a';
  if (BigInt(record.version) !== readBe(value, 6, 4) || !equalBytes(record.key, await sha256(value))) return 'K7b';
  return null;
};

// The key a runner seals to and its keyVersion, from a value that passed.
export const keySetKey = (value) => ({ publicKey: value.subarray(PUBLIC_KEY_AT), keyVersion: Number(readBe(value, 6, 4)) });

const WHY = {
  K1: 'holds no suite-2 key set in the Image Registry, so it takes no order',
  K2: 'holds a key set that is not a suite-2 key set of 1,677 bytes (K2)',
  K3: 'holds a key set whose KEM is not MLKEM1024-P384 (K3)',
  K4: 'holds a key set whose public key is not a valid MLKEM1024-P384 key (K4)',
  K5: 'holds a key set whose keyVersion is 0 (K5)',
  K6: 'names a session that takes no key-set record: not 1 to 247 bytes, or holding / (K6)',
  K7a: 'holds a key set the validators have not recorded (K7a)',
  K7b: 'holds a key set that is not the one the validators recorded (K7b)'
};

// What the customer is told of a refused request: each refused image with
// why, and that nothing was sealed or sent.
export const keySetRefusal = ({ securelock, trustedzone }) => {
  const parts = [];
  if (securelock.why) parts.push(`the dApp's securelock image ${securelock.hash} ${WHY[securelock.why]}`);
  if (trustedzone.why) parts.push(`the trustedzone image ${trustedzone.hash} ${WHY[trustedzone.why]}`);
  return `No request was sent and nothing was sealed: ${parts.join('; ')}. A PoX 2.0 network serves an image only where its suite-2 key set stands in the Image Registry and, but on an -unsafe network, matches the validators' record.`;
};

export class KeySetRefusedError extends Error {
  constructor(outcome) {
    super(keySetRefusal(outcome));
    this.name = 'KeySetRefusedError';
    this.securelock = outcome.securelock.why;
    this.trustedzone = outcome.trustedzone.why;
  }
}

// The outcome of one image: its value read from the registry, and on the
// attested road, once K1 to K5 hold, its entry's session name and the key
// store's record of it; { why, value }.
const imageOutcome = async ({ value, session, record, unsafe }) => {
  const v = hexToBytes(await value());
  let why = valueCheck(v);
  if (!why && !unsafe) {
    const s = await session();
    why = await keySetCheck({ value: v, session: s, record: await record(s), unsafe });
  }
  return { why, value: v };
};

// The runner's gate (key-set.json readers.runner): reads the securelock
// image's and the trustedzone image's values through `registry` (an ethers
// contract of REGISTRY_KEY_SET_ABI) and, on the attested road, their session
// names and the records of the key store `keyStore()` resolves to (an ethers
// contract of KEY_STORE_ABI). Returns { publicKey, keyVersion } of the
// trustedzone's value where both pass; throws KeySetRefusedError otherwise.
export const readKeySets = async ({ registry, keyStore = null, securelockHash, trustedzoneHash, unsafe }) => {
  let store = null;
  const recordOf = async (session) => {
    if (!store) store = await keyStore();
    const [version, key] = await store.identityKey(keySetRecordName(session));
    return { version, key: hexToBytes(key) };
  };
  const securelock = {
    hash: securelockHash,
    ...await imageOutcome({
      value: () => registry.imageKeySet(securelockHash, SUITE2),
      session: () => registry.getImageSession(securelockHash),
      record: recordOf,
      unsafe
    })
  };
  const trustedzone = {
    hash: trustedzoneHash,
    ...await imageOutcome({
      value: () => registry.trustedZoneImageKeySet(trustedzoneHash, SUITE2),
      session: () => registry.getTrustedZoneImageSession(trustedzoneHash),
      record: recordOf,
      unsafe
    })
  };
  if (securelock.why || trustedzone.why) throw new KeySetRefusedError({ securelock, trustedzone });
  return keySetKey(trustedzone.value);
};

// The key store the validators' members record into, through the PoX's
// approvalsAddress(), that contract's registry() and the registry's
// keyStore(): an ethers contract of KEY_STORE_ABI on `runner`.
export const resolveKeyStore = async (poxAddress, runner) => {
  const approvals = await new ethers.Contract(poxAddress, POX_APPROVALS_ABI, runner).approvalsAddress();
  const validatorRegistry = await new ethers.Contract(approvals, APPROVALS_REGISTRY_ABI, runner).registry();
  const keyStore = await new ethers.Contract(validatorRegistry, VALIDATOR_REGISTRY_KEY_STORE_ABI, runner).keyStore();
  return new ethers.Contract(keyStore, KEY_STORE_ABI, runner);
};
