// The client challenge of a task and the envelope it is sealed in
// (encryptWithCertificate). The challenge is CLIENT_CHALLENGE_BYTES bytes of
// crypto.getRandomValues written as lowercase hex, and run() and runSession()
// seal one of their own for each request. The envelope's ephemeral scalar is
// 48 bytes of crypto.getRandomValues read as a big-endian integer, drawn again
// while it is 0 or not below the order n of P-384, and its IV the 16 bytes
// drawn after it: a stand-in for crypto.getRandomValues that serves a known
// byte stream gives the point and the nonce the envelope carries. The envelope
// opens with the trustedzone's algorithm (etny-nodenithy etny_crypto.js
// decrypt_ecc), reimplemented here: the ephemeral point (x, y) read as hex and
// validated on P-384, the shared point the ephemeral point times the enclave's
// scalar, the AES-256 key the SHA-256 of the shared point's decimal x and y,
// AES-256-GCM with the envelope's nonce and tag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodeCrypto from 'node:crypto';
import elliptic from 'elliptic';
import jsrsasign from 'jsrsasign';
import EthernityCloudRunner from '../runner.js';
import { ECAddress } from '../enums.js';
import { encryptWithCertificate } from '../crypto.js';
import { CLIENT_CHALLENGE_BYTES, generateClientChallenge } from '../utils.js';

// eslint-disable-next-line new-cap
const curve = new elliptic.ec('p384');
const CHALLENGE = /^[0-9a-f]{64}$/;
const hexOf = (bytes) => Buffer.from(bytes).toString('hex');
const bytesOf = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const ORDER_HEX = curve.n.toString(16).padStart(96, '0');

// A P-384 key, the kind an enclave registers, as the PEM the trustedzone
// reads its key from, and a certificate over it.
const trustedzoneKey = () => {
  const kp = jsrsasign.KEYUTIL.generateKeypair('EC', 'secp384r1');
  const certificate = new jsrsasign.KJUR.asn1.x509.Certificate({
    version: 3,
    serial: { int: 1 },
    issuer: { str: '/CN=trustedzone' },
    subject: { str: '/CN=trustedzone' },
    notbefore: '250101000000Z',
    notafter: '350101000000Z',
    sbjpubkey: kp.pubKeyObj,
    sigalg: 'SHA256withECDSA',
    cakey: kp.prvKeyObj
  }).getPEM();
  return { privateKeyPem: jsrsasign.KEYUTIL.getPEM(kp.prvKeyObj, 'PKCS8PRV'), certificate };
};

const membersOf = (envelope) => JSON.parse(Buffer.from(envelope, 'base64').toString('utf8'));

// etny-nodenithy etny_crypto.js decrypt_ecc over getPrivatePointFromPrivateKey
// and getPublicPointFromCoords.
const openEnvelope = (envelope, privateKeyPem) => {
  const { ciphertext, nonce, authTag, x, y } = membersOf(envelope);
  const bareHex = (v) => String(v).trim().replace(/^0x/i, '');
  const publicKey = curve.keyFromPublic({ x: bareHex(x), y: bareHex(y) }, 'hex');
  assert.equal(publicKey.validate().result, true, 'the ephemeral point is a point of P-384 of order n');
  const privatePoint = curve.keyFromPrivate(jsrsasign.KEYUTIL.getKey(privateKeyPem).prvKeyHex, 'hex').getPrivate();
  const shared = publicKey.getPublic().mul(privatePoint);
  const key = nodeCrypto.createHash('sha256').update(shared.getX().toString() + shared.getY().toString()).digest();
  const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'hex'));
  decipher.setAuthTag(Buffer.from(authTag, 'hex'));
  return decipher.update(ciphertext, 'hex', 'utf8') + decipher.final('utf8');
};

// A stand-in for crypto.getRandomValues that fills each array it is given
// with the next bytes of `stream`; returns the byte length of each call.
const serve = (t, stream) => {
  const calls = [];
  let at = 0;
  t.mock.method(globalThis.crypto, 'getRandomValues', (array) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    bytes.set(stream.subarray(at, at + bytes.length));
    at += bytes.length;
    calls.push(bytes.length);
    return array;
  });
  return calls;
};

const concat = (...parts) => Uint8Array.from(parts.flatMap((part) => Array.from(part)));

// ---- the challenge ----

test('the challenge is 32 bytes written as 64 lowercase hex characters, and two differ', () => {
  assert.equal(CLIENT_CHALLENGE_BYTES, 32);
  const first = generateClientChallenge();
  const second = generateClientChallenge();
  assert.match(first, CHALLENGE);
  assert.match(second, CHALLENGE);
  assert.notEqual(first, second);
});

test('the challenge is the 32 bytes crypto.getRandomValues gives, two hex digits a byte', (t) => {
  const stream = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 5) % 256);
  const calls = serve(t, stream);
  assert.equal(generateClientChallenge(), hexOf(stream));
  assert.deepEqual(calls, [32]);
});

// A runner whose request metadata records the challenge it is asked to seal
// and ends the attempt there.
const recordingChallenges = (runner) => {
  const challenges = [];
  runner.dispatchECEvent = () => {};
  runner.getV3ImageMetadata = async (challenge) => {
    challenges.push(challenge);
    throw new Error('the challenge is recorded');
  };
  return challenges;
};

test('each task run() makes seals a challenge of its own of 64 lowercase hex characters', async () => {
  const runner = new EthernityCloudRunner('LOCAL');
  const challenges = recordingChallenges(runner);
  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(runner.processTaskAttempt('code'), /the challenge is recorded/);
    assert.equal(runner.challengeHash, challenges[i]);
  }
  assert.match(challenges[0], CHALLENGE);
  assert.match(challenges[1], CHALLENGE);
  assert.notEqual(challenges[0], challenges[1]);
});

test('each session runSession() starts seals a challenge of its own of 64 lowercase hex characters', async () => {
  const provider = { getNetwork: async () => ({ chainId: 8995n }) };
  const signer = { getAddress: async () => '0xF79648481c486406F0872401bDCfdA2d6152a6E1' };
  const runner = new EthernityCloudRunner(ECAddress.BLOXBERG.TESTNET_ADDRESS, { provider, signer });
  const challenges = recordingChallenges(runner);
  for (const step of ['resolveNetworkContext', 'selectRequestTerms', 'initializeDefaultStorage', 'selectTrustedZone',
    'checkWalletBalance', 'verifyProtocol', 'verifyNodeAddress', 'initializeImageRegistry', 'initializeWeb3Connection',
    'checkAllowance']) {
    runner[step] = () => {};
  }
  const resources = { taskPrice: 3, cpu: 1, memory: 1, storage: 10, bandwidth: 1, duration: 1, validators: 1 };
  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(runner.runSession(resources, 'a-securelock', 'code'), /the challenge is recorded/);
    assert.equal(runner.challengeHash, challenges[i]);
  }
  assert.match(challenges[0], CHALLENGE);
  assert.match(challenges[1], CHALLENGE);
  assert.notEqual(challenges[0], challenges[1]);
});

// ---- the envelope ----

test('the ephemeral scalar is the 48 bytes crypto.getRandomValues gives, read big-endian, and the IV the 16 after them', async (t) => {
  const { certificate } = trustedzoneKey();
  const scalar = Uint8Array.from({ length: 48 }, (_, i) => (0x80 + 11 * i) % 256);
  const iv = Uint8Array.from({ length: 16 }, (_, i) => 0xc0 + i);
  const stream = concat(scalar, iv, Uint8Array.from({ length: 16 }, () => 0x5a));
  const calls = serve(t, stream);
  const members = membersOf(await encryptWithCertificate('a'.repeat(64), certificate));
  assert.deepEqual(calls, [48, 16]);
  const point = curve.keyFromPrivate(hexOf(scalar), 'hex').getPublic();
  assert.equal(members.x, point.getX().toString(16));
  assert.equal(members.y, point.getY().toString(16));
  assert.equal(members.nonce, hexOf(iv));
  // The same bytes read as the 16-bit elements of a Uint16Array, whose
  // neighbours bn.js ORs into one another, give another point.
  const overlapping = curve.g.mul(new Uint16Array(stream.slice(0, 64).buffer));
  assert.notEqual(members.x, overlapping.getX().toString(16));
});

test('a scalar of 0, of n or above n is drawn again; n - 1 is taken', async (t) => {
  const { certificate } = trustedzoneKey();
  const order = bytesOf(ORDER_HEX);
  const belowOrder = bytesOf((curve.n.subn(1)).toString(16).padStart(96, '0'));
  const iv = Uint8Array.from({ length: 16 }, (_, i) => i);
  const calls = serve(t, concat(order, new Uint8Array(48), new Uint8Array(48).fill(0xff), belowOrder, iv));
  const members = membersOf(await encryptWithCertificate('b'.repeat(64), certificate));
  assert.deepEqual(calls, [48, 48, 48, 48, 16]);
  // (n - 1)G is -G: G's x, and the y of the other point with that x.
  assert.equal(members.x, curve.g.getX().toString(16));
  assert.equal(members.y, curve.g.neg().getY().toString(16));
  assert.equal(members.nonce, hexOf(iv));
});

test('an envelope the runner seals opens with the trustedzone\'s algorithm', async () => {
  const { privateKeyPem, certificate } = trustedzoneKey();
  const challenge = generateClientChallenge();
  assert.equal(openEnvelope(await encryptWithCertificate(challenge, certificate), privateKeyPem), challenge);
});

test('the envelope keeps its form: the JSON of ciphertext, nonce, authTag, x and y, the nonce and the tag 16 bytes', async () => {
  const { certificate } = trustedzoneKey();
  const members = membersOf(await encryptWithCertificate(generateClientChallenge(), certificate));
  assert.deepEqual(Object.keys(members), ['ciphertext', 'nonce', 'authTag', 'x', 'y']);
  assert.match(members.ciphertext, /^[0-9a-f]{128}$/);
  assert.match(members.nonce, /^[0-9a-f]{32}$/);
  assert.match(members.authTag, /^[0-9a-f]{32}$/);
  assert.match(members.x, /^[0-9a-f]{1,96}$/);
  assert.match(members.y, /^[0-9a-f]{1,96}$/);
  assert.equal(curve.keyFromPublic({ x: members.x, y: members.y }, 'hex').validate().result, true);
});

test('a tampered envelope does not open', async () => {
  const { privateKeyPem, certificate } = trustedzoneKey();
  const members = membersOf(await encryptWithCertificate(generateClientChallenge(), certificate));
  members.ciphertext = (members.ciphertext[0] === '0' ? '1' : '0') + members.ciphertext.slice(1);
  const tampered = Buffer.from(JSON.stringify(members), 'utf8').toString('base64');
  assert.throws(() => openEnvelope(tampered, privateKeyPem), /unable to authenticate data/);
});
