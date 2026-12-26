// The terms of a request on a PoX 2.0 network, held before anything is sent.
//
// - The settings: options.v2 of a run (SETTINGS), its switches
//   (options.allowMarkedImage, options.allowLargeFiles), the resources
//   (cpu, memory, storage, bandwidth, the flat keys of the releases before,
//   read as execution-spec.json's normalization reads them) and their
//   execution object, held to execution-spec.json's schema in its order
//   (executionObject). A key the release does not read is refused by its
//   name: the escrow is counted from the settings, and a key passed over
//   would price another run than the caller wrote.
// - The add: addDORequestV2's arguments of the settings (addTerms), refused
//   before anything is sent with the PoX's revert string where the PoX would
//   revert (runner-terms.json; the bounds of the pricing's params()).
// - The escrow at one block, in integers (escrowOf): W = bid x G x hours /
//   100 with one floor, G the ceiling or the pricing's gflopsMaxDefault; the
//   network's and the validators' fee percent and the two publishers' fee
//   percent of W, each floored by itself; and the chain fee. The PoX takes it
//   from the wallet's balance inside the PoX first and pulls the rest
//   (ledgerCharge).
// - The reads of the terms at one block (TermsReads): the price, the
//   pricing's bounds, the fees, the chain fee and its serving gas, the lowest
//   bid of a listed node, the images' records, a pinned node's standing, the
//   parameter set's bound of a file, the wallet's open requests, and the
//   cheapest AVAILABLE offer that covers a request (offerAsk, the reader's
//   cheapestOffer).
import { ethers } from 'ethers';
import {
  MATCHING_ABI, MATCH_READER_ABI, PRICING_ABI, READER_ABI, SET_EFFECT_AT, SET_FILE_MAX_BYTES
} from './contract/abi/poxAbi.js';

// The keys of options.v2 this release reads, and which of them are figures
// in wei (bigints; the others are counts).
export const SETTINGS = ['maxPricePerCuHourWei', 'maxGflops', 'requiredGflops', 'relaysPerHour', 'gasLevel', 'commits', 'newKeys', 'epcMiB', 'escrowWei'];
const WEI_SETTINGS = ['maxPricePerCuHourWei', 'gasLevel', 'escrowWei'];
// The keys of a run's resources this release reads: the resources, the
// execution object and the flat keys of the releases before, of which
// taskPrice and validators of 1 are passed over, which is told, and
// duration is execution.durationHours.
export const RESOURCES = ['cpu', 'memory', 'storage', 'bandwidth', 'execution', 'taskPrice', 'validators', 'duration'];
// The keys of a run's options this release reads.
export const OPTIONS = ['inputData', 'v2', 'allowMarkedImage', 'allowLargeFiles', 'orderWaitSeconds', 'maxRetries', 'retryDelayMs', 'trustedZoneEnclave'];
// The resources a run gives none of.
export const DEFAULT_RESOURCES = { cpu: 1, memory: 1, storage: 40, bandwidth: 1 };

export const MAX_RESOURCE = 255;
export const MAX_PRICE = 2n ** 88n - 1n;
export const MAX_ESCROW = 2n ** 96n - 1n;
export const MAX_GAS_LEVEL = 2n ** 128n - 1n;
export const MIN_GAS_LEVEL = 10n ** 18n;
export const MAX_DECLARED = 256;
export const MAX_EPC_UNITS = 65535;
export const EPC_UNIT_MIB = 64;
const MAX_NEED_WITHOUT_CEILING = 65535;
// The GFLOPS a request that states none needs where its ceiling is none or
// DEFAULT_NEED_GFLOPS or more (spec/matching.md section 4, need).
export const DEFAULT_NEED_GFLOPS = 100;
export const METADATA_MAX_BYTES = 2048;
// A file's bound where the PoX names no PoxMatching or no parameter set
// stands (verdict-word.json memberRecords.sizeLimit).
export const DEFAULT_FILE_MAX_BYTES = 104857600;
// Where bidQuoteFor starts its walk: the highest band.
export const FIRST_BAND = 49;
// The entries a page of bidQuoteFor reads, by the network's name in the
// specification (spec/matching.md).
export const QUOTE_PAGE = { bloxberg_testnet: 650, bloxberg_mainnet: 650, amoy: 800, polygon: 800, litvm_liteforge: 1450 };
export const QUOTE_PAGE_DEFAULT = 650;
// minBidWei while no node is counted.
export const NO_NODE = 2n ** 256n - 1n;
// A request's and an order's states.
export const REQUEST_AVAILABLE = 0;
export const REQUEST_BOOKED = 1;
export const REQUEST_CANCELED = 2;
export const ORDER_OPEN = 0;
export const ORDER_PROCESSING = 1;
export const ORDER_CLOSED = 2;
export const ORDER_CANCELED = 3;
// The kinds of an image's records (ECImageRegistryV4).
const KIND_DEFAULT_RELEASE = 1;
const KIND_NATIVE_PYTHON = 2;
const KIND_CUSTOM = 3;

export const CLAIMS_ON = 'This network serves requests by claims, which this release does not read; nothing was sent.';
export const LARGE_FILE = 'This file is larger than 100 MB (104,857,600 bytes). Its checksum is not checked against the file the operator delivers. If a checksum error shows, the task is paid as run and the operator is not charged.';
export const PAID_ENDS = 'A task of this dApp whose program began and that ends under code 20 or 62 is paid.';
// Told before an add of each request of the wallet that is still open
// (runner.tellOpenRequests).
export const STILL_OPEN = (id, escrow) => `Request ${id} of this wallet is still open with an escrow of ${escrow} wei: attachTask or cancelRequest. This run adds another one.`;
// Told before the add of a run that declares no commits.
export const NO_COMMITS = 'This run declares no commits (execution.esr.expectedCommits 0): a dApp that commits state ends under code 34.';

// A run's terms refused before anything is sent: `reason` is the PoX's
// revert string where the PoX would revert, else the runner's own.
export class TermsRefused extends Error {
  constructor(reason, detail = '') {
    super(`${detail ? `${detail}: ` : ''}${reason}. Nothing was sent.`);
    this.name = 'TermsRefused';
    this.reason = reason;
  }
}

// ---- the execution object (execution-spec.json) ----

export const EXECUTION_DEFAULTS = {
  mode: 'task',
  durationHours: 1,
  parallelism: 1,
  maxGflops: 0,
  headroomPercent: 25,
  session: { expectedInputs: 1, keepOpen: false, renew: false, maxRenewals: 0 },
  esr: { expectedCommits: 0, expectedNewKeys: 0 }
};

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const whole = (value) => Number.isInteger(value);

const refuseUnknown = (given, defaults, where) => {
  if (!isObject(given)) throw new TermsRefused(`${where} must be an object`);
  for (const [key, value] of Object.entries(given)) {
    if (!(key in defaults)) throw new TermsRefused(`${where} has an unknown key "${key}"`);
    if (isObject(defaults[key])) refuseUnknown(value, defaults[key], `${where}.${key}`);
  }
};

// The execution object of a run: `given` with the defaults for what it
// leaves out (null is no value), and the flat `duration` as its
// durationHours where it gives none (execution-spec.json normalization).
// TermsRefused, naming the first check of the schema's order that fails,
// with the schema's message.
export const executionObject = (given, duration = null) => {
  const object = given == null ? {} : given;
  refuseUnknown(object, EXECUTION_DEFAULTS, 'execution');
  const pick = (block, key, fallback) => (block && block[key] != null ? block[key] : fallback);
  const execution = {};
  for (const [key, value] of Object.entries(EXECUTION_DEFAULTS)) {
    execution[key] = isObject(value)
      ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, pick(object[key], k, v)]))
      : pick(object, key, value);
  }
  if (object.durationHours == null && duration != null) execution.durationHours = duration;
  const { session, esr } = execution;
  const checks = [
    [execution.mode === 'task' || execution.mode === 'session', 'execution.mode must be "task" or "session"'],
    [whole(execution.durationHours) && execution.durationHours >= 1 && execution.durationHours <= 65535, 'execution.durationHours must be an integer between 1 and 65535'],
    [whole(execution.parallelism) && execution.parallelism >= 1, 'execution.parallelism must be an integer >= 1'],
    [whole(execution.maxGflops) && execution.maxGflops >= 0, 'execution.maxGflops must be an integer >= 0 (GFLOPS; 0 = any node)'],
    [whole(execution.headroomPercent) && execution.headroomPercent >= 0 && execution.headroomPercent <= 100, 'execution.headroomPercent must be an integer between 0 and 100'],
    [whole(session.expectedInputs) && session.expectedInputs >= 1 && session.expectedInputs <= 256, 'execution.session.expectedInputs must be an integer between 1 and 256'],
    [typeof session.keepOpen === 'boolean', 'execution.session.keepOpen must be true or false'],
    [typeof session.renew === 'boolean', 'execution.session.renew must be true or false'],
    [whole(session.maxRenewals) && session.maxRenewals >= 0, 'execution.session.maxRenewals must be an integer >= 0'],
    [!session.renew || session.maxRenewals >= 1, 'execution.session.maxRenewals must be >= 1 when execution.session.renew is true'],
    [whole(esr.expectedCommits) && esr.expectedCommits >= 0 && esr.expectedCommits <= MAX_DECLARED, 'execution.esr.expectedCommits must be an integer between 0 and 256'],
    [whole(esr.expectedNewKeys) && esr.expectedNewKeys >= 0 && esr.expectedNewKeys <= esr.expectedCommits, 'execution.esr.expectedNewKeys must be an integer between 0 and execution.esr.expectedCommits']
  ];
  for (const [passed, message] of checks) {
    if (!passed) throw new TermsRefused(message);
  }
  return execution;
};

// addDORequestV2's relaysPerHour (execution-spec.json relays.rule): in mode
// task 0 without a commit, else ceil(commits / hours) and at least 1; in mode
// session ceil((expectedInputs + 1 + floor(commits / 16)) / hours).
export const relaysPerHour = (mode, hours, expectedInputs, expectedCommits) => {
  if (mode === 'session') return Math.ceil((expectedInputs + 1 + Math.floor(expectedCommits / 16)) / hours);
  if (expectedCommits === 0) return 0;
  return Math.max(1, Math.ceil(expectedCommits / hours));
};

// ---- the settings ----

// The figure `value` of the setting `key`, as v2TermsOf took one: a bigint,
// a string of decimal digits or a safe integer, of 0 or more; a bigint for a
// figure in wei, a Number for a count; `fallback` where none is given.
const figure = (key, value, fallback) => {
  if (value === undefined || value === null) return fallback;
  let parsed = null;
  if (typeof value === 'bigint') parsed = value;
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) parsed = BigInt(value.trim());
  else if (typeof value === 'number' && Number.isSafeInteger(value)) parsed = BigInt(value);
  if (parsed === null || parsed < 0n) throw new TermsRefused(`the setting ${key} is a whole number of 0 or more, not ${typeof value === 'bigint' ? `${value}n` : JSON.stringify(value)}`);
  if (WEI_SETTINGS.includes(key)) return parsed;
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) throw new TermsRefused(`the setting ${key} is a whole number of 0 or more, not ${parsed}`);
  return Number(parsed);
};

// Refuses a key of `object` (named `where`) outside `known`, by its name.
const refuseUnread = (object, known, where) => {
  for (const key of Object.keys(object)) {
    if (!known.includes(key)) throw new TermsRefused(`${where} holds "${key}", which this release does not read`);
  }
};

// The settings of a run's `resources` and `options` (null: the defaults),
// for a session's request where `session` is true, with `mode`, the
// execution object's ('task' or 'session'). TermsRefused for a key the
// release does not read, by its name, for an execution object outside its
// schema, for a setting that is no whole number of 0 or more and for a
// switch that is no boolean. A setting given stands before the execution
// object's value of it.
export const settingsOf = (resources, options, session) => {
  const r = resources == null ? {} : resources;
  const o = options == null ? {} : options;
  if (!isObject(r)) throw new TermsRefused('resources must be an object');
  if (!isObject(o)) throw new TermsRefused('options must be an object');
  refuseUnread(r, RESOURCES, 'resources');
  refuseUnread(o, OPTIONS, 'options');
  const v2 = o.v2 == null ? {} : o.v2;
  if (!isObject(v2)) throw new TermsRefused('options.v2 must be an object');
  refuseUnread(v2, SETTINGS, 'options.v2');
  for (const key of ['allowMarkedImage', 'allowLargeFiles']) {
    if (o[key] !== undefined && typeof o[key] !== 'boolean') throw new TermsRefused(`the setting ${key} is true or false, not ${JSON.stringify(o[key])}`);
  }
  const duration = figure('duration', r.duration, null);
  const execution = executionObject(r.execution, duration);
  const passedOver = ['taskPrice', 'validators'].filter((key) => key in r);
  const commits = figure('commits', v2.commits, execution.esr.expectedCommits);
  const newKeys = figure('newKeys', v2.newKeys, execution.esr.expectedNewKeys);
  const hours = execution.durationHours;
  let relays = figure('relaysPerHour', v2.relaysPerHour, null);
  if (relays === null) relays = relaysPerHour(session ? 'session' : 'task', hours, execution.session.expectedInputs, commits);
  return {
    cpu: figure('cpu', r.cpu, DEFAULT_RESOURCES.cpu),
    memory: figure('memory', r.memory, DEFAULT_RESOURCES.memory),
    storage: figure('storage', r.storage, DEFAULT_RESOURCES.storage),
    bandwidth: figure('bandwidth', r.bandwidth, DEFAULT_RESOURCES.bandwidth),
    instances: figure('validators', r.validators, 1),
    hours,
    session,
    mode: execution.mode,
    headroom: execution.headroomPercent,
    bid: figure('maxPricePerCuHourWei', v2.maxPricePerCuHourWei, null),
    maxGflops: figure('maxGflops', v2.maxGflops, execution.maxGflops),
    requiredGflops: figure('requiredGflops', v2.requiredGflops, 0),
    relaysPerHour: relays,
    gasLevel: figure('gasLevel', v2.gasLevel, MIN_GAS_LEVEL),
    commits,
    newKeys,
    epcMiB: figure('epcMiB', v2.epcMiB, 0),
    escrowWei: figure('escrowWei', v2.escrowWei, null),
    allowMarkedImage: o.allowMarkedImage === true,
    allowLargeFiles: o.allowLargeFiles === true,
    passedOver
  };
};

// The EPC minimum of a request (runner-terms.json rules.epc): the largest of
// 1, the image's units and the client's MiB in whole units of 64 MiB,
// rounded up; above MAX_EPC_UNITS refused.
export const epcUnits = (imageUnits, clientMiB) => {
  const units = Math.max(1, Number(imageUnits), Math.ceil(Number(clientMiB) / EPC_UNIT_MIB));
  if (units > MAX_EPC_UNITS) throw new TermsRefused('EPC above 65,535 units');
  return units;
};

// The bid where none is given: the quote's price and `headroom` per cent of
// it on top, rounded down (execution-spec.json headroomPercent).
export const bidOfQuote = (price, headroom) => (BigInt(price) * BigInt(100 + headroom)) / 100n;

const utf8Length = (text) => ethers.toUtf8Bytes(String(text)).length;

// addDORequestV2's arguments but the strings, of `terms` with the EPC
// minimum `epc`, the request's memory `memory` (its enclave memory too) and
// the bid `bid`; TermsRefused, in the PoX's order and with its revert
// strings, where the PoX would refuse the add (runner-terms.json; the
// pricing's gflopsMax and maxOrderHours), and for more than one instance
// under claims.
export const addTerms = (terms, epc, memory, bid, metadata, claims, gflopsMax, maxOrderHours) => {
  if (terms.instances !== 1) throw new TermsRefused(claims ? 'validators above 1 under claims' : 'instance invalid');
  if (terms.commits > MAX_DECLARED || terms.newKeys > MAX_DECLARED) throw new TermsRefused('commits invalid');
  if (bid < 1n || bid > MAX_PRICE) throw new TermsRefused('price invalid');
  if (terms.gasLevel > MAX_GAS_LEVEL) throw new TermsRefused('gasLevel invalid');
  if (terms.hours < 1 || terms.hours > maxOrderHours) throw new TermsRefused('duration invalid');
  if (terms.maxGflops > gflopsMax || terms.requiredGflops > (terms.maxGflops || MAX_NEED_WITHOUT_CEILING)) throw new TermsRefused('maxGflops invalid');
  if (terms.gasLevel < MIN_GAS_LEVEL) throw new TermsRefused('gasLevel below average');
  for (const [value, reason] of [[terms.cpu, 'cpu invalid'], [memory, 'mem invalid'], [terms.bandwidth, 'bw invalid'], [terms.storage, 'strg invalid']]) {
    if (value < 1 || value > MAX_RESOURCE) throw new TermsRefused(reason);
  }
  if (utf8Length(metadata[0]) > METADATA_MAX_BYTES) throw new TermsRefused('metadata1 too long');
  if (metadata.slice(1).some((text) => utf8Length(text) > METADATA_MAX_BYTES)) throw new TermsRefused('metadata too long');
  return {
    resources: { cpu: terms.cpu, memGB: memory, storageGB: terms.storage, bandwidthMbps: terms.bandwidth, enclaveGiB: memory, epcUnits: epc, gflops: terms.requiredGflops },
    maxGflops: terms.maxGflops,
    duration: terms.hours,
    instances: 1,
    maxPricePerCuHourWei: bid,
    relaysPerHour: terms.relaysPerHour,
    gasLevel: terms.gasLevel,
    commits: terms.commits,
    newKeys: terms.newKeys
  };
};

// The GFLOPS an offer holds at the least to cover a request (spec/matching.md
// section 4, need; the node agent and PoxMatching hold an offer to it): the
// figure the request states, `required`; where it states none, its
// `ceiling` where that is 1 to DEFAULT_NEED_GFLOPS - 1, else
// DEFAULT_NEED_GFLOPS.
export const needGflops = (required, ceiling) => {
  if (Number(required)) return Number(required);
  return Number(ceiling) > 0 && Number(ceiling) < DEFAULT_NEED_GFLOPS ? Number(ceiling) : DEFAULT_NEED_GFLOPS;
};

// [ask, ceiling] of addTerms' object, what the reader's cheapestOffer is
// asked of offers: the add's resources with the GFLOPS of needGflops, and the
// add's ceiling alone (0 for none).
export const offerAsk = (terms) => {
  const r = terms.resources;
  return [[r.cpu, r.memGB, r.storageGB, r.bandwidthMbps, r.enclaveGiB, r.epcUnits, needGflops(r.gflops, terms.maxGflops)], terms.maxGflops];
};

// addDORequestV2's arguments in their order, from addTerms' object and the
// four strings.
export const addArguments = (terms, metadata) => {
  const r = terms.resources;
  return [[r.cpu, r.memGB, r.storageGB, r.bandwidthMbps, r.enclaveGiB, r.epcUnits, r.gflops], terms.maxGflops, terms.duration,
    terms.instances, terms.maxPricePerCuHourWei, terms.relaysPerHour, terms.gasLevel, terms.commits, terms.newKeys, ...metadata];
};

// ---- the escrow and the ledger ----

// [escrow, parts] of an add: the work W = bid x G x hours / 100 with one
// floor, G `ceiling` or `defaultGflops` where it is 0; the network's, the
// validators', the template's and the securelock's fee percent of W, each
// floored by itself; the chain fee. TermsRefused ('escrow invalid') above
// MAX_ESCROW.
export const escrowOf = (bid, ceiling, defaultGflops, hours, networkFee, validatorFee, publisherFees, chainFee) => {
  const gflops = BigInt(ceiling || defaultGflops);
  const work = (BigInt(bid) * gflops * BigInt(hours)) / 100n;
  const percent = (p) => (work * BigInt(p)) / 100n;
  const parts = {
    work,
    network: percent(networkFee),
    validators: percent(validatorFee),
    trustedzone: percent(publisherFees[0]),
    securelock: percent(publisherFees[1]),
    chain: BigInt(chainFee)
  };
  const escrow = Object.values(parts).reduce((a, b) => a + b, 0n);
  if (escrow > MAX_ESCROW) throw new TermsRefused('escrow invalid');
  return [escrow, parts];
};

// [taken, pulled] of a charge of `amount` on a wallet whose balance inside
// the PoX is `balance` (ledger.json rules.charge): the balance pays as far
// as it goes, the rest is pulled from the token.
export const ledgerCharge = (balance, amount) => {
  const taken = balance < amount ? balance : amount;
  return [taken, amount - taken];
};

// The bound of a file: the smaller of fileMaxBytes of the parameter set in
// force at `now` (the newest whose effectAt is at or before it) and of each
// set that waits (effectAt after it); DEFAULT_FILE_MAX_BYTES where no set
// stands.
export const fileMaxBytes = (sets, now) => {
  const inForce = sets.filter((s) => Number(s[SET_EFFECT_AT]) <= now);
  const held = (inForce.length ? [inForce.reduce((a, b) => (Number(b[SET_EFFECT_AT]) > Number(a[SET_EFFECT_AT]) ? b : a))] : [])
    .concat(sets.filter((s) => Number(s[SET_EFFECT_AT]) > now));
  return held.length ? Math.min(...held.map((s) => Number(s[SET_FILE_MAX_BYTES]))) : DEFAULT_FILE_MAX_BYTES;
};

// The key PoxMatching's imageHealth takes: the first 31 bytes of keccak256
// of the image's CID.
export const imageKey = (imageCid) => ethers.dataSlice(ethers.keccak256(ethers.toUtf8Bytes(imageCid)), 0, 31);

// What the image registry records of a securelock image (imageRecords): its
// kind, whether its network is on, its enclave memory and its minimum score;
// for native Python and a custom securelock also PAID_ENDS.
export const recordsText = (imageCid, records) => {
  const [kind, release, networkOn, memory, scoreSet, score] = records;
  if (Number(kind) === 0) return `The image registry holds no records of the image ${imageCid}.`;
  const named = { [KIND_DEFAULT_RELEASE]: `default release ${release}`, [KIND_NATIVE_PYTHON]: 'native Python', [KIND_CUSTOM]: 'a custom securelock' }[Number(kind)] || `kind ${kind}`;
  let text = `The image registry records the image ${imageCid} as ${named}: its network is ${networkOn ? 'on' : 'off'}, its enclave memory ${memory} GiB, and its minimum score ${scoreSet ? (Number(score) / 10000).toFixed(4) : 'not set'}.`;
  if ([KIND_NATIVE_PYTHON, KIND_CUSTOM].includes(Number(kind))) text += ` ${PAID_ENDS}`;
  return text;
};

// ---- the reads at one block ----

export class TermsReads {
  // The reads of a request's terms through `reads` (chainReads.ChainReads)
  // at the block each call names: `pox` the PoX's ethers contract, `token`
  // the token's, `at(address, abi)` a contract on the same provider, `named`
  // the contracts the PoX names (runner.verifyProtocol).
  constructor(reads, pox, token, at, named) {
    this.reads = reads;
    this.pox = pox;
    this.token = token;
    this.named = named;
    this.contractAt = at;
    this.pricing = at(named.pricing, PRICING_ABI);
    this.reader = at(named.reader, READER_ABI);
    this.matching = BigInt(named.matching) === 0n ? null : at(named.matching, MATCHING_ABI);
  }

  call(block, contract, name, ...args) {
    return this.reads.call(block, contract, name, ...args);
  }

  // The pricing's params() at `block`, as an array of its 18 members.
  async params(block) {
    return [...(await this.call(block, this.pricing, 'params'))];
  }

  // The first value of the reader's quote(): the price per CU-hour.
  async price(block) {
    return BigInt((await this.call(block, this.reader, 'quote'))[0]);
  }

  async claimsOn(block) {
    return this.matching !== null && Boolean(await this.call(block, this.matching, 'claimsOn'));
  }

  async parameterSets(block) {
    if (this.matching === null) return [];
    const count = Number(await this.call(block, this.matching, 'parameterSetCount'));
    const sets = [];
    for (let i = 0; i < count; i += 1) sets.push([...(await this.call(block, this.matching, 'parameterSet', i))]);
    return sets;
  }

  // [the network's fee percent, the validators', [the template's, the
  // securelock's]].
  async fees(block, metadata1) {
    return [
      Number(await this.call(block, this.pox, 'NETWORK_FEE_PERCENT')),
      Number(await this.call(block, this.pox, 'VALIDATOR_FEE_PERCENT')),
      [...(await this.call(block, this.pox, 'publisherFees', metadata1))].map(Number)
    ];
  }

  // [the chain fee, its serving gas in gas units] of chainFeeOf.
  async chainFee(block, terms) {
    const [fee, , serving] = await this.call(block, this.pox, 'chainFeeOf', terms.relaysPerHour, terms.hours, terms.gasLevel, terms.session, terms.commits, terms.newKeys);
    return [BigInt(fee), BigInt(serving)];
  }

  // The lowest bid at which a listed node matches (bidQuoteFor of the reader
  // the PoxMatching names, every page); null where the PoX names no
  // PoxMatching or no node is counted.
  async lowestBid(block, terms, memory, epc, trustedZone, page) {
    if (this.matching === null) return null;
    const reader = this.contractAt(await this.call(block, this.matching, 'reader'), MATCH_READER_ABI);
    const template = ethers.keccak256(ethers.toUtf8Bytes(trustedZone));
    let band = FIRST_BAND;
    let start = 0n;
    let carry = 0n;
    for (;;) {
      const answer = await this.call(block, reader, 'bidQuoteFor', Math.min(terms.cpu, 255), Math.min(memory, 255), Math.min(terms.storage, 255),
        Math.min(terms.bandwidth, 255), terms.hours, terms.requiredGflops, terms.maxGflops, epc, template, 0, band, start, page, carry);
      carry = BigInt(answer[1]);
      band = Number(answer[3]);
      start = BigInt(answer[4]);
      if (answer[5]) return carry === NO_NODE ? null : carry;
    }
  }

  async ledgerBalance(block, wallet) {
    return BigInt(await this.call(block, this.pox, 'balanceOfLedger', wallet));
  }

  async tokenBalance(block, wallet) {
    return BigInt(await this.call(block, this.token, 'balanceOf', wallet));
  }

  async allowance(block, wallet) {
    return BigInt(await this.call(block, this.token, 'allowance', wallet, await this.pox.getAddress()));
  }

  // [imageRecords, imageEpcUnits] of a securelock image.
  async image(block, registry, imageCid) {
    return [[...(await this.call(block, registry, 'imageRecords', imageCid))], Number(await this.call(block, registry, 'imageEpcUnits', imageCid))];
  }

  // Whether PoxMatching marks the image (imageHealth), false where the PoX
  // names none.
  async marked(block, imageCid) {
    if (this.matching === null) return false;
    return Boolean((await this.call(block, this.matching, 'imageHealth', imageKey(imageCid)))[4]);
  }

  // Why a request pinned to `node` gets no order, or null: no record in
  // force, no offer, no bond, paused, or banned until a time.
  async nodeRefusal(block, node, now) {
    const terms = await this.call(block, this.pox, 'nodeTermsOf', node);
    const record = await this.call(block, this.pox, 'recordOf', node);
    if (!terms[0]) return `the node ${node} holds no record in force`;
    if (record[7].length === 0) return `the node ${node} holds no offer`;
    if (!terms[1]) return `the node ${node} holds no bond`;
    if (terms[7]) return `the node ${node} is paused`;
    if (this.matching !== null) {
      const bannedUntil = Number((await this.call(block, this.matching, 'nodeStanding', node))[2]);
      if (bannedUntil > now) return `the node ${node} is banned until ${bannedUntil}`;
    }
    return null;
  }

  // The PoX's count of DP requests (_getDPRequestsCount), every offer ever
  // added.
  async dpRequests(block) {
    return Number(await this.call(block, this.pox, '_getDPRequestsCount'));
  }

  // { id, tipPerCuHourWei, gflops } of the cheapest AVAILABLE offer among DP
  // requests `first` to `last` - 1 that covers `ask` and whose GFLOPS are at
  // most `maxGflops` (0: any), the reader's cheapestOffer of each window of
  // `window` ids: the lowest tip, between equal tips the lowest id; null
  // where none does.
  async cheapestOffer(block, ask, maxGflops, first, last, window) {
    let best = null;
    for (let start = first; start < last; start += window) {
      const [id, tip, gflops] = await this.call(block, this.reader, 'cheapestOffer', start, Math.min(window, last - start), ask, maxGflops);
      const found = { id: Number(id), tipPerCuHourWei: BigInt(tip), gflops: Number(gflops) };
      if (found.gflops !== 0 && (best === null || found.tipPerCuHourWei < best.tipPerCuHourWei || (found.tipPerCuHourWei === best.tipPerCuHourWei && found.id < best.id))) best = found;
    }
    return best;
  }

  // [id, escrow] of each request of `ids`, which `wallet` added, that is
  // AVAILABLE or whose order is OPEN at `block`, but those in `held`.
  async openRequests(block, ids, held) {
    const found = [];
    for (const id of ids) {
      if (held.has(id)) continue;
      const status = Number((await this.call(block, this.pox, 'getDORequestStamp', id))[9]);
      if (status === REQUEST_BOOKED) {
        const [booked, orderId] = await this.call(block, this.pox, 'orderOfDORequest', id);
        if (!booked || Number(await this.call(block, this.pox, 'getOrderStatus', orderId)) !== ORDER_OPEN) continue;
      } else if (status !== REQUEST_AVAILABLE) {
        continue;
      }
      found.push([id, BigInt(await this.call(block, this.pox, 'escrowOf', id))]);
    }
    return found;
  }
}

// The first block whose time is at or past `timestamp`, by bisection over
// the block times up to `head` (a chainReads block).
export const blockAtTime = async (reads, timestamp, head) => {
  let low = 0;
  let high = head.number;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((await reads.block(middle)).timestamp < timestamp) low = middle + 1;
    else high = middle;
  }
  return low;
};

// The ids of the _addDORequestEV logs of `wallet` from `fromBlock` to
// `toBlock`, in queries of at most `ranges` blocks: what a replica holds,
// which may be less than the chain does.
export const addedBy = async (pox, wallet, fromBlock, toBlock, ranges) => {
  const ids = new Set();
  for (let start = fromBlock; start <= toBlock; start += ranges) {
    const end = Math.min(start + ranges - 1, toBlock);
    for (const log of await pox.queryFilter(pox.filters._addDORequestEV(wallet), start, end)) ids.add(Number(log.args[1]));
  }
  return [...ids].sort((a, b) => a - b);
};
