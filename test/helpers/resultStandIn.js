// Stand-ins for an order's result: what a trustedzone and its node store for
// it (pox-smart-contract-litvm spec/result-fields.json v6t, result-seal.json).
//
// - storedOf(keys, ...): the stored result a node adds for an order of a
//   request whose keys are `keys` ({ clientChallenge, seed }): a result
//   string of twenty-two fields (the task code, the SHA-256 of the text, the
//   enclave challenge, ..., the run's block, the tag under the order's proof
//   key over the pointer of its object), signed by the task wallet the client
//   challenge and the enclave challenge derive as the call
//   _addResultToOrder; v3:, the transaction and the CID of result.txt, the
//   text sealed to the request's result key.
import { createHash } from 'node:crypto';
import { ethers } from 'ethers';
import { ADD_RESULT_SELECTOR, pointerOf } from '../../storedResult.js';
import { proofKey, resultTagMessage, tag } from '../../proofTags.js';
import { unixfsCid } from '../../ipfs.js';
import { RESULT_HEADER_BYTES, RESULT_MAGIC, resultSealInfo } from '../../resultSeal.js';
import {
  AEAD_AES_256_GCM, KDF_HKDF_SHA384, KEMS, KEM_MLKEM768_X25519, MODE_BASE, aesGcmSeal, beBytes, bytesToHex, concatBytes,
  encapsulate, keySchedule, nonceOf, randomBytes, utf8Bytes, xwingKeyPair
} from '../../suite2Crypto.js';

export const ENCLAVE_CHALLENGE = 'k7p2x9qv4m1zr8t3hw6n';
const coder = ethers.AbiCoder.defaultAbiCoder();
const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');

// The task wallet's key a trustedzone derives from the two challenges.
export const taskKey = (clientChallenge, enclaveChallenge = ENCLAVE_CHALLENGE) => `0x${sha256Hex(sha256Hex(clientChallenge + enclaveChallenge))}`;

// result.txt of `plaintext` (bytes) for order `orderId` on `chainId` and
// `pox`, sealed to the result key of `seed`: the lower-case hex of the
// envelope ECR2, as its bytes.
export const sealResult = async (plaintext, seed, orderId, chainId, pox) => {
  const { enc, sharedSecret } = encapsulate(KEM_MLKEM768_X25519, xwingKeyPair(seed).publicKey, randomBytes(KEMS[KEM_MLKEM768_X25519].randomnessBytes));
  const ctLen = plaintext.length + 16;
  const header = concatBytes(utf8Bytes(RESULT_MAGIC), Uint8Array.of(0x01), beBytes(KEM_MLKEM768_X25519, 2), beBytes(KDF_HKDF_SHA384, 2),
    beBytes(AEAD_AES_256_GCM, 2), Uint8Array.of(MODE_BASE), beBytes(orderId, 8), beBytes(enc.length, 2), beBytes(ctLen, 4));
  if (header.length !== RESULT_HEADER_BYTES) throw new Error('the header of an ECR2 envelope is 26 bytes');
  const { key, baseNonce } = await keySchedule(KEM_MLKEM768_X25519, sharedSecret, resultSealInfo({ chainId, pox, header }));
  const ct = await aesGcmSeal(key, nonceOf(baseNonce, 0), header, plaintext);
  return utf8Bytes(bytesToHex(concatBytes(header, enc, ct)));
};

// The v6t result string of `code` whose field 2 is `textSha256`, fields 9,
// 10 and 15 `head`, `outputs` and `landedAt` (by default no output row, over
// the zero head the stand-in's PoX gives a session with none), tagged for
// the order over `cid`'s pointer (null: no object) by the task wallet of
// `key` (the derived one where null).
export const resultString = async ({
  keys, orderId, chainId, pox, code, textSha256, cid, runBlock = '30001190', status = '0f', key = null, fields = 21, head = '0'.repeat(64), outputs = '0',
  landedAt = '0'
}) => {
  const wallet = new ethers.Wallet(key || taskKey(keys.clientChallenge));
  const body = ['v6t', String(code), textSha256, ENCLAVE_CHALLENGE, '0'.repeat(64), '00', '', '0'.repeat(64), '0', head, outputs, status,
    'etny-esr-commits=0', 'etny-cu-delivered-gflops=', 'etny-esr-gas=0', landedAt, '1795464060', '0', '0', '0', runBlock].slice(0, fields).join(':');
  const order = { chainId, pox, orderId, taskWallet: wallet.address };
  const tagHex = bytesToHex(await tag(await proofKey(keys.clientChallenge), await resultTagMessage(order, utf8Bytes(body), pointerOf(cid))));
  return `${body}:${tagHex}`;
};

// v3:, the hex of the legacy transaction `key` signs for
// _addResultToOrder(orderId, result) to `pox` on `chainId`, and the CID
// after a colon where `cid` is given: its bytes.
export const signedStored = async (result, key, chainId, pox, orderId, cid) => {
  const data = ethers.concat([ADD_RESULT_SELECTOR, coder.encode(['uint256', 'string'], [orderId, result])]);
  const raw = await new ethers.Wallet(key).signTransaction({ type: 0, nonce: 0, gasPrice: 1000000, gasLimit: 1000000, to: ethers.getAddress(pox), value: 0, data, chainId });
  return utf8Bytes(cid === null ? `v3:${raw}` : `v3:${raw}:${cid}`);
};

// { stored, resultTxt, cid } of an order whose enclave ended under `code`
// over `text`; with `storedObject` false no result.txt is stored (null,
// null).
export const storedOf = async (keys, orderId, chainId, pox, { code = 0, text = 'Hello, World!', storedObject = true, key = null, runBlock = '30001190', fields = 21, head, outputs, status, landedAt } = {}) => {
  const plain = utf8Bytes(text);
  let resultTxt = null;
  let cid = null;
  if (storedObject) {
    resultTxt = await sealResult(plain, keys.seed, orderId, chainId, pox);
    cid = unixfsCid(resultTxt);
  }
  const signer = key || taskKey(keys.clientChallenge);
  const result = await resultString({ keys, orderId, chainId, pox, code, textSha256: sha256Hex(plain), cid, runBlock, key: signer, fields, head, outputs, status, landedAt });
  return { stored: await signedStored(result, signer, chainId, pox, orderId, cid), resultTxt, cid };
};
