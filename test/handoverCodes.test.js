// The task codes of a session handed over, a terminated task and a delivery
// fault, and the result string v5: the handover and termination
// outcomes 41-43 are named and their rows send nothing again, the delivery
// faults 45 and 46 are the node's, the replay notice 54 is named, and every
// example result of pox-smart-contract-litvm spec/result-v5.json at
// SPEC_COMMIT (test/helpers/litvmSpec.js) holds its fields, the two handover
// codes being the file's constants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskStatusName } from '../enums.js';
import { rowOf } from '../resultReport.js';
import { SESSION_ERROR_CODE_NAMES } from '../session.js';
import { specOrSkip } from './helpers/litvmSpec.js';

const resultV5 = (t) => specOrSkip(t, 'result-v5.json');
// The row of a stored result of `code` whose every test stands, of a
// developer's securelock, its program started.
const rowOfCode = (code) => rowOf(null, code, 0, 30001190n, '', 0, false);

test('the handover and termination codes are named, and so is each code of the release a trustedzone signs', () => {
  assert.equal(taskStatusName(41), 'SERVICE_TRANSFERRED');
  assert.equal(taskStatusName(42), 'SERVICE_TRANSFER_FORCED');
  assert.equal(taskStatusName(43), 'TERMINATED');
  assert.equal(taskStatusName('42'), 'SERVICE_TRANSFER_FORCED');
  assert.equal(taskStatusName(40), 'CAS_ATTESTATION_FAULT');
  const names = { 8: 'EXECVE', 44: 'TRUSTEDZONE_FAILURE', 47: 'CHAIN_UNAVAILABLE', 59: 'NETWORK_UNAVAILABLE', 60: 'PAYLOAD_CRASHED', 61: 'CONTENT_TOO_LARGE', 62: 'SECURELOCK_SILENT', 63: 'PAYLOAD_LOST' };
  for (const [code, name] of Object.entries(names)) assert.equal(taskStatusName(code), name, code);
  assert.equal(taskStatusName(37), 'UNKNOWN_37');
});

test('the handover and termination codes are paid and not sent again', () => {
  for (const code of [41, 42, 43]) {
    assert.equal(rowOfCode(code).sentAgain, false, String(code));
    assert.equal(rowOfCode(code).paid, true, String(code));
  }
});

test('the delivery faults of a payload and an input, 45 and 46, are named and are the node\'s (suite2-envelope.json binding.ends)', () => {
  assert.equal(taskStatusName(45), 'PAYLOAD_DELIVERY_FAULT');
  assert.equal(taskStatusName(46), 'INPUT_DELIVERY_FAULT');
  for (const code of [45, 46]) {
    assert.equal(rowOfCode(code).name, 'delivery', String(code));
    assert.equal(rowOfCode(code).liesWith, 'the node', String(code));
    assert.equal(rowOfCode(code).sentAgain, true, String(code));
  }
  for (const code of [6, 7]) assert.equal(rowOfCode(code).sentAgain, false, String(code));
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
