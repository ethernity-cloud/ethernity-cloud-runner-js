// A Kubo RPC API of the caller's own behind globalThis.fetch: each add is
// answered with the CID of the bytes it took, or as `answers` say, in turn
// (a number is the HTTP status, a string the CID answered). `added` keeps
// the files it took, in order; `urls` the URL of each add. The body is read
// as fetch hands it over: a stream of chunks. Its cat, POST
// <API>/api/v0/cat?arg=<cid>, and the gateways, GET <gateway>/<cid>, answer
// from `served`: a Map of each base (CAT for the API, a gateway's URL) to a
// Map of each CID to [status, bytes]; a CID a base does not hold is a 404.
// `asked` keeps each URL of a cat or a gateway, in order.
import { unixfsCid } from '../../ipfs.js';

export const API = 'http://kubo.invalid:5001';
export const CAT = `${API}/api/v0/cat`;

// The bytes of a request body: a stream's chunks one after the other.
export const bodyBytes = async (body) => {
  if (body instanceof Uint8Array) return Buffer.from(body);
  const chunks = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};

// The content of the one file part of an add's multipart body.
export const filePart = (body, contentType) => {
  const boundary = /boundary=(\w+)/.exec(contentType)[1];
  const start = body.indexOf('\r\n\r\n', 0, 'latin1') + 4;
  return body.subarray(start, body.lastIndexOf(`\r\n--${boundary}--`, body.length, 'latin1'));
};

export class Kubo {
  constructor() {
    this.added = [];
    this.answers = [];
    this.urls = [];
    this.headers = [];
    this.served = new Map();
    this.asked = [];
  }

  // Installs the stand-in as globalThis.fetch until the test `t` ends.
  install(t) {
    const before = globalThis.fetch;
    globalThis.fetch = (url, init) => this.fetch(url, init);
    t.after(() => { globalThis.fetch = before; });
    return this;
  }

  // Serves `bytes` under `cid` at `base` (CAT, or a gateway's URL) with
  // `status`.
  serve(base, cid, bytes, status = 200) {
    if (!this.served.has(base)) this.served.set(base, new Map());
    this.served.get(base).set(cid, [status, bytes]);
    return this;
  }

  // The answer of `base` for `cid`.
  answer(base, cid) {
    const [status, bytes] = (this.served.get(base) && this.served.get(base).get(cid)) || [404, Buffer.from('not found')];
    return new Response(bytes, { status });
  }

  async fetch(url, init = {}) {
    const target = String(url);
    if (target.startsWith(`${CAT}?arg=`)) {
      this.asked.push(target);
      return this.answer(CAT, target.slice(`${CAT}?arg=`.length));
    }
    const at = target.lastIndexOf('/');
    if (this.served.has(target.slice(0, at)) || target.startsWith('https://')) {
      this.asked.push(target);
      return this.answer(target.slice(0, at), target.slice(at + 1));
    }
    if (!target.startsWith(`${API}/api/v0/add?`)) throw new Error(`the stand-in for fetch answers no request to ${target}`);
    this.urls.push(target);
    this.headers.push(init.headers);
    const content = filePart(await bodyBytes(init.body), init.headers['Content-Type']);
    const answer = this.answers.length ? this.answers.shift() : null;
    if (typeof answer === 'number') return new Response('busy', { status: answer });
    this.added.push(content);
    const cid = answer || unixfsCid(content);
    return new Response(`${JSON.stringify({ Name: 'file', Hash: cid, Size: String(content.length) })}\n`, { status: 200 });
  }

  // The files the API took, by their CID.
  files() {
    return new Map(this.added.map((content) => [unixfsCid(content), content]));
  }
}
