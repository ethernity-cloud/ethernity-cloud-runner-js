// A task the enclave reports with a non-zero task code ends in ERROR with its
// error report kept as the result; the run's input dataset is sent with the
// request. LOCAL-mode runs talk to a stand-in for the ecld-test API; the
// chain-side result handling and the input metadata run on stand-in state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import EthernityCloudRunner from '../runner.js';
import { ECStatus, ZERO_CHECKSUM } from '../enums.js';
import { sha256 } from '../crypto.js';
import * as ipfsClient from '../ipfs.js';
import { hexToBytes } from '../suite2Crypto.js';
import { readSuitePrefix } from '../suitePrefix.js';
import { specOrSkip } from './helpers/litvmSpec.js';
import { API, Kubo } from './helpers/kubo.js';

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

// A runner whose result reader answers with `taskCode`; the rest of
// getOrderResult runs as written.
const chainResult = (taskCode, taskCodeName, value) => {
  const runner = new EthernityCloudRunner('LOCAL');
  runner.getResultFromOrder = async () => ({
    success: true, resultTaskCode: taskCodeName, resultTaskCodeInt: taskCode, result: value
  });
  return runner;
};

test('an order result with task code 0 succeeds', async () => {
  const runner = chainResult(0, 'SUCCESS', 'ok');
  await runner.getOrderResult({ ...runner.newRecord(), orderId: 12 });
  assert.equal(runner.getStatus(), ECStatus.SUCCESS);
  assert.equal(await runner.getResult(), 'ok');
});

test('an order result with a non-zero task code is an error that keeps the report', async () => {
  const report = "BASE_EXCEPTION: RuntimeError('ESR is not enabled')\nTraceback ...";
  const runner = chainResult(4, 'BASE_EXCEPTION', report);
  await runner.getOrderResult({ ...runner.newRecord(), orderId: 12 });
  assert.equal(runner.getStatus(), ECStatus.ERROR);
  assert.match(runner.getLastError(), /BASE_EXCEPTION \(4\)/);
  assert.equal(await runner.getResult(), report);
});

test('an input dataset is stored sealed as an input of suite 2 and named with its sha256', async (t) => {
  const ks = specOrSkip(t, 'key-set.json');
  if (!ks) return;
  const kubo = new Kubo().install(t);
  const storage = new ipfsClient.Storage();
  storage.initialize(API);
  const runner = new EthernityCloudRunner('LOCAL');
  const record = {
    ...runner.newRecord({ inputData: 'the dataset' }),
    storage,
    terms: { fileMaxBytes: 104857600, settings: { allowLargeFiles: false } },
    chainId: 31337n,
    pox: '0x5fc8d32690cc91d4c39d9d3abcbd16989f875707',
    account: '0xF79648481c486406F0872401bDCfdA2d6152a6E1',
    challenge: { line: null, cid: null, digest: new Uint8Array(32).fill(7) },
    trustedZone: { name: null, imageHash: null, certificate: null, keySet: { publicKey: hexToBytes(ks.vectors.images.trustedzone.publicKey), keyVersion: 1 } }
  };
  const metadata = await runner.getV3InputMedata(record);
  assert.equal(metadata, `v4:${record.inputCid}:${sha256('the dataset')}`);
  assert.deepEqual(readSuitePrefix(metadata), { suite: 2, session: false });
  assert.match(record.inputCid, /^bafkrei[a-z2-7]{52}$/);
  assert.deepEqual([...kubo.files().keys()], [record.inputCid]);
});

test('no input, or a session, is the empty input metadata of suite 2', async () => {
  const runner = new EthernityCloudRunner('LOCAL');
  const task = runner.newRecord();
  assert.equal(await runner.getV3InputMedata(task), `v4::${ZERO_CHECKSUM}`);
  const session = runner.newRecord({ inputData: 'ignored by a session', session: true });
  assert.equal(await runner.getV3InputMedata(session), `v4s::${ZERO_CHECKSUM}`);
  assert.deepEqual(readSuitePrefix(await runner.getV3InputMedata(session)), { suite: 2, session: true });
  assert.equal(session.inputCid, '');
});
