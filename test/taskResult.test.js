// A task the enclave reports with a non-zero task code ends in ERROR with its
// error report kept as the result; the run's input dataset is sent with the
// request. LOCAL-mode runs talk to a stand-in for the ecld-test API; a run on
// the chain runs over the stand-in chain (flowWorld.js), whose node posts its
// result; the input metadata runs on stand-in state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import EthernityCloudRunner, { MONEY_BACK } from '../runner.js';
import { ECLog, ECStatus } from '../enums.js';
import { sha256 } from '../crypto.js';
import * as ipfsClient from '../ipfs.js';
import { bytesToHex, hexToBytes, utf8Bytes } from '../suite2Crypto.js';
import { readSuitePrefix } from '../suitePrefix.js';
import { requestDigest, requestDigestKey } from '../taskDigest.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import { specOrSkip } from './helpers/litvmSpec.js';
import { API, Kubo } from './helpers/kubo.js';
import { runOf, worldOrSkip } from './helpers/flowWorld.js';

const localApi = (taskCode, taskCodeName, result) => {
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    if (init && init.body) bodies.push(JSON.parse(init.body));
    const payload = url.endsWith('/v1/health')
      ? { backend: [] }
      : { task_code: taskCode, task_code_name: taskCodeName, result, checksum: sha256(result) };
    return { ok: true, json: async () => payload };
  };
  return bodies;
};

test('a LOCAL task with task code 0 succeeds', async () => {
  localApi(0, 'SUCCESS', 'ok');
  const runner = new EthernityCloudRunner('LOCAL');
  await runner.run(null, 'demo', 'f()');
  assert.equal(runner.getStatus(), ECStatus.SUCCESS);
  assert.equal(runner.getLastError(), null);
});

test('a LOCAL task that raised is an error with its report', async () => {
  localApi(4, 'BASE_EXCEPTION', "BASE_EXCEPTION: RuntimeError('boom')");
  const runner = new EthernityCloudRunner('LOCAL');
  await runner.run(null, 'demo', 'f()');
  assert.equal(runner.getStatus(), ECStatus.ERROR);
  assert.match(runner.getLastError(), /BASE_EXCEPTION \(4\)/);
  assert.deepEqual(runner.getResultTaskCode(), { code: 4, name: 'BASE_EXCEPTION' });
  assert.equal(await runner.getResult(), "BASE_EXCEPTION: RuntimeError('boom')");
});

test('the input dataset reaches the LOCAL task; no input sends null', async () => {
  const bodies = localApi(0, 'SUCCESS', 'ok');
  const runner = new EthernityCloudRunner('LOCAL');
  await runner.run(null, 'demo', 'f()', '', null, { inputData: 'a,b,c\n1,2,3' });
  await runner.run(null, 'demo', 'f()');
  assert.deepEqual(bodies.filter((b) => 'payload' in b), [
    { payload: 'f()', input: 'a,b,c\n1,2,3' },
    { payload: 'f()', input: null }
  ]);
});

test('inputData must be a string', async () => {
  const runner = new EthernityCloudRunner('LOCAL');
  await assert.rejects(runner.run(null, 'demo', 'f()', '', null, { inputData: Buffer.from('x') }),
    /inputData must be a string/);
});

// The flow world of a run (flowWorld.js) whose node posts a result of
// `code` over `text`, its keys kept in memory; null where key-set.json is
// not at hand (the test skips).
const chainResult = async (t, code, text) => {
  configureResultKeyStore({ store: new MemoryResultKeyStore() });
  t.after(() => configureResultKeyStore());
  const w = await worldOrSkip(t);
  if (w) w.result = { code, text };
  return w;
};

test('an order result with task code 0 succeeds', async (t) => {
  const w = await chainResult(t, 0, 'ok');
  if (!w) return;
  assert.equal(await runOf(w), null);
  assert.equal(w.runner.getStatus(), ECStatus.SUCCESS);
  assert.equal(await w.runner.getResult(), 'ok');
});

test('an order result with a non-zero task code is an error that keeps the report', async (t) => {
  const report = "BASE_EXCEPTION: RuntimeError('ESR is not enabled')\nTraceback ...";
  const w = await chainResult(t, 4, report);
  if (!w) return;
  assert.equal(await runOf(w), null);
  assert.equal(w.runner.getStatus(), ECStatus.ERROR);
  assert.match(w.runner.getLastError(), /BASE_EXCEPTION \(4\)/);
  assert.equal(await w.runner.getResult(), report);
});

test('a run on the chain ends telling where the unused escrow goes, whatever its task code', async (t) => {
  for (const code of [0, 4]) {
    const w = await chainResult(t, code, 'the text');
    if (!w) return;
    assert.equal(await runOf(w), null);
    const [end, level] = code === 0 ? ['Task completed successfully.', ECLog.INFO] : [w.runner.getLastError(), ECLog.ERROR];
    // One event, the last: the end's sentence and MONEY_BACK.
    assert.deepEqual(w.events[w.events.length - 1], [`${end} ${MONEY_BACK}`, level]);
    assert.equal(w.events.filter(([message]) => message.includes(MONEY_BACK)).length, 1);
    // The log holds the two as two lines at their levels.
    const log = w.runner.getLog();
    const at = log.findIndex((line) => line.startsWith(code === 0 ? '[INFO] ' : '[ERROR] ') && line.endsWith(` ${end}`));
    assert.ok(at >= 0);
    assert.ok(log[at + 1].startsWith('[WARNING] ') && log[at + 1].endsWith(` ${MONEY_BACK}`));
  }
});

// A request's client challenge of these tests' own.
const CHALLENGE = 'c1'.repeat(32);
// The input's digest of `text` under the request digest key of CHALLENGE.
const inputDigest = async (text) => bytesToHex(await requestDigest(await requestDigestKey(CHALLENGE), 'input', utf8Bytes(text)));

test('an input dataset is stored sealed as an input of suite 2 and named with its digest under the request digest key', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const kubo = new Kubo().install(t);
  const storage = new ipfsClient.Storage();
  storage.initialize(API);
  const runner = new EthernityCloudRunner('LOCAL');
  const record = {
    ...runner.newRecord({ inputData: 'the dataset' }),
    clientChallenge: CHALLENGE,
    storage,
    terms: { fileMaxBytes: 104857600, settings: { allowLargeFiles: false } },
    chainId: 31337n,
    pox: '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707',
    // Hardhat's account 0.
    account: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
    challenge: { line: null, cid: null, digest: new Uint8Array(32).fill(7) },
    trustedZone: { name: null, imageHash: null, certificate: null, keySet: { publicKey: hexToBytes(ks.vectors.images.trustedzone.publicKey), keyVersion: 1 } }
  };
  const metadata = await runner.getV3InputMedata(record);
  assert.equal(metadata, `v4:${record.inputCid}:${await inputDigest('the dataset')}`);
  assert.deepEqual(readSuitePrefix(metadata), { suite: 2, session: false });
  assert.match(record.inputCid, /^bafkrei[a-z2-7]{52}$/);
  assert.deepEqual([...kubo.files().keys()], [record.inputCid]);
});

test('no input, or a session, is the empty input metadata of suite 2, the input\'s digest of the empty plaintext', async () => {
  const runner = new EthernityCloudRunner('LOCAL');
  const empty = await inputDigest('');
  const task = { ...runner.newRecord(), clientChallenge: CHALLENGE };
  assert.equal(await runner.getV3InputMedata(task), `v4::${empty}`);
  const session = { ...runner.newRecord({ inputData: 'ignored by a session', session: true }), clientChallenge: CHALLENGE };
  assert.equal(await runner.getV3InputMedata(session), `v4s::${empty}`);
  assert.deepEqual(readSuitePrefix(await runner.getV3InputMedata(session)), { suite: 2, session: true });
  assert.equal(session.inputCid, '');
});
