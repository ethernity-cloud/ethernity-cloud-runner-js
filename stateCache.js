/**
 * Structured result envelopes + the runner-managed ESR state cache.
 *
 * The enclave executor returns results as a structured envelope:
 *   { ecld: 1, type: 'json'|'text'|'base64', data: ..., esr: {...}|null }
 *
 * A text is an envelope by spec handover.json objects.plaintexts.result: one
 * JSON text of RFC 8259 with only space, tab, LF and CR around its one value,
 * no byte order mark, arrays and objects nested at most ENVELOPE_MAX_DEPTH
 * deep (the outermost at 1), of a member written twice the last, its
 * outermost value an object whose ecld is a number of value 1, read by the
 * runner's own reader (jsonText.readJsonText). An envelope of a task's result
 * is bound to its order where its order_id is a number of the order's value
 * and its challenge a string equal to the run's enclave challenge, as both
 * trustedzones read it; nothing else of it is held to anything.
 * parseResultEnvelope decodes it (and passes every other text through
 * untouched), exposing both the typed view and a legacy string view so
 * existing dApp code that treats results as strings keeps working: the
 * string view of a json result is the source text of its member data.
 *
 * StateCache stores the ESR state carried by result envelopes, keyed by
 * (enclave wallet, state key), in memory unless the caller names a storage
 * (runner.enableStateCache(backend)). The runner auto-populates it from every
 * result and gates reads behind a free on-chain check (getState eth_call):
 * while the cached version is current, a read costs zero orders and zero gas.
 */
import { numberIs, readJsonText } from './jsonText.js';

export const ENVELOPE_MAX_DEPTH = 512;

const b64decode = (s) => {
  if (typeof Buffer !== 'undefined') return Buffer.from(s, 'base64');
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
};

// The members of the outermost object of `raw` where it is an envelope (the
// module's comment), a Map of each name to its value's node
// (jsonText.readJsonText); null where it is none.
export const envelopeMembers = (raw) => {
  if (typeof raw !== 'string') return null;
  const root = readJsonText(raw, ENVELOPE_MAX_DEPTH);
  if (root === null || root.kind !== 'object') return null;
  const ecld = root.members.get('ecld');
  return ecld && ecld.kind === 'number' && numberIs(ecld.text, 1n) ? root.members : null;
};

// Whether an envelope's members bind it to order `orderId` and the run's
// enclave challenge `challenge`: order_id a number of that value, challenge
// a string equal to it.
export const envelopeBound = (members, orderId, challenge) => {
  const order = members.get('order_id');
  const claimed = members.get('challenge');
  return Boolean(order && order.kind === 'number' && numberIs(order.text, BigInt(orderId))
    && claimed && claimed.kind === 'string' && claimed.value === challenge);
};

// The view of a text that is no envelope: the text as it stands.
export const textResult = (raw) => ({
  isEnvelope: false,
  type: 'text',
  data: raw,
  esr: null,
  raw,
  legacy: raw,
});

/**
 * Decode a task result; every text that is no envelope passes through.
 * Where `orderId` and `challenge` are given, an envelope is taken only where
 * they bind it (envelopeBound). The view:
 *   isEnvelope  whether the result was a structured envelope
 *   type        'json' | 'text' | 'base64'
 *   data        the typed value (json: its value, each number JavaScript does
 *               not write back as its text standing as that text; base64:
 *               bytes; text: a string)
 *   esr         the envelope's esr attachment or null
 *   raw         the exact result text as received
 *   legacy      the string view: of a json result the source text of its
 *               member data
 */
export function parseResultEnvelope(raw, orderId = null, challenge = null) {
  const out = textResult(raw);
  const members = envelopeMembers(raw);
  if (members === null || (orderId !== null && !envelopeBound(members, orderId, challenge))) return out;
  const valueOf = (name) => (members.has(name) ? members.get(name).value : undefined);
  out.isEnvelope = true;
  out.esr = valueOf('esr') || null;
  const rtype = valueOf('type') || 'text';
  const rdata = valueOf('data');
  if (rtype === 'base64') {
    try {
      out.type = 'base64';
      out.data = b64decode(rdata || '');
      out.legacy = rdata || '';
    } catch (e) {
      out.type = 'text';
      out.data = rdata;
      out.legacy = String(rdata);
    }
  } else if (rtype === 'json') {
    const data = members.get('data');
    out.type = 'json';
    out.data = data ? data.value : null;
    out.legacy = data ? raw.slice(data.start, data.end) : 'null';
  } else {
    out.type = 'text';
    out.data = rdata == null ? '' : String(rdata);
    out.legacy = out.data;
  }
  return out;
}

/** localStorage-backed store (browser), a backend a caller names with runner.enableStateCache(backend). */
export class LocalStorageBackend {
  constructor(prefix = 'ecld-esr-cache:') {
    this.prefix = prefix;
  }

  get(k) {
    const v = window.localStorage.getItem(this.prefix + k);
    return v ? JSON.parse(v) : undefined;
  }

  set(k, v) {
    window.localStorage.setItem(this.prefix + k, JSON.stringify(v));
  }

  delete(k) {
    window.localStorage.removeItem(this.prefix + k);
  }

  keys() {
    const out = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(this.prefix)) out.push(k.slice(this.prefix.length));
    }
    return out;
  }
}

/** In-memory store, the default. */
class MemoryBackend {
  constructor() {
    this.map = new Map();
  }

  get(k) {
    return this.map.get(k);
  }

  set(k, v) {
    this.map.set(k, v);
  }

  delete(k) {
    this.map.delete(k);
  }

  keys() {
    return [...this.map.keys()];
  }
}

export class StateCache {
  /**
   * backend: any { get(k), set(k,v), delete(k), keys() } store, such as
   * LocalStorageBackend in a browser. Defaults to an in-memory Map.
   */
  constructor(backend = null) {
    this.backend = backend || new MemoryBackend();
  }

  static key(wallet, key) {
    return `${(wallet || '').toLowerCase()}|${key}`;
  }

  get(wallet, key) {
    const e = this.backend.get(StateCache.key(wallet, key));
    return e ? { ...e } : null;
  }

  set(wallet, key, state, version, cid) {
    this.backend.set(StateCache.key(wallet, key), {
      state,
      version: Number(version),
      cid,
      wallet,
      savedAt: Math.floor(Date.now() / 1000),
    });
  }

  invalidate(wallet, key) {
    this.backend.delete(StateCache.key(wallet, key));
  }

  clear() {
    for (const k of this.backend.keys()) this.backend.delete(k);
  }
}
