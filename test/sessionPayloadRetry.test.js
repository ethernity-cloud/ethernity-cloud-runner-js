// The stored object an output row of a suite-2 session points to, against
// pox-smart-contract-litvm spec/output-seal.json: the reader's tests and the
// bound of an object, the rows' envelopes (their header, info, shared
// secret, key, base nonce and pointer) and fields, every reading of
// vectors.readings through the runner's row and object readers, an output's
// object read as result.txt, the names of an error row's code, and the
// session's wait for an object not served yet. Each object a vector gives by
// its length and SHA-256 is built as the file's generator builds it and held
// to that SHA-256 before it is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { specOrSkip } from './helpers/litvmSpec.js';
import { labelBytes } from './helpers/labelBytes.js';
import { sessionChain, sessionOn } from './helpers/sessionChain.js';
import {
  KEM_MLKEM768_X25519, aesGcmSeal, bytesToHex, concatBytes, decapsulate, encapsulate, hexToBytes, keySchedule, nonceOf, utf8Bytes
} from '../suite2Crypto.js';
import { cidPointer, unixfsCid } from '../ipfs.js';
import { outputTagMessage, proofKey } from '../proofTags.js';
import { readOutputRow, foldHead } from '../sessionRows.js';
import { OUTPUT_HEADER_BYTES, OUTPUT_OBJECT_MAX_BYTES, OUTPUT_READER_TESTS, outputSealInfo, readOutputObject } from '../outputSeal.js';
import { BACK_MAX_BYTES, openResult } from '../resultSeal.js';
import { PAYLOAD_RETRY_MS, PROGRAM_ENDED_TEXT, SESSION_ERROR_CODE_NAMES, programEnded, sessionCodeName } from '../session.js';

const hex = (bytes) => `0x${bytesToHex(bytes)}`;
const sha256Hex = (bytes) => `0x${createHash('sha256').update(bytes).digest('hex')}`;
const ENC = 1120;

const fixtures = (t) => {
  const os = specOrSkip(t, 'output-seal.json');
  if (!os) return null;
  const cb = specOrSkip(t, 'challenge-blob.json');
  return { os, cb, seed: hexToBytes(cb.vectors.resultKey.seed), publicKey: hexToBytes(cb.vectors.resultKey.publicKey) };
};

// The stored object of a row of vectors.rows: its stored text, or the hex of
// its envelope sealed again from its plaintext's label and its randomness.
const storedOf = async (r, publicKey, pox) => {
  if (r.storedObject) return utf8Bytes(r.storedObject);
  const plaintext = labelBytes('output-seal', r.plaintextLabel.replace('output-seal ', ''), r.plaintextBytes);
  const header = hexToBytes(r.header);
  const { enc, sharedSecret } = encapsulate(KEM_MLKEM768_X25519, publicKey, hexToBytes(r.randomness));
  const { key, baseNonce } = await keySchedule(KEM_MLKEM768_X25519, sharedSecret, outputSealInfo({ chainId: 31337n, pox, header }));
  const envelope = concatBytes(header, enc, await aesGcmSeal(key, nonceOf(baseNonce, 0), header, plaintext));
  assert.equal(sha256Hex(envelope), r.envelopeSha256, r.name);
  return utf8Bytes(bytesToHex(envelope));
};

test('every row of output-seal.json: the envelope\'s header, info, shared secret, key and base nonce, its pointer, and the row', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { os, seed, publicKey } = f;
  const v = os.vectors;
  const key = await proofKey(specOrSkip(t, 'session-rows.json').suite2Session.challenge);
  assert.equal(hex(key), v.session.proofKey);
  let head = v.session.startHead;
  for (const r of v.rows) {
    const order = { chainId: v.chainId, pox: v.pox, orderId: v.orderId, taskWallet: v.session.taskWallet };
    if (r.header) {
      const stored = await storedOf(r, publicKey, v.pox);
      assert.equal(stored.length, r.storedBytes, r.name);
      if (r.storedSha256) assert.equal(sha256Hex(stored), r.storedSha256, r.name);
      const envelope = hexToBytes(new TextDecoder().decode(stored));
      const header = envelope.subarray(0, OUTPUT_HEADER_BYTES);
      assert.equal(hex(header), r.header, r.name);
      const info = outputSealInfo({ chainId: v.chainId, pox: v.pox, header });
      assert.equal(hex(info), r.info, r.name);
      const sharedSecret = decapsulate(KEM_MLKEM768_X25519, envelope.subarray(OUTPUT_HEADER_BYTES, OUTPUT_HEADER_BYTES + ENC), seed);
      assert.equal(hex(sharedSecret), r.sharedSecret, r.name);
      const ks = await keySchedule(KEM_MLKEM768_X25519, sharedSecret, info);
      assert.equal(hex(ks.key), r.key, r.name);
      assert.equal(hex(ks.baseNonce), r.baseNonce, r.name);
      assert.equal(unixfsCid(stored), r.pointer.cid, r.name);
      assert.equal(hex(cidPointer(r.pointer.cid).digest), r.pointer.digest, r.name);
    }
    const row = hexToBytes(r.row.row);
    assert.equal(hex(outputTagMessage(order, r.position, row)), r.row.tagMessage, r.name);
    const read = await readOutputRow({ row, position: r.position, key, order });
    assert.equal(read.why, null, r.name);
    assert.deepEqual([read.ack.toString(), read.status, read.code, read.block], [r.ack, r.status, r.code, BigInt(r.block)], r.name);
    assert.equal(hex(read.sha256), r.sha256, r.name);
    assert.deepEqual([read.kind, hex(read.digest)], [r.pointer.kind, r.pointer.digest], r.name);
    assert.equal(head, r.row.previousHead, r.name);
    head = foldHead(head, row);
    assert.equal(head, r.row.headAfter, r.name);
  }
  assert.equal(head, v.session.outputHead);
});

test('every reading of output-seal.json vectors.readings, accepted and refused, in the reader\'s order', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { os, seed, publicKey } = f;
  const v = os.vectors;
  const key = await proofKey(specOrSkip(t, 'session-rows.json').suite2Session.challenge);
  const hello = specOrSkip(t, 'result-seal.json').vectors.hello.resultTxt;
  const byName = Object.fromEntries(v.rows.map((r) => [r.name, r]));
  const o0 = byName['output-0'];
  const envelope0 = hexToBytes(o0.storedObject);
  const stored0 = utf8Bytes(o0.storedObject);
  const editedEnvelope = (edit) => {
    const b = Uint8Array.from(envelope0);
    edit(b);
    return utf8Bytes(bytesToHex(b));
  };
  const be = (b, at, value, length) => { for (let i = length - 1; i >= 0; i -= 1) { b[at + i] = Number(value & 0xffn); value >>= 8n; } };
  const changed = Uint8Array.from(stored0);
  changed[100] = changed[100] === 0x30 ? 0x31 : 0x30;
  const objects = {
    'row-at-position-1': stored0,
    'pointer-kind-1': stored0,
    'object-changed': changed,
    'upper-case': utf8Bytes(o0.storedObject.toUpperCase()),
    'result-object': utf8Bytes(hello),
    'read-for-order-8': stored0,
    'read-at-position-1': stored0,
    'ct-length': editedEnvelope((b) => be(b, 30, BigInt(o0.plaintextBytes + 16 + 1), 4)),
    'one-byte-after': utf8Bytes(bytesToHex(concatBytes(envelope0, Uint8Array.of(0)))),
    'header-position-1': editedEnvelope((b) => be(b, 20, 1n, 8)),
    'header-order-8': editedEnvelope((b) => be(b, 12, 8n, 8)),
    'chain-31338': stored0,
    'ct-bit': editedEnvelope((b) => { b[OUTPUT_HEADER_BYTES + ENC + 3] ^= 0x01; }),
    'other-checksum': stored0
  };
  for (const r of v.rows) if (!(r.name in objects)) objects[r.name] = r.header ? await storedOf(r, publicKey, v.pox) : null;
  const cases = [...v.readings.accepted, ...v.readings.refused];
  assert.equal(cases.length, 22);
  for (const c of cases) {
    const object = objects[c.name];
    if (c.object === null) assert.equal(object, null, c.name);
    else assert.equal(sha256Hex(object), c.object.sha256, c.name);
    const order = { chainId: c.chainId, pox: v.pox, orderId: c.orderId, taskWallet: v.session.taskWallet };
    const read = await readOutputRow({ row: hexToBytes(c.row), position: c.position, key, order });
    if (read.why) {
      assert.deepEqual({ why: 'row', end: 'the row is not used' }, c.expected, c.name);
      continue;
    }
    assert.deepEqual({ ack: read.ack.toString(), status: read.status, code: read.code }, c.expected.gives, c.name);
    const opened = await readOutputObject({ row: read, object, orderId: c.orderId, position: c.position, chainId: c.chainId, pox: v.pox, seed });
    assert.equal(opened.why, c.expected.why, c.name);
    if (c.expected.end === 'opens') {
      assert.equal(opened.plaintext.length, c.expected.plaintextBytes, c.name);
      assert.equal(sha256Hex(opened.plaintext), c.expected.plaintextSha256, c.name);
    }
    if (c.expected.end === 'no object') assert.equal(opened.plaintext, null, c.name);
  }
});

test('an output\'s object read as result.txt fails its form (vectors.readings.asResult)', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { os, seed } = f;
  const o0 = os.vectors.rows.find((r) => r.name === 'output-0');
  const object = new TextEncoder().encode(o0.storedObject);
  const got = await openResult(object, { cid: unixfsCid(object), orderId: 7, seed, chainId: 31337, pox: os.vectors.pox, field2: o0.sha256.slice(2) });
  assert.deepEqual(got, os.vectors.readings.asResult.expected);
});

test('the reader\'s tests are reader.tests a to l under their names, and an object is at most twice an envelope of the bound of what the trustedzone takes back', (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { os } = f;
  assert.deepEqual(OUTPUT_READER_TESTS, os.reader.tests.map((x) => x.why));
  assert.deepEqual(os.reader.tests.map((x) => x.test), 'abcdefghijkl'.split(''));
  const handover = specOrSkip(t, 'handover.json');
  assert.equal(BACK_MAX_BYTES, handover.objects.backMaxBytes);
  assert.equal(OUTPUT_OBJECT_MAX_BYTES, 2 * (BACK_MAX_BYTES + os.bounds.envelopeOverheadBytes));
});

test('an error row\'s code is named by the notices\' table, else by the task codes\', and the notice of a program that ended before its session opened by its bytes 47 to 78', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { os } = f;
  const handover = specOrSkip(t, 'handover.json');
  const noticeCodes = os.notices.table.map((row) => row.code).filter((code) => typeof code === 'number' && code !== 0);
  assert.deepEqual(noticeCodes.sort((a, b) => a - b), [5, 7, 50, 51, 52, 53, 54, 61]);
  for (const code of [...noticeCodes, os.writer.outsideCode, handover.texts.notAnswered.code]) assert.ok(SESSION_ERROR_CODE_NAMES[code], String(code));
  assert.equal(SESSION_ERROR_CODE_NAMES[handover.texts.tooLarge.code], 'output-too-large');
  assert.equal(SESSION_ERROR_CODE_NAMES[os.writer.outsideCode], 'output-malformed');
  assert.equal(SESSION_ERROR_CODE_NAMES[handover.texts.notAnswered.code], 'not answered before the session ended');
  assert.equal(PROGRAM_ENDED_TEXT, os.notices.programEnded.text);
  const ended = { status: 'error', code: 4, sha256: hexToBytes(os.notices.programEnded.sha256) };
  assert.equal(sha256Hex(utf8Bytes(PROGRAM_ENDED_TEXT)), os.notices.programEnded.sha256);
  assert.equal(programEnded(ended), true);
  assert.equal(sessionCodeName(ended), 'program-ended');
  assert.equal(sessionCodeName({ status: 'error', code: 4, sha256: new Uint8Array(32) }), 'BASE_EXCEPTION');
  assert.equal(sessionCodeName({ status: 'error', code: 50, sha256: new Uint8Array(32) }), 'input-malformed');
  assert.equal(sessionCodeName({ status: 'ok', code: 0, sha256: new Uint8Array(32) }), null);
});

test('a row whose object is not served yet waits with the rows after it, and is given as not served after PAYLOAD_RETRY_MS', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { os, seed } = f;
  const sr = specOrSkip(t, 'session-rows.json');
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const rows = os.vectors.rows.filter((r) => r.position <= 2);
  const run = async () => {
    const chain = sessionChain({ orderId: sr.orderId, pox: sr.pox, taskWallet: sr.session.taskWallet, attestation: sr.suite2Session.start.attestation });
    chain.start();
    const { session, events } = await sessionOn(chain, { orderId: sr.orderId, pox: sr.pox, keyPem, challenge: sr.suite2Session.challenge, seed });
    for (const r of rows) chain.output(hexToBytes(r.row.row), r.row.signature);
    for (const r of rows.slice(1)) chain.objects[r.pointer.cid] = utf8Bytes(r.storedObject);
    return { chain, session, events };
  };

  const served = await run();
  assert.deepEqual(await served.session.pollOutputs(), [], 'row 0 waits, and rows 1 and 2 behind it');
  served.chain.objects[rows[0].pointer.cid] = utf8Bytes(rows[0].storedObject);
  const later = await served.session.pollOutputs();
  assert.deepEqual(later.map((m) => [m.seq, m.data]), rows.map((r) => [r.position, r.plaintext]));

  const never = await run();
  assert.deepEqual(await never.session.pollOutputs(), []);
  never.session.objectWaits[0] = Date.now() - PAYLOAD_RETRY_MS;
  const given = await never.session.pollOutputs();
  assert.deepEqual(given.map((m) => [m.seq, m.data, m.why ?? null]), [[0, null, 'pointer'], [1, rows[1].plaintext, null], [2, rows[2].plaintext, null]]);
  assert.match(never.events.join('\n'), /output 0: its object was not served/);
});
