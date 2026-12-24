// One JSON text (RFC 8259) read into its values, as the runner reads the
// envelope of a task's result (pox-smart-contract-litvm spec/handover.json
// objects.plaintexts.result): the text is one value with white space (space,
// tab, LF, CR) around it and nothing else, a byte order mark none; arrays
// and objects nest at most `depth` deep, the outermost at 1; of a member
// written twice the last stands.
//
// readJsonText gives each value as a node { kind, start, end, value }: its
// kind (object, array, string, number, true, false, null), the source text
// it stands in, text.slice(start, end), and its JavaScript value; an
// object's node also holds `members`, a Map of each member's name to its
// value's node, and a number's node `text`, its source text. A number's value
// is the JavaScript number where that number writes back as its text, else
// its text: a whole number above 2^53, 1.0 and 1e3 stand as their text.
// numberIs reads a number's text by its value.

const OBJECT_OPEN = 0x7b;
const OBJECT_CLOSE = 0x7d;
const ARRAY_OPEN = 0x5b;
const ARRAY_CLOSE = 0x5d;
const QUOTE = 0x22;
const COMMA = 0x2c;
const COLON = 0x3a;
const BACKSLASH = 0x5c;
const PLAIN_RUN = /[^"\\\u0000-\u001f]*/y;
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const NUMBER_PARTS = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;
const ESCAPES = { 0x22: '"', 0x5c: '\\', 0x2f: '/', 0x62: '\b', 0x66: '\f', 0x6e: '\n', 0x72: '\r', 0x74: '\t' };
const WORDS = [['true', true], ['false', false], ['null', null]];

// The end of a JSON text that is no JSON text, or nested deeper than its
// bound.
const REFUSED = Symbol('refused');

// A number's value: the JavaScript number where it writes back as `text`,
// else `text`.
export const numberOf = (text) => {
  const n = Number(text);
  return String(n) === text ? n : text;
};

// Whether the JSON number `text` states the value of the whole number `n` (a
// bigint), read from its digits: 4101, 4101.0 and 4.101e3 state 4101n.
export const numberIs = (text, n) => {
  const parts = NUMBER_PARTS.exec(text);
  if (!parts) return false;
  const [, sign, whole, fraction = '', exponent = '0'] = parts;
  let digits = `${whole}${fraction}`.replace(/^0+/, '');
  if (digits === '') return n === 0n;
  if ((sign === '-') !== (n < 0n)) return false;
  const magnitude = n < 0n ? -n : n;
  const zeros = digits.length - digits.replace(/0+$/, '').length;
  digits = digits.slice(0, digits.length - zeros);
  const power = BigInt(exponent) - BigInt(fraction.length) + BigInt(zeros);
  if (power < 0n || power > BigInt(magnitude.toString().length)) return false;
  return BigInt(digits) * 10n ** power === magnitude;
};

// The node of the one value of the JSON text `text`, its arrays and objects
// nested at most `depth` deep; null where `text` is no JSON text or is
// nested deeper.
export const readJsonText = (text, depth) => {
  let at = 0;
  const refuse = () => {
    throw REFUSED;
  };
  const white = () => {
    for (;;) {
      const c = text.charCodeAt(at);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return;
      at += 1;
    }
  };
  const string = () => {
    at += 1;
    let out = '';
    for (;;) {
      PLAIN_RUN.lastIndex = at;
      PLAIN_RUN.test(text);
      out += text.slice(at, PLAIN_RUN.lastIndex);
      at = PLAIN_RUN.lastIndex;
      const c = text.charCodeAt(at);
      if (c === QUOTE) {
        at += 1;
        return out;
      }
      if (c !== BACKSLASH) refuse();
      const e = text.charCodeAt(at + 1);
      if (e === 0x75) {
        const hex = text.slice(at + 2, at + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) refuse();
        out += String.fromCharCode(parseInt(hex, 16));
        at += 6;
      } else if (ESCAPES[e] !== undefined) {
        out += ESCAPES[e];
        at += 2;
      } else {
        refuse();
      }
    }
  };
  const value = (level) => {
    white();
    const start = at;
    const c = text.charCodeAt(at);
    if (c === OBJECT_OPEN || c === ARRAY_OPEN) {
      if (level + 1 > depth) refuse();
      const object = c === OBJECT_OPEN;
      const close = object ? OBJECT_CLOSE : ARRAY_CLOSE;
      const members = new Map();
      const out = object ? {} : [];
      at += 1;
      white();
      if (text.charCodeAt(at) === close) {
        at += 1;
      } else {
        for (;;) {
          let name = null;
          if (object) {
            white();
            if (text.charCodeAt(at) !== QUOTE) refuse();
            name = string();
            white();
            if (text.charCodeAt(at) !== COLON) refuse();
            at += 1;
          }
          const node = value(level + 1);
          if (object) {
            members.set(name, node);
            Object.defineProperty(out, name, { value: node.value, writable: true, enumerable: true, configurable: true });
          } else {
            out.push(node.value);
          }
          white();
          const next = text.charCodeAt(at);
          at += 1;
          if (next === close) break;
          if (next !== COMMA) refuse();
        }
      }
      return object ? { kind: 'object', start, end: at, value: out, members } : { kind: 'array', start, end: at, value: out };
    }
    if (c === QUOTE) {
      const out = string();
      return { kind: 'string', start, end: at, value: out };
    }
    NUMBER.lastIndex = at;
    if (NUMBER.test(text)) {
      at = NUMBER.lastIndex;
      const source = text.slice(start, at);
      return { kind: 'number', start, end: at, value: numberOf(source), text: source };
    }
    for (const [word, meaning] of WORDS) {
      if (text.startsWith(word, at)) {
        at += word.length;
        return { kind: word, start, end: at, value: meaning };
      }
    }
    return refuse();
  };
  try {
    const root = value(0);
    white();
    return at === text.length ? root : null;
  } catch (error) {
    if (error === REFUSED) return null;
    throw error;
  }
};
