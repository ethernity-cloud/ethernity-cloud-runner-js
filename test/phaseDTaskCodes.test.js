// Phase D task codes and the result string v5: the handover and termination
// outcomes 41-43 are named, the replay notice 54 is named, and every example
// result of pox-smart-contract-litvm spec/result-v5.json at SPEC_COMMIT
// (test/helpers/litvmSpec.js) parses through parseTransactionBytes to its
// version, task code, checksum and challenge, and the two handover codes are
// the file's constants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import EthernityCloudRunner from '../runner.js';
import { ECOrderTaskStatus, OPERATOR_FAULT_CODES, isOperatorFaultCode, taskStatusName } from '../enums.js';
import { SESSION_ERROR_CODE_NAMES } from '../session.js';
import contractBloxberg from '../contract/abi/etnyAbi.js';
import { specOrSkip } from './helpers/litvmSpec.js';

const resultV5 = (t) => specOrSkip(t, 'result-v5.json');
const ORDER_ID = 1234;
const POX = '0x549A6E06BB2084100148D50F51CF77a3436C3Ae7';
const wallet = ethers.Wallet.createRandom();

// The embedded result transaction of a trustedzone: _addResultToOrder(orderId,
// result), signed by the task wallet.
const signedResult = async (result) => {
  const iface = new ethers.Interface(contractBloxberg.abi);
  return wallet.signTransaction({
    to: POX,
    chainId: 8995,
    nonce: 0,
    gasLimit: 1000000,
    gasPrice: 1000000,
    data: iface.encodeFunctionData('_addResultToOrder', [ORDER_ID, result])
  });
};

test('the handover and termination codes are named', () => {
  assert.equal(taskStatusName(41), 'SERVICE_TRANSFERRED');
  assert.equal(taskStatusName(42), 'SERVICE_TRANSFER_FORCED');
  assert.equal(taskStatusName(43), 'TERMINATED');
  assert.equal(taskStatusName('42'), 'SERVICE_TRANSFER_FORCED');
  assert.equal(taskStatusName(40), 'CAS_ATTESTATION_FAULT');
  assert.equal(taskStatusName(44), 'UNKNOWN_44');
});

test('the handover and termination codes are not operator faults', () => {
  assert.deepEqual(OPERATOR_FAULT_CODES, [37, 39, 40, 45, 46]);
  for (const code of [41, 42, 43]) {
    assert.equal(isOperatorFaultCode(code), false);
  }
});

test('the delivery faults of a payload and an input, 45 and 46, are named and are the operator\'s (suite2-envelope.json binding.ends)', () => {
  assert.equal(taskStatusName(45), 'PAYLOAD_DELIVERY_FAULT');
  assert.equal(taskStatusName(46), 'INPUT_DELIVERY_FAULT');
  assert.equal(isOperatorFaultCode(45), true);
  assert.equal(isOperatorFaultCode('46'), true);
  assert.equal(isOperatorFaultCode(6), false);
  assert.equal(isOperatorFaultCode(7), false);
});

test('the replay notice 54 is named among the session error codes', () => {
  assert.equal(SESSION_ERROR_CODE_NAMES[53], 'unsupported-securelock');
  assert.equal(SESSION_ERROR_CODE_NAMES[54], 'session-replay-unavailable');
});

test('every v5 example of the fixture holds fifteen fields, and one example carries each handover code of its constants', (t) => {
  const fixture = resultV5(t);
  if (!fixture) return;
  assert.equal(fixture.version, 'v5');
  assert.equal(fixture.fieldCount, 15);
  const examples = Object.values(fixture.examples);
  for (const example of examples) {
    assert.equal(example.result.split(fixture.separator).length, fixture.fieldCount, example.name);
  }
  const codes = examples.map((example) => example.inputs.taskCode);
  for (const code of [fixture.constants.serviceTransferredCode, fixture.constants.serviceTransferForcedCode]) {
    assert.equal(codes.filter((c) => c === code).length, 1, `task code ${code}`);
  }
});

test('parseTransactionBytes reads every v5 example to its version, task code, checksum and challenge', async (t) => {
  const fixture = resultV5(t);
  if (!fixture) return;
  const runner = new EthernityCloudRunner('LOCAL');
  runner.protocolAbi = contractBloxberg.abi;
  for (const example of Object.values(fixture.examples)) {
    const parsed = runner.parseTransactionBytes(await signedResult(example.result));
    const field = (name) => example.fields.find((f) => f.name === name).value;
    assert.equal(parsed.version, 'v5', example.name);
    assert.equal(parsed.from, wallet.address, example.name);
    assert.equal(parsed.to, POX, example.name);
    assert.equal(parsed.chainId, 8995n, example.name);
    assert.equal(parsed.orderId, BigInt(ORDER_ID), example.name);
    assert.equal(parsed.taskCode, String(example.inputs.taskCode), example.name);
    assert.equal(parsed.taskCode, field('taskCode'), example.name);
    assert.equal(parsed.taskCodeString, ECOrderTaskStatus[example.inputs.taskCode], example.name);
    assert.doesNotMatch(parsed.taskCodeString, /^UNKNOWN_/, example.name);
    assert.equal(parsed.checksum, field('resultChecksum'), example.name);
    assert.equal(parsed.enclaveChallenge, field('enclaveChallenge'), example.name);
  }
});

test('a transferred and a forced-transfer result are reported by name', async (t) => {
  const fixture = resultV5(t);
  if (!fixture) return;
  const runner = new EthernityCloudRunner('LOCAL');
  runner.protocolAbi = contractBloxberg.abi;
  const byCode = {};
  for (const example of Object.values(fixture.examples)) {
    byCode[example.inputs.taskCode] = example;
  }
  const { serviceTransferredCode, serviceTransferForcedCode } = fixture.constants;
  assert.equal(runner.parseTransactionBytes(await signedResult(byCode[serviceTransferredCode].result)).taskCodeString, 'SERVICE_TRANSFERRED');
  assert.equal(runner.parseTransactionBytes(await signedResult(byCode[serviceTransferForcedCode].result)).taskCodeString, 'SERVICE_TRANSFER_FORCED');
});
