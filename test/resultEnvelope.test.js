// The envelope of a task's result against pox-smart-contract-litvm spec/ at
// SPEC_COMMIT (handover.json objects.plaintexts.result,
// objects.resultVectors): which text is an envelope, which envelope is bound
// to its order, as both trustedzones read them; each case's end under code
// 0 is the file's. The three cases the file gives by their length and
// SHA-256 alone are made here from the envelope the file names. Then the
// typed and the string view of a json result: whole numbers, 1.0, a byte
// order mark, NaN and an ecld that is no number; the runner's log of a
// failed program and the state cache's default.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { specOrSkip } from './helpers/litvmSpec.js';
import { runOf, worldOrSkip } from './helpers/flowWorld.js';
import { ENVELOPE_MAX_DEPTH, StateCache, envelopeBound, envelopeMembers, parseResultEnvelope } from '../stateCache.js';
import { MAX_VALUE_DIGITS, numberIs, readJsonText } from '../jsonText.js';
import { ECLog } from '../enums.js';
import { MemoryResultKeyStore, configureResultKeyStore } from '../resultKeyStore.js';
import EthernityCloudRunner from '../runner.js';

const ORDER = 4101;
const CHALLENGE = 'c'.repeat(20);
// The cases that are no envelope by the rule: no object, nested deeper than
// 512, ecld no number of value 1, a byte order mark, NaN.
const NO_ENVELOPE = ['plain text', '5', 'deep 900', 'deep 3000', 'ecld true', 'NaN data', 'BOM', 'ecld twice', 'array', 'esr, deep 3000'];
const ESR = `"esr":{"wallet":"0x${'ab'.repeat(20)}","entries":[],"commits":[{"a":1}]}`;

after(() => configureResultKeyStore());
beforeEach(() => configureResultKeyStore({ store: new MemoryResultKeyStore() }));

// The text of a case the file gives by its length and SHA-256 alone.
const made = (name) => {
  const head = '{"ecld":1,"order_id":4101,"challenge":"cccccccccccccccccccc","ok":true,"data":';
  const deep = `${'['.repeat(3000)}${']'.repeat(3000)}`;
  return { 'deep 3000': `${head}${deep}}`, 'esr, deep 3000': `${head}${deep},${ESR}}`, 'esr, 5000 digits': `${head}${'9'.repeat(5000)},${ESR}}` }[name];
};

const casesOrSkip = (t) => {
  const h = specOrSkip(t, 'handover.json');
  if (!h) return null;
  const { cases } = h.objects.resultVectors;
  assert.equal(cases.length, 18);
  return cases.map((c) => {
    const text = 'text' in c ? c.text : made(c.name);
    const data = Buffer.from(text, 'utf8');
    assert.equal(createHash('sha256').update(data).digest('hex'), c.sha256, c.name);
    if ('bytes' in c) assert.equal(data.length, c.bytes, c.name);
    return [c, text];
  });
};

test('each case is an envelope by the rule and ends as the file states', (t) => {
  const cases = casesOrSkip(t);
  if (!cases) return;
  for (const [c, text] of cases) {
    const members = envelopeMembers(text);
    assert.equal(members === null, NO_ENVELOPE.includes(c.name), c.name);
    const ends = members !== null && !envelopeBound(members, ORDER, CHALLENGE) ? 20 : 0;
    assert.equal(ends, c.ends, c.name);
    assert.equal(c.code, 0, c.name);
  }
});

test('a bound envelope is read and every other text passes through as it stands', (t) => {
  const cases = casesOrSkip(t);
  if (!cases) return;
  for (const [c, text] of cases) {
    const parsed = parseResultEnvelope(text, ORDER, CHALLENGE);
    const bound = !NO_ENVELOPE.includes(c.name) && c.ends === 0;
    assert.equal(parsed.isEnvelope, bound, c.name);
    if (!bound) {
      assert.equal(parsed.legacy, text, c.name);
      assert.equal(parsed.raw, text, c.name);
      assert.equal(parsed.data, text, c.name);
    }
  }
  const text = made('esr, 5000 digits');
  const parsed = parseResultEnvelope(text, ORDER, CHALLENGE);
  assert.ok(parsed.isEnvelope);
  assert.equal(parsed.esr.wallet, `0x${'ab'.repeat(20)}`);
  assert.equal(parsed.data, '9'.repeat(5000));
  const typed = parseResultEnvelope(text.replace('"ok":true', '"type":"json"'), ORDER, CHALLENGE);
  assert.equal(typed.data, '9'.repeat(5000));
  assert.equal(typed.legacy, '9'.repeat(5000));
});

test('the depth bound holds at 512 and a string of brackets counts nothing', () => {
  const head = '{"ecld":1,"order_id":4101,"challenge":"cccccccccccccccccccc","data":';
  assert.equal(ENVELOPE_MAX_DEPTH, 512);
  assert.notEqual(envelopeMembers(`${head}${'['.repeat(ENVELOPE_MAX_DEPTH - 1)}${']'.repeat(ENVELOPE_MAX_DEPTH - 1)}}`), null);
  assert.equal(envelopeMembers(`${head}${'['.repeat(ENVELOPE_MAX_DEPTH)}${']'.repeat(ENVELOPE_MAX_DEPTH)}}`), null);
  assert.notEqual(envelopeMembers(`${head}"${'['.repeat(600)}\\"[["}`), null);
});

test('an envelope is bound by its order id\'s value and its challenge\'s string', () => {
  for (const [member, bound] of [
    ['"order_id":4101,"challenge":"cccccccccccccccccccc"', true],
    ['"order_id":4.101e3,"challenge":"cccccccccccccccccccc"', true],
    ['"order_id":4101,"challenge":"cccccccccccccccccccd"', false],
    ['"order_id":4100,"challenge":"cccccccccccccccccccc"', false],
    ['"challenge":"cccccccccccccccccccc"', false],
    ['"order_id":4101', false],
    ['"order_id":4101,"challenge":1', false]
  ]) {
    const members = envelopeMembers(`{"ecld":1e0,${member}}`);
    assert.notEqual(members, null, member);
    assert.equal(envelopeBound(members, ORDER, CHALLENGE), bound, member);
  }
});

// The typed view of a json envelope bound to ORDER whose member data is
// `data`, as its text.
const jsonOf = (data) => parseResultEnvelope(`{"ecld":1,"type":"json","data":${data},"order_id":4101,"challenge":"${CHALLENGE}"}`, ORDER, CHALLENGE);

test('a whole number JavaScript does not write back stands as its text, and the string view is the source text of data', () => {
  const big = jsonOf('1000000000000000001');
  assert.equal(big.data, '1000000000000000001');
  assert.equal(big.legacy, '1000000000000000001');
  const inside = jsonOf('{"balance":123456789012345678901,"n":7}');
  assert.deepEqual(inside.data, { balance: '123456789012345678901', n: 7 });
  assert.equal(inside.legacy, '{"balance":123456789012345678901,"n":7}');
  const one = jsonOf('1.0');
  assert.equal(one.data, '1.0');
  assert.equal(one.legacy, '1.0');
  const spaced = jsonOf('[ 1, 2.5,\n"x" ]');
  assert.deepEqual(spaced.data, [1, 2.5, 'x']);
  assert.equal(spaced.legacy, '[ 1, 2.5,\n"x" ]');
});

test('a byte order mark, an ecld that is no number and NaN are no envelope; a number is read by its value', () => {
  const envelope = `{"ecld":1,"order_id":4101,"challenge":"${CHALLENGE}","data":"x"}`;
  assert.equal(parseResultEnvelope(`\ufeff${envelope}`, ORDER, CHALLENGE).isEnvelope, false);
  assert.equal(parseResultEnvelope(envelope.replace('"ecld":1', '"ecld":true'), ORDER, CHALLENGE).isEnvelope, false);
  assert.equal(parseResultEnvelope(envelope.replace('"data":"x"', '"data":NaN'), ORDER, CHALLENGE).isEnvelope, false);
  assert.equal(readJsonText('{"a":1,}', 512), null);
  assert.equal(readJsonText('01', 512), null);
  assert.equal(readJsonText('{"__proto__":{"x":1}}', 512).value.__proto__.x, 1);
  for (const [text, n, is] of [['1', 1n, true], ['1.0', 1n, true], ['10e-1', 1n, true], ['0.1e1', 1n, true], ['1.5', 1n, false], ['-1', 1n, false], ['0', 0n, true], ['-0.0', 0n, true], ['1e400', 1n, false]]) {
    assert.equal(numberIs(text, n), is, text);
  }
});

test('a whole number is read by its value up to 30 digits, counted before a number is built of them', () => {
  assert.equal(MAX_VALUE_DIGITS, 30);
  assert.equal(numberIs(`1${'0'.repeat(29)}`, 10n ** 29n), true);
  assert.equal(numberIs(`1${'0'.repeat(30)}`, 10n ** 30n), false);
  assert.equal(numberIs('1e30', 10n ** 30n), false);
  assert.equal(numberIs('1e29', 10n ** 29n), true);
  assert.equal(numberIs(`0.${'0'.repeat(40)}1e41`, 1n), true);
  for (const text of ['4101', '4101.0', '4.101e3']) assert.equal(numberIs(text, 4101n), true, text);
  assert.equal(numberIs(`1${'0'.repeat(7999999)}`, 1n), false);
  assert.equal(numberIs(`9${'9'.repeat(7999999)}`, 9n), false);
  assert.equal(numberIs(`1e${'9'.repeat(8000000)}`, 1n), false);
  assert.equal(numberIs(`1e-${'9'.repeat(8000000)}`, 0n), false);
  assert.equal(numberIs(`1e${'0'.repeat(7999999)}1`, 10n), true);
});

test('the runner\'s log and its events of a failed program name its order and its code, not its text', async (t) => {
  const w = await worldOrSkip(t);
  if (!w) return;
  const text = 'BASE_EXCEPTION: the customer\'s secret 4bd5e2';
  w.result = { code: 4, text };
  w.runner.setLogLevel(ECLog.DEBUG);
  w.runner.dispatchECEvent = (message, level) => {
    w.events.push([message, level]);
    w.runner.logAppend(message, level);
  };
  assert.equal(await runOf(w), null);
  assert.equal(await w.runner.getResult(), text);
  assert.ok(w.runner.getLog().some((line) => line.includes('BASE_EXCEPTION (4)')));
  assert.ok(w.runner.getLog().every((line) => !line.includes('4bd5e2')));
  assert.ok(w.events.every(([message]) => !message.includes('4bd5e2')));
});

test('the state cache made on first use keeps its entries in memory, and a storage is the caller\'s choice', () => {
  const runner = new EthernityCloudRunner('LOCAL');
  const cache = runner._getStateCache();
  assert.ok(cache instanceof StateCache);
  assert.equal(cache.backend.constructor.name, 'MemoryBackend');
  assert.equal(new StateCache().backend.constructor.name, 'MemoryBackend');
  const kept = new Map();
  const backend = { get: (k) => kept.get(k), set: (k, v) => kept.set(k, v) };
  const registry = `0x${'AB'.repeat(20)}`;
  const wallet = `0x${'Cd'.repeat(20)}`;
  runner.enableStateCache(backend).set('8995', registry, 'demo', wallet, 'k', 'v', 1, 'cid');
  assert.deepEqual([...kept.keys()], [`8995|0x${'ab'.repeat(20)}|"demo"|0x${'cd'.repeat(20)}|k`]);
  assert.deepEqual(runner._getStateCache().get('8995', registry.toLowerCase(), 'demo', wallet, 'k'), {
    state: 'v', version: 1, cid: 'cid', wallet, chainId: '8995', registry, secureLock: 'demo', savedAt: kept.values().next().value.savedAt
  });
  assert.equal(runner._getStateCache().get('80002', registry, 'demo', wallet, 'k'), null);
  assert.equal(runner._getStateCache().get('8995', `0x${'ef'.repeat(20)}`, 'demo', wallet, 'k'), null);
  assert.equal(runner._getStateCache().get('8995', registry, 'other', wallet, 'k'), null);
});
