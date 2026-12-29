// The runner's seal of suite 2, ECE2, against pox-smart-contract-litvm
// spec/suite2-envelope.json (and the recipient's key of spec/key-set.json):
// the runner's code builds each envelope from the vector's plaintext,
// randomness, key, chain, PoX, account and challenge, and gets the file's
// bytes, info, keys and nonces. The opener's vectors (an envelope refused by
// the trustedzone) are the enclave's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import { labelAccount, labelBytes } from './helpers/labelBytes.js';
import { cidv1Raw } from '../ipfs.js';
import { KEM_MLKEM1024_P384, bytesToHex, encapsulate, hexToBytes, keySchedule, readBe, sha256, utf8Bytes } from '../suite2Crypto.js';
import { KIND, challengeLine, challengeLineRefs, envelopeHeader, sealEnvelope, sealInfo } from '../suite2Envelope.js';
import { requestDigest, requestDigestKey } from '../taskDigest.js';

const hex = (bytes) => `0x${bytesToHex(bytes)}`;
const randomnessOf = (label) => labelBytes('suite2-envelope', `${label} randomness`, 80);

const fixtures = (t) => {
  const env = specOrSkip(t, 'suite2-envelope.json');
  if (!env) return null;
  const tz = specOrSkip(t, 'key-set.json').vectors.images.trustedzone;
  const value = hexToBytes(tz.value);
  return {
    env,
    v: env.vectors,
    publicKey: hexToBytes(tz.publicKey),
    keyVersion: Number(readBe(value, 6, 4)),
    chainId: env.vectors.chainId,
    pox: env.vectors.pox
  };
};

test('the challenge: info, shared secret, key, base nonce, envelope, line, CID and digest of suite2-envelope.json vectors.challenge', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const c = f.v.challenge;
  const plaintext = utf8Bytes(c.plaintext);
  const header = envelopeHeader({ kind: KIND.challenge, keyVersion: f.keyVersion, orderId: 0, ctLen: plaintext.length + 16 });
  const info = sealInfo({ chainId: f.chainId, pox: f.pox, header });
  assert.equal(hex(info), c.info);
  const { sharedSecret } = encapsulate(KEM_MLKEM1024_P384, f.publicKey, hexToBytes(c.randomness));
  assert.equal(hex(sharedSecret), c.sharedSecret);
  const { key, baseNonce } = await keySchedule(KEM_MLKEM1024_P384, sharedSecret, info);
  assert.equal(hex(key), c.key);
  assert.equal(hex(baseNonce), c.baseNonce);
  const envelope = await sealEnvelope({ kind: KIND.challenge, publicKey: f.publicKey, keyVersion: f.keyVersion, chainId: f.chainId, pox: f.pox, plaintext, randomness: hexToBytes(c.randomness) });
  assert.equal(hex(envelope), c.envelope);
  const line = challengeLine(envelope);
  assert.equal(line, c.line);
  assert.equal(line.length, c.lineChars);
  const refs = await challengeLineRefs(line);
  assert.equal(refs.cid, c.cid);
  assert.equal(hex(refs.digest), c.challengeDigest);
});

test('the challenges the runner seals: one-field, longest and key-version-2 of vectors.challenges', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const byName = Object.fromEntries(f.v.challenges.map((c) => [c.name, c]));
  const longestText = utf8Bytes(bytesToHex(labelBytes('suite2-envelope', 'longest challenge text', 2048)));
  const cases = [
    ['one-field', utf8Bytes(f.v.challenge.plaintext), 'challenge', f.keyVersion],
    ['longest', longestText, 'longest challenge', f.keyVersion],
    ['key-version-2', utf8Bytes(f.v.challenge.plaintext), 'key version 2', f.keyVersion + 1]
  ];
  for (const [name, plaintext, label, keyVersion] of cases) {
    const envelope = await sealEnvelope({ kind: KIND.challenge, publicKey: f.publicKey, keyVersion, chainId: f.chainId, pox: f.pox, plaintext, randomness: randomnessOf(label) });
    assert.equal(hex(envelope), byName[name].hex, name);
    assert.equal(envelope.length, byName[name].envelopeBytes, name);
    assert.equal(challengeLine(envelope).length, byName[name].lineChars, name);
  }
});

test('a challenge of 4,097 bytes or of none is not sealed (vectors.challenges 4097-bytes; opener.lineBound)', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const longestText = utf8Bytes(bytesToHex(labelBytes('suite2-envelope', 'longest challenge text', 2048)));
  const tooLong = new Uint8Array(4097);
  tooLong.set(longestText);
  tooLong[4096] = 0x61;
  for (const plaintext of [tooLong, new Uint8Array(0)]) {
    await assert.rejects(sealEnvelope({ kind: KIND.challenge, publicKey: f.publicKey, keyVersion: f.keyVersion, chainId: f.chainId, pox: f.pox, plaintext }), RangeError);
  }
});

test('the payload bound to the account, chain, PoX and challenge: vectors.payload info, key, base nonce, checksum and CID', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const p = f.v.payload;
  const account = labelAccount('suite2-envelope', 'customer');
  assert.equal(account, f.v.accounts.customer);
  const challengeDigest = hexToBytes(f.v.challenge.challengeDigest);
  const plaintext = labelBytes('suite2-envelope', 'payload', 1024);
  assert.equal(bytesToHex(await requestDigest(await requestDigestKey(f.v.challenge.plaintext), 'payload', plaintext)), p.checksum);
  const header = envelopeHeader({ kind: KIND.payload, keyVersion: f.keyVersion, orderId: 0, ctLen: plaintext.length + 16 });
  const info = sealInfo({ chainId: f.chainId, pox: f.pox, header, account, challengeDigest });
  assert.equal(hex(info), p.info);
  assert.equal(info.length, p.infoBytes);
  const randomness = randomnessOf('payload');
  const { sharedSecret } = encapsulate(KEM_MLKEM1024_P384, f.publicKey, randomness);
  const { key, baseNonce } = await keySchedule(KEM_MLKEM1024_P384, sharedSecret, info);
  assert.equal(hex(key), p.key);
  assert.equal(hex(baseNonce), p.baseNonce);
  const envelope = await sealEnvelope({ kind: KIND.payload, publicKey: f.publicKey, keyVersion: f.keyVersion, chainId: f.chainId, pox: f.pox, plaintext, account, challengeDigest, randomness });
  assert.equal(cidv1Raw(envelope), p.cid);
});

test('the payloads and the input the runner seals: payload, input-two-chunks, payload-one-full-chunk and payload-empty of vectors.bodies', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const byName = Object.fromEntries(f.v.bodies.map((c) => [c.name, c]));
  const bind = { account: f.v.accounts.customer, challengeDigest: hexToBytes(f.v.challenge.challengeDigest) };
  const cases = [
    ['payload', KIND.payload, labelBytes('suite2-envelope', 'payload', 1024), 'payload'],
    ['input-two-chunks', KIND.input, labelBytes('suite2-envelope', 'input', 1048576 + 1000), 'input'],
    ['payload-one-full-chunk', KIND.payload, labelBytes('suite2-envelope', 'one full chunk', 1048576), 'one full chunk'],
    ['payload-empty', KIND.payload, new Uint8Array(0), 'empty payload']
  ];
  for (const [name, kind, plaintext, label] of cases) {
    const c = byName[name];
    if (c.plaintext) assert.equal(hex(await sha256(plaintext)), c.plaintext.sha256, name);
    const envelope = await sealEnvelope({ kind, publicKey: f.publicKey, keyVersion: f.keyVersion, chainId: f.chainId, pox: f.pox, plaintext, ...bind, randomness: randomnessOf(label) });
    assert.equal(envelope.length, c.envelopeBytes, name);
    if (c.hex) assert.equal(hex(envelope), c.hex, name);
    else assert.equal(hex(await sha256(envelope)), c.sha256, name);
  }
});

test('a payload or an input is not sealed without the account and the challenge digest', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  for (const kind of [KIND.payload, KIND.input]) {
    await assert.rejects(sealEnvelope({ kind, publicKey: f.publicKey, keyVersion: f.keyVersion, chainId: f.chainId, pox: f.pox, plaintext: utf8Bytes('x') }));
  }
});

test('a session input of order 0 is sealed for order 0 as for every other order: layout orderId and kinds\' session input', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  assert.equal(f.env.layout.find((l) => l.field === 'orderId').value, 'eight zero bytes for kinds 0x01 to 0x03; the order for 0x04 to 0x06');
  assert.equal(f.env.kinds.find((k) => k.kind === KIND.sessionInput).orderId, 'the order');
  for (const orderId of [0, 1, 7]) {
    const envelope = await sealEnvelope({
      kind: KIND.sessionInput, publicKey: f.publicKey, keyVersion: f.keyVersion, orderId, chainId: f.chainId, pox: f.pox, plaintext: utf8Bytes(`an input of order ${orderId}`)
    });
    assert.equal(envelope[12], KIND.sessionInput, String(orderId));
    assert.equal(readBe(envelope, 17, 8), BigInt(orderId), String(orderId));
  }
});

test('a session input names its order: vectors.sessionInputs session-input', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const c = f.v.sessionInputs.find((s) => s.name === 'session-input');
  const envelope = await sealEnvelope({ kind: KIND.sessionInput, publicKey: f.publicKey, keyVersion: f.keyVersion, orderId: 7, chainId: f.chainId, pox: f.pox, plaintext: utf8Bytes('session input 0'), randomness: randomnessOf('session input') });
  assert.equal(hex(envelope), c.hex);
  assert.equal(envelope.length, c.envelopeBytes);
});
