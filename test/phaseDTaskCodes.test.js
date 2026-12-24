// Phase D task codes and the result string v5: the handover and termination
// outcomes 41-43 are named, the replay notice 54 is named, and every example
// result of pox-smart-contract-litvm spec/result-v5.json at SPEC_COMMIT
// (test/helpers/litvmSpec.js) holds its fields, the two handover codes being
// the file's constants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OPERATOR_FAULT_CODES, isOperatorFaultCode, taskStatusName } from '../enums.js';
import { SESSION_ERROR_CODE_NAMES } from '../session.js';
import { specOrSkip } from './helpers/litvmSpec.js';

const resultV5 = (t) => specOrSkip(t, 'result-v5.json');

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
