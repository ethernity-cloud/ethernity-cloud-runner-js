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
import { sessionWorld, texts } from './helpers/sessionWorld.js';
import {
  KEM_MLKEM768_X25519, aesGcmSeal, bytesToHex, concatBytes, decapsulate, encapsulate, hexToBytes, keySchedule, nonceOf, utf8Bytes
} from '../suite2Crypto.js';
import { cidPointer, unixfsCid } from '../ipfs.js';
import { outputRowDigest, outputTagMessage, proofKey } from '../proofTags.js';
import { readOutputRow, foldHead } from '../sessionRows.js';
import { OUTPUT_HEADER_BYTES, OUTPUT_OBJECT_MAX_BYTES, outputSealInfo, readOutputObject } from '../outputSeal.js';
import { BACK_MAX_BYTES, openResult } from '../resultSeal.js';
import { resultDigestKey } from '../taskDigest.js';
import { OBJECT_WAIT_SECONDS, PROGRAM_ENDED_TEXT, SESSION_ERROR_CODE_NAMES, endedNotice, programEnded, sessionCodeName } from '../session.js';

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

// Each case of vectors.readings, accepted then refused, as the reader reads
// it: { c, object, read, opened }, read the row's reading (readOutputRow) and
// opened its object's (readOutputObject), null where the row fails.
const readings = async (t, f) => {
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
    'other-checksum': stored0,
    'plaintext-sha256': stored0
  };
  for (const r of v.rows) if (!(r.name in objects)) objects[r.name] = r.header ? await storedOf(r, publicKey, v.pox) : null;
  const read = [];
  for (const c of [...v.readings.accepted, ...v.readings.refused]) {
    const object = objects[c.name];
    const order = { chainId: c.chainId, pox: v.pox, orderId: c.orderId, taskWallet: v.session.taskWallet };
    const row = await readOutputRow({ row: hexToBytes(c.row), position: c.position, key, order });
    const opened = row.why ? null : await readOutputObject({
      row, object, orderId: c.orderId, position: c.position, chainId: c.chainId, pox: v.pox, seed, key, taskWallet: v.session.taskWallet
    });
    read.push({ c, object, read: row, opened });
  }
  return read;
};

test('every reading of output-seal.json vectors.readings, accepted and refused, in the reader\'s order', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const cases = await readings(t, f);
  assert.equal(cases.length, 23);
  assert.deepEqual(cases.filter(({ c }) => c.expected.why === 'checksum').map(({ c }) => c.name), ['other-checksum', 'plaintext-sha256']);
  for (const { c, object, read, opened } of cases) {
    if (c.object === null) assert.equal(object, null, c.name);
    else assert.equal(sha256Hex(object), c.object.sha256, c.name);
    if (read.why) {
      assert.deepEqual({ why: 'row', end: 'the row is not used' }, c.expected, c.name);
      continue;
    }
    assert.deepEqual({ ack: read.ack.toString(), status: read.status, code: read.code }, c.expected.gives, c.name);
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
  const got = await openResult(object, {
    cid: unixfsCid(object), orderId: 7, seed, chainId: 31337, pox: os.vectors.pox, field2: o0.sha256.slice(2),
    resultDigestKey: await resultDigestKey(specOrSkip(t, 'session-rows.json').suite2Session.challenge), taskWallet: os.vectors.session.taskWallet, code: null
  });
  assert.deepEqual(got, os.vectors.readings.asResult.expected);
});

test('every why the reader gives over vectors.readings is a name of reader.tests a to l, and an object is at most twice an envelope of the bound of what the trustedzone takes back', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { os } = f;
  assert.deepEqual(os.reader.tests.map((x) => x.test), 'abcdefghijkl'.split(''));
  const names = os.reader.tests.map((x) => x.why);
  const whys = (await readings(t, f)).map(({ read, opened }) => (read.why ? 'row' : opened.why)).filter((why) => why !== null);
  assert.ok(whys.length > 0);
  for (const why of whys) assert.ok(names.includes(why), why);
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
  const v = os.vectors;
  const key = hexToBytes(v.session.proofKey);
  const order = { chainId: v.chainId, pox: v.pox, orderId: v.orderId, taskWallet: v.session.taskWallet };
  assert.deepEqual(os.notices.programEnded.vectors.map((x) => x.position), [0, 1, 8]);
  for (const { position, digest } of os.notices.programEnded.vectors) {
    assert.equal(hex(await outputRowDigest(key, order, position, utf8Bytes(PROGRAM_ENDED_TEXT))), digest, String(position));
    const read = { why: null, status: 'error', code: 4, sha256: hexToBytes(digest) };
    assert.equal(await endedNotice(read, key, order, position), true, String(position));
    assert.equal(await endedNotice(read, key, order, position + 1), false, String(position));
    assert.equal(await endedNotice({ ...read, status: 'ok' }, key, order, position), false, String(position));
  }
  const sha256Row = { why: null, status: 'error', code: 4, sha256: hexToBytes(sha256Hex(utf8Bytes(PROGRAM_ENDED_TEXT))) };
  assert.equal(await endedNotice(sha256Row, key, order, 0), false);
  const ended = { why: null, status: 'error', code: 4, programEnded: true };
  assert.equal(programEnded(ended), true);
  assert.equal(sessionCodeName(ended), 'program-ended');
  assert.equal(sessionCodeName({ why: null, status: 'error', code: 4, programEnded: false }), 'BASE_EXCEPTION');
  assert.equal(sessionCodeName({ why: null, status: 'error', code: 50, programEnded: false }), 'input-malformed');
  assert.equal(sessionCodeName({ why: null, status: 'ok', code: 0, programEnded: false }), null);
});

test('a row whose object is not served yet waits with the rows after it, and is given as not served OBJECT_WAIT_SECONDS of chain time after it was found so', async (t) => {
  const f = fixtures(t);
  if (!f) return;
  const { os, seed } = f;
  const sr = specOrSkip(t, 'session-rows.json');
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  assert.equal(OBJECT_WAIT_SECONDS, 600);
  const rows = os.vectors.rows.filter((r) => r.position <= 2);
  const run = async () => {
    const w = await sessionWorld(t, { sr, keyPem, seed });
    w.start();
    for (const r of rows) w.output(hexToBytes(r.row.row), r.row.signature);
    for (const r of rows.slice(1)) w.serve(r.pointer.cid, utf8Bytes(r.storedObject));
    w.mine();
    return w;
  };

  const served = await run();
  assert.deepEqual(await served.session.pollOutputs(), [], 'row 0 waits, and rows 1 and 2 behind it');
  served.serve(rows[0].pointer.cid, utf8Bytes(rows[0].storedObject));
  const later = await served.session.pollOutputs();
  assert.deepEqual(later.map((m) => [m.position, m.data]), rows.map((r) => [r.position, r.plaintext]));

  const never = await run();
  assert.deepEqual(await never.session.pollOutputs(), []);
  never.mine(OBJECT_WAIT_SECONDS - 10);
  assert.deepEqual(await never.session.pollOutputs(), [], 'the wait is counted on the chain\'s time');
  never.mine(10);
  const given = await never.session.pollOutputs();
  assert.deepEqual(given.map((m) => [m.position, m.data, m.why ?? null]), [[0, null, 'pointer'], [1, rows[1].plaintext, null], [2, rows[2].plaintext, null]]);
  assert.match(texts(never), /output 0: its object was not served/);
});
