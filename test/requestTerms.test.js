// The terms of a request (requestTerms.js) against pox-smart-contract-litvm at
// SPEC_COMMIT: every case of runner-terms.json gives its add or its refusal,
// the defaults are the file's; execution-spec.json's schema, validation
// cases, normalization and relays cases; ledger.json's charges; the escrow's
// arithmetic in integers, its bound, the bound of a file and the records'
// text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import {
  EXECUTION_DEFAULTS, LARGE_FILE, MAX_ESCROW, PAID_ENDS, TermsRefused, addTerms, bidOfQuote, epcUnits, escrowOf,
  executionObject, fileMaxBytes, ledgerCharge, recordsText, relaysPerHour, settingsOf
} from '../requestTerms.js';
import { parameterSet } from './helpers/runnerWorld.js';

// The settings of a runner-terms.json case.
const caseTerms = (s) => {
  const commits = s.commits || 0;
  return {
    cpu: s.cpu, memory: s.mem, storage: s.storageGB, bandwidth: s.bw, instances: s.instances, hours: s.hours, session: false,
    headroom: 25, bid: BigInt(s.bid), maxGflops: s.ceilGflops || 0, requiredGflops: s.needGflops || 0,
    relaysPerHour: relaysPerHour('task', Math.max(1, s.hours), 1, commits), gasLevel: BigInt(s.gasLevel || 10n ** 18n),
    commits, newKeys: s.newKeys || 0, epcMiB: s.clientEpcMiB || 0, escrowWei: null, allowMarkedImage: false,
    allowLargeFiles: false, passedOver: []
  };
};

const replayed = (c, bounds) => {
  const s = c.settings;
  const terms = caseTerms(s);
  const epc = epcUnits(s.imageEpcUnits || 0, terms.epcMiB);
  const metadata = ['m'.repeat(s.metadata1Bytes), ...Array(3).fill('m'.repeat(s.metadataBytes))];
  return [epc, addTerms(terms, epc, terms.memory, terms.bid, metadata, s.claims, bounds.gflopsMax, bounds.maxOrderHours)];
};

test('every case of runner-terms.json gives its add or its refusal, the minimum score refused by its name', (t) => {
  const file = specOrSkip(t, 'runner-terms.json');
  if (!file) return;
  assert.equal(file.cases.length, 33);
  assert.equal(file.cases.filter((c) => c.name === 'version-1.2').length, 0);
  let replays = 0;
  for (const c of file.cases) {
    const { expected } = c;
    if ('minScore' in c.settings && expected.refused) {
      assert.throws(() => settingsOf(null, { minNodeScore: c.settings.minScore }, false), (e) => e instanceof TermsRefused && e.reason === 'options holds "minNodeScore", which this release does not read');
      continue;
    }
    if (expected.refused) {
      assert.throws(() => replayed(c, file.rules.bounds), (e) => e instanceof TermsRefused && e.reason === expected.refused.message, c.name);
    } else {
      const [epc, terms] = replayed(c, file.rules.bounds);
      const { args } = expected.add;
      assert.deepEqual(terms, { ...args, maxPricePerCuHourWei: BigInt(args.maxPricePerCuHourWei), gasLevel: BigInt(args.gasLevel) }, c.name);
      assert.equal(epc, expected.epcUnits, c.name);
      assert.equal(expected.add.selector, file.selectors.addDORequestV2);
    }
    replays += 1;
  }
  assert.equal(replays, 32);
});

test('the defaults of a run are runner-terms.json rules.defaults', (t) => {
  const file = specOrSkip(t, 'runner-terms.json');
  if (!file) return;
  const d = file.rules.defaults;
  const s = settingsOf(null, null, false);
  assert.deepEqual([s.maxGflops, s.relaysPerHour, s.gasLevel, s.commits, s.newKeys], [d.maxGflops, d.relaysPerHour, BigInt(d.gasLevel), d.commits, d.newKeys]);
  assert.deepEqual([s.cpu, s.memory, s.storage, s.bandwidth, s.bid, s.escrowWei], [1, 1, 40, 1, null, null]);
});

test('the execution object\'s keys and defaults are execution-spec.json\'s schema, in its order', (t) => {
  const spec = specOrSkip(t, 'execution-spec.json');
  if (!spec) return;
  const flat = Object.entries(EXECUTION_DEFAULTS).flatMap(([k, v]) => (typeof v === 'object' ? Object.entries(v).map(([k2, v2]) => [`${k}.${k2}`, v2]) : [[k, v]]));
  assert.deepEqual(flat, spec.schema.map((row) => [row.key, row.default]));
  assert.deepEqual(executionObject(null), { ...spec.defaults });
});

test('each validation case of execution-spec.json is refused with its message', (t) => {
  const spec = specOrSkip(t, 'execution-spec.json');
  if (!spec) return;
  assert.equal(spec.validationCases.length, 11);
  for (const c of spec.validationCases) {
    assert.throws(() => executionObject(c.input), (e) => e instanceof TermsRefused && e.reason === c.error, c.name);
  }
});

test('each normalization case of execution-spec.json keeps the flat keys and moves duration', (t) => {
  const spec = specOrSkip(t, 'execution-spec.json');
  if (!spec) return;
  assert.equal(spec.normalization.cases.length, 3);
  for (const c of spec.normalization.cases) {
    const { execution, duration, ...flat } = c.input;
    assert.equal(executionObject(execution, duration).durationHours, c.output.execution.durationHours, c.name);
    assert.deepEqual(flat, c.output.resources, c.name);
    assert.doesNotThrow(() => settingsOf(c.input, null, false), c.name);
  }
});

test('each relays case of execution-spec.json gives its relaysPerHour, a session\'s by the call', (t) => {
  const spec = specOrSkip(t, 'execution-spec.json');
  if (!spec) return;
  assert.equal(spec.relays.cases.length, 7);
  for (const c of spec.relays.cases) {
    assert.equal(relaysPerHour(c.mode, c.durationHours, c.expectedInputs, c.expectedCommits), c.relaysPerHour, c.name);
    const execution = { durationHours: c.durationHours, session: { expectedInputs: c.expectedInputs }, esr: { expectedCommits: c.expectedCommits } };
    assert.equal(settingsOf({ execution }, null, c.mode === 'session').relaysPerHour, c.relaysPerHour, c.name);
  }
});

test('a key the release does not read is refused by its name, in resources, options and options.v2', () => {
  for (const [resources, options, reason] of [
    [{ cpus: 1 }, null, 'resources holds "cpus", which this release does not read'],
    [null, { minNodeScore: 1 }, 'options holds "minNodeScore", which this release does not read'],
    [null, { v2: { maxBidPerCuHourWei: 1n } }, 'options.v2 holds "maxBidPerCuHourWei", which this release does not read']
  ]) {
    assert.throws(() => settingsOf(resources, options, false), (e) => e instanceof TermsRefused && e.reason === reason && e.message === `${reason}. Nothing was sent.`);
  }
});

test('a setting given stands before the execution object\'s, figures in wei are bigints and counts Numbers', () => {
  const s = settingsOf({ execution: { maxGflops: 100, esr: { expectedCommits: 4, expectedNewKeys: 1 } } }, { v2: { maxGflops: 200, commits: '6', maxPricePerCuHourWei: 7, escrowWei: '9', gasLevel: 2n * 10n ** 18n } }, false);
  assert.deepEqual([s.maxGflops, s.commits, s.newKeys, s.bid, s.escrowWei, s.gasLevel, s.relaysPerHour], [200, 6, 1, 7n, 9n, 2n * 10n ** 18n, 6]);
  for (const value of [-1, 1.5, 'x', true, '0x10']) {
    assert.throws(() => settingsOf(null, { v2: { maxGflops: value } }, false), (e) => e instanceof TermsRefused && /^the setting maxGflops is a whole number of 0 or more/.test(e.reason));
  }
  assert.throws(() => settingsOf(null, { allowLargeFiles: 'yes' }, false), (e) => e.reason === 'the setting allowLargeFiles is true or false, not "yes"');
  const flat = settingsOf({ taskPrice: 10, validators: 1, duration: 3 }, null, false);
  assert.deepEqual([flat.hours, flat.instances, flat.passedOver], [3, 1, ['taskPrice', 'validators']]);
});

test('without a bid the bid is the quote\'s price and the headroom of it, rounded down', () => {
  assert.equal(bidOfQuote(5n * 10n ** 18n, 25), 625n * 10n ** 16n);
  assert.equal(bidOfQuote(3n, 25), 3n);
  assert.equal(bidOfQuote(7n, 0), 7n);
});

test('the escrow at a bid of 5 tokens a CU-hour, the default ceiling of 400 GFLOPS, an hour and the fees of 5, 2 and 10 per cent: W floored once over the whole product, each fee by itself, the chain fee', () => {
  const [escrow, parts] = escrowOf(5n * 10n ** 18n, 0, 400, 1, 5, 2, [10, 0], 10n ** 15n);
  assert.equal(parts.work, 20n * 10n ** 18n);
  assert.deepEqual([parts.network, parts.validators, parts.trustedzone, parts.securelock], [10n ** 18n, 4n * 10n ** 17n, 2n * 10n ** 18n, 0n]);
  assert.equal(escrow, 234n * 10n ** 17n + 10n ** 15n);
  const [, odd] = escrowOf(3n, 7, 400, 3, 5, 2, [10, 3], 0n);
  assert.equal(odd.work, 0n);
  const [, floored] = escrowOf(33n, 11, 400, 1, 5, 2, [10, 3], 0n);
  assert.deepEqual([floored.work, floored.network, floored.validators, floored.trustedzone, floored.securelock], [3n, 0n, 0n, 0n, 0n]);
  const [, once] = escrowOf(7n, 15, 400, 1, 5, 2, [0, 0], 0n);
  assert.equal(once.work, 1n, 'one floor of 7 x 15 / 100, not of each factor');
});

test('an escrow above 2^96 - 1 is refused', () => {
  assert.throws(() => escrowOf(MAX_ESCROW, 6400, 400, 168, 5, 2, [0, 0], 0n), (e) => e instanceof TermsRefused && e.reason === 'escrow invalid');
  assert.doesNotThrow(() => escrowOf(100n, 100, 400, 1, 0, 0, [0, 0], MAX_ESCROW - 100n));
});

test('each charge vector of ledger.json: what the balance inside the PoX pays and what is pulled', (t) => {
  const ledger = specOrSkip(t, 'ledger.json');
  if (!ledger) return;
  assert.equal(ledger.vectors.charge.length, 30);
  for (const v of ledger.vectors.charge) {
    const balance = BigInt(v.slot) === 0n ? 0n : BigInt(v.slot) - 1n;
    assert.deepEqual(ledgerCharge(balance, BigInt(v.amount)), [BigInt(v.taken), BigInt(v.pulled)], JSON.stringify(v));
  }
});

test('the bound of a file is the smaller of the set in force and of one that waits, the default without a set', () => {
  assert.equal(fileMaxBytes([], 100), 104857600);
  const sets = [parameterSet({ effectAt: 0, fileMax: 50 }), parameterSet({ effectAt: 10, fileMax: 80 }), parameterSet({ effectAt: 200, fileMax: 60 })];
  assert.equal(fileMaxBytes(sets, 100), 60);
  assert.equal(fileMaxBytes(sets.slice(0, 2), 100), 80);
  assert.equal(fileMaxBytes(sets.slice(0, 2), 5), 50);
  assert.match(LARGE_FILE, /^This file is larger than 100 MB \(104,857,600 bytes\)\./);
});

test('the records of an image are told by its kind, and those of a custom securelock say which ends are paid', () => {
  assert.equal(recordsText('bafy', [0, 0, false, 0, false, 0]), 'The image registry holds no records of the image bafy.');
  assert.equal(recordsText('bafy', [1, 7, true, 2, false, 0]), 'The image registry records the image bafy as default release 7: its network is on, its enclave memory 2 GiB, and its minimum score not set.');
  assert.equal(recordsText('bafy', [3, 0, false, 4, true, 12500]), `The image registry records the image bafy as a custom securelock: its network is off, its enclave memory 4 GiB, and its minimum score 1.2500. ${PAID_ENDS}`);
  assert.equal(recordsText('bafy', [2, 0, true, 1, false, 0]).endsWith(PAID_ENDS), true);
});

test('the EPC minimum is the largest of 1, the image\'s units and the client\'s MiB in units of 64, above 65,535 refused', () => {
  assert.deepEqual([epcUnits(0, 0), epcUnits(3, 0), epcUnits(0, 65), epcUnits(2, 128)], [1, 3, 2, 2]);
  assert.throws(() => epcUnits(0, 65536 * 64), (e) => e.reason === 'EPC above 65,535 units');
});
