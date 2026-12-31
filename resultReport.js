// What the end of an order means (pox-smart-contract-litvm
// spec/verdict-word.json ends; result-fields.json v6.run and v6.limits): one
// row of data for each task code, each class of the securelock where the
// class decides the end (field 17: 0 a developer's own securelock, 1 a
// listed default one), each reading of field 20, the run's block, and each
// reading of a stored result that fails a test (storedResult.READ_TESTS). A
// row states its sentence, who the end lies with, what is paid, whether the
// runner sends the task again by itself, and the ends of verdict-word.json
// it rests on.
//
// A row gives the end of a program that began and of a result in time. What
// was decided is the validators' verdict, which the chain holds (the PoX's
// verdictOf, the reader's settlementOf): every refund is the escrow less the
// whole hours the order's rows on the chain prove, and a code that pays is
// refunded where its result landed past its limit or the validators could
// not get its file (ends[25], ends[29]). Where the template's mark decides an
// end (47, 59, 62 and 63 are paid whole on a template without it: ends[30]
// to ends[32]), the row names both readings; so does the default class's 20,
// which charges only on a marked template whose parameter set counts it
// among its defaultFaultCodes, and is paid on any other (ends[4],
// tests.matching.reasons 4).
//
// rowOf picks a result's row, in this order: a stored result that fails a
// test of its reading; on a network that is not -unsafe, whose validators
// test field 20 there, a field 20 outside its form and a field 20 of 0 under
// a code other than those of BEFORE_PROGRAM_CODES; a 62 over one of
// RUN_TEXTS; a 39 or a 47 by the text of its limit; then the code's row, by
// the class where it decides (a result with no class,
// storedResult.classFields, takes the custom class's row). A code without a
// row (37 among them: no enclave of the release signs it, ends[9]) is told
// by its number.
import { sha256 } from './crypto.js';

export const REFUNDED = "refunded, less the whole hours the order's rows on the chain prove";
export const PAID = 'paid';
// The codes under which field 20 of 0 stands (result-fields.json v6.run
// members): the ends of the request (6, 7, 32), of its data owner (43) and of
// the validators' key store (47).
export const BEFORE_PROGRAM_CODES = [6, 7, 32, 43, 47];
// The texts of a 62 of a program that did not begin in time
// (result-fields.json v6.run.texts), told by field 2.
export const RUN_TEXTS = [
  'SECURELOCK_SILENT: the securelock wrote no ready object that opens for this order within the wait; nothing was handed over.',
  'SECURELOCK_SILENT: the securelock marked no run start within the wait.',
  'SECURELOCK_SILENT: the run started after the start allowance.'
];
// The texts of the limits (result-fields.json v6.limits.texts): <p> the
// position of a session's input, a plain decimal below field 8 and below
// INPUT_ROW_BOUND.
export const ANSWER_LATE = 'SESSION_RELAY_FAULT: a finished answer was not on the chain within the limit.';
export const INPUT_LATE = 'SESSION_RELAY_FAULT: session input <p> was not delivered within the limit.';
export const ANSWER_UNREAD = 'CHAIN_UNAVAILABLE: the limit of a finished answer passed while the chain was not read.';
export const INPUT_UNREAD = 'CHAIN_UNAVAILABLE: the limit of session input <p> passed while the chain was not read.';
// The text of a 47 of a read of the chain that no attempt answered, and of a
// 32 of a challenge that holds no result key (result-fields.json
// v6t.field2.fixedTexts).
export const READ_UNANSWERED = 'CHAIN_UNAVAILABLE: a read of the chain was not answered by the leave point; the task is not run.';
export const NO_RESULT_KEY_TEXT = 'CONFIG_ERROR: the challenge of a suite-2 order holds no result key of the form; the task is not run.';
// The input rows of a session a field 2 is held to by position: the first
// 1,024, the rows the validators' members read and no more
// (result-fields.json v6.membersChecks.rowBound, v6.limits.textsRule).
export const INPUT_ROW_BOUND = 1024;
// The fixed texts of the trustedzone's own ends (result-fields.json
// v6t.field2.fixedTexts), in the file's order: { code, text }, or
// { code, form } of a text that names an input row's position <p>. Field 2
// of a result over one of them, where the trustedzone itself ended the order
// under its code, is the SHA-256 of the text; of every other result the
// result's digest under the result digest key (taskDigest.resultDigest).
export const FIXED_TEXTS = Object.freeze([
  ...RUN_TEXTS.map((text) => ({ code: 62, text })),
  { code: 39, text: ANSWER_LATE },
  { code: 39, form: INPUT_LATE },
  { code: 47, text: ANSWER_UNREAD },
  { code: 47, form: INPUT_UNREAD },
  { code: 47, text: READ_UNANSWERED },
  { code: 32, text: NO_RESULT_KEY_TEXT }
].map((entry) => Object.freeze(entry)));

// Whether `text` is the text of an entry of FIXED_TEXTS under the task code
// `code`, or an entry's form under `code` with <p> a plain decimal ("0", or
// a digit 1 to 9 followed by digits) below INPUT_ROW_BOUND.
export const fixedTextOf = (code, text) => FIXED_TEXTS.some((entry) => {
  if (entry.code !== code) return false;
  if (entry.text !== undefined) return text === entry.text;
  const [before, after] = entry.form.split('<p>');
  if (text.length < before.length + after.length || !text.startsWith(before) || !text.endsWith(after)) return false;
  const position = text.slice(before.length, text.length - after.length);
  return /^(0|[1-9][0-9]*)$/.test(position) && BigInt(position) < BigInt(INPUT_ROW_BOUND);
});
// The codes of a failure of the program or of its request that is paid.
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
export const PROGRAM_CODES = [...range(1, 8), ...range(21, 32), 35, 36, 38, 60];
// The readings of a stored result whose test the validators waive on an
// -unsafe network (session-rows.json suite2Starts; result-fields.json
// v6t.readers, v6.run.members waived).
export const WAIVED_TESTS = ['signer', 'form', 'tag', 'fields'];

// An end: its name; the task codes it holds (none for a reading of the
// stored result or of field 20); the class it holds (null: every class); who
// it lies with; what is paid; whether the order's work is paid whole on
// every reading; whether the runner sends the task again by itself; the
// indexes of verdict-word.json ends it rests on; its sentence.
const row = (name, codes, slClass, liesWith, pays, paid, sentAgain, ends, sentence) =>
  Object.freeze({ name, codes, slClass, liesWith, pays, paid, sentAgain, ends, sentence });

export const ROWS = Object.freeze([
  row('success', [0], null, 'nobody', PAID, true, false, [0], 'The program ran and the result is its own.'),
  row('program', PROGRAM_CODES, null, 'the program or its request', PAID, true, false, [0],
    'The program or its request failed: the result holds its error report.'),
  row('declared', [34], null, 'the request', PAID, true, false, [0],
    'The program made more saves than its request declared: its text counts them; a request declares them as commits and newKeys.'),
  row('tooLarge', [61], null, 'the program', PAID, true, false, [0],
    "The program's answer is longer than the enclave hands on (8,388,608 bytes)."),
  row('timeout', [33], 0, 'the program', PAID, true, false, [0, 5], "The program ran to the order's end without a result."),
  row('timeoutDefault', [33], 1, 'the program, or the node where it ended before its time',
    `paid; ${REFUNDED} where it ended before its time (early33 of the network's PoxMatching)`, false, false, [0, 4],
    "The program ran to the order's end without a result."),
  row('signatureCustom', [20], 0, "the developer's securelock", PAID, true, false, [5], 'An object between the two enclaves did not open.'),
  row('signatureDefault', [20], 1, 'the node where it is refunded',
    `${REFUNDED} on a template with the mark whose parameter set counts 20 among its default fault codes; ${PAID} on any other`, false, false, [4],
    'An object between the two enclaves did not open.'),
  row('silentCustom', [62], 0, "the developer's securelock", `${PAID}, on a template without the mark too`, true, false, [5, 32],
    'The securelock fell silent.'),
  row('silentDefault', [62], 1, "the node or the network's RPC", `${REFUNDED}, or billed to field 15; paid whole on a template without the mark`,
    false, false, [4, 7, 32], 'The securelock fell silent.'),
  row('lateStart', [62], null, 'the node', REFUNDED, false, false, [21, 22], 'The program did not begin in time: refunded.'),
  row('answerLate', [39], null, 'the node', REFUNDED, false, true, [23], 'The node missed a time limit (a message or an answer): refunded.'),
  row('inputLate', [39], null, "the node, or the requester where nobody could get the input's file",
    `${REFUNDED}; paid to field 16 where the validators could not get the input's file`, false, true, [23, 26],
    'The node missed a time limit (a message or an answer): refunded.'),
  row('relay', [39], null, 'the node', REFUNDED, false, true, [3, 28], 'The node missed a time limit (a message or an answer): refunded.'),
  row('cas', [40], null, 'the node', REFUNDED, false, true, [3], "The node's enclave was provisioned by a CAS that failed its attestation."),
  row('handedOver', [41, 42], null, 'a reserved order handed over', PAID, true, false, [0], "The reservation's session was handed over to its next order."),
  row('terminated', [43], null, 'you: the order was terminated', 'paid for the hours served', true, false, [1], 'The order was terminated by its data owner.'),
  row('trustedzone', [44], null, 'the node', REFUNDED, false, true, [36], "The node's trustedzone failed."),
  row('delivery', [45, 46], null, 'the node', REFUNDED, false, true, [3, 36], "The node did not deliver the order's payload or input."),
  row('limitUnread', [47], null, "the network's RPC or the node", `${REFUNDED}, or paid in part`, false, false, [24, 27],
    'A limit passed while the trustedzone did not read the chain.'),
  row('chain', [47], null, "the network's RPC or the node", `${REFUNDED}, or billed to field 15; paid whole on a template without the mark`,
    false, false, [3, 6, 30], 'The trustedzone did not read the chain.'),
  row('outside', [59, 63], null, 'a service outside the enclave', 'billed to field 16, the end of the run; paid whole on a template without the mark',
    false, false, [8, 31], 'A service outside the enclave failed the program.'),
  row('noRun', [], null, 'the node', REFUNDED, false, true, [0], 'No program was started: refunded.'),
  row('runForm', [], null, 'the node', REFUNDED, false, true, [0, 25], 'The result states its run\'s block in no form the validators read: refunded.'),
  row('noTransaction', [], null, 'the node', REFUNDED, false, true, [11, 33, 38], "The node's result carries no transaction of the enclave: refunded."),
  row('invalid', [], null, 'the node', `${REFUNDED}; the node is banned where the validators' verdict lays the result on it`, false, true, [10, 35],
    "The stored result is not the enclave's result of this order."),
  row('waived', [], null, 'the node', 'paid where the validators find nothing else', false, false, [10],
    "On this -unsafe network the validators test neither the result's signer nor its tag: the order can be paid, the runner reads no text of a result whose signer, form or tag fails, and the task is not sent again."),
  row('noCode', [], null, 'the node', REFUNDED, false, true, [34], "The enclave's transaction states no task code: refunded."),
  row('ended', [], null, 'the node', REFUNDED, false, true, [14, 16, 17], 'The order ended without a result.')
]);
export const ROWS_BY_NAME = Object.freeze(Object.fromEntries(ROWS.map((r) => [r.name, r])));
// The rows a code takes by the text field 2 names (rowOf).
const TEXT_ROWS = ['lateStart', 'answerLate', 'inputLate', 'relay', 'limitUnread'];
// The readings of a stored result (storedResult.READ_TESTS) by their row.
export const READING_ROWS = Object.freeze({
  notV3: 'noTransaction',
  noTransaction: 'noTransaction',
  otherOrder: 'invalid',
  pox: 'invalid',
  chain: 'invalid',
  signer: 'invalid',
  form: 'invalid',
  tag: 'invalid',
  fields: 'runForm',
  noCode: 'noCode'
});
const RUN_TEXT_DIGESTS = RUN_TEXTS.map((text) => sha256(text));

// Which of `texts` (an answer's fixed text, an input's form) field 2 is the
// SHA-256 of: 'answer', 'input' for the form at a position below the smaller
// of `inputs` (field 8) and INPUT_ROW_BOUND, else null.
export const limitText = (field2, [answer, form], inputs) => {
  if (field2 === sha256(answer)) return 'answer';
  for (let position = 0; position < Math.min(inputs || 0, INPUT_ROW_BOUND); position += 1) {
    if (field2 === sha256(form.replace('<p>', String(position)))) return 'input';
  }
  return null;
};

// The row of a result (the module's comment): `reading` the first test of
// its stored result that fails (null: none); `code` its task code; `slClass`
// field 17 (null where it states none, read as a developer's securelock);
// `run` field 20 (a bigint, or storedResult.runBlock's { invalid }); `field2`
// field 2 of its result string; `inputs` field 8; `unsafe` whether the
// network is an -unsafe one. Null for a code without a row.
export const rowOf = (reading, code, slClass, run, field2, inputs, unsafe) => {
  if (reading !== null) {
    if (unsafe && WAIVED_TESTS.includes(reading)) return ROWS_BY_NAME.waived;
    return ROWS_BY_NAME[READING_ROWS[reading]];
  }
  if (!unsafe) {
    if (typeof run !== 'bigint') return ROWS_BY_NAME.runForm;
    if (run === 0n && !BEFORE_PROGRAM_CODES.includes(code)) return ROWS_BY_NAME.noRun;
  }
  if (code === 62 && RUN_TEXT_DIGESTS.includes(field2)) return ROWS_BY_NAME.lateStart;
  if (code === 39) {
    const kind = limitText(field2, [ANSWER_LATE, INPUT_LATE], inputs);
    return ROWS_BY_NAME[{ answer: 'answerLate', input: 'inputLate' }[kind] || 'relay'];
  }
  if (code === 47 && limitText(field2, [ANSWER_UNREAD, INPUT_UNREAD], inputs) !== null) return ROWS_BY_NAME.limitUnread;
  const held = slClass === 1 ? 1 : 0;
  return ROWS.find((r) => r.codes.includes(code) && !TEXT_ROWS.includes(r.name) && (r.slClass === null || r.slClass === held)) || null;
};

// What the runner tells of an order's end by its row, `again` whether the
// call that read it sends the task again.
export const told = (endRow, orderId, code, name, again = false) => {
  const head = `Order ${orderId}${code === null || code === undefined ? '' : `, task code ${code} (${name})`}`;
  const decided = `The validators' verdict decides what is paid: settlement(${orderId}) reads it (the PoX's verdictOf and the reader's settlementOf).`;
  if (endRow === null) return `${head}: this release holds no row of the code. ${decided}`;
  const sent = again ? 'The task is sent again as a new request.' : 'The task is not sent again.';
  return `${head}: ${endRow.sentence} It lies with ${endRow.liesWith}; the order is ${endRow.pays}. ${sent} ${decided}`;
};
