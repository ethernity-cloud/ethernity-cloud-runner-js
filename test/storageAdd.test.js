// The add of a file to an IPFS API of the caller's own (ipfs.js
// Storage.add): the body goes out in chunks of 262,144 bytes, and a try ends
// only once ten minutes pass in which the storage takes no chunk and gives
// no byte of its answer. Time is the test's: the timers are node:test's mock
// timers, and fetch, or in a browser XMLHttpRequest, is a stand-in that takes
// the body as the test says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_SIZE, NO_PROGRESS_SECONDS, Storage, unixfsCid } from '../ipfs.js';
import { TestClock } from './helpers/chainStandIn.js';
import { API, filePart } from './helpers/kubo.js';

const MINUTE = 60 * 1000;

// A storage of the API at API whose waits are the test's clock.
const storageOf = () => {
  const storage = new Storage(new TestClock());
  storage.initialize(API, undefined, undefined, 'writer-token');
  return storage;
};

// globalThis.fetch as `fetch` until the test ends.
const installFetch = (t, fetch) => {
  const before = globalThis.fetch;
  globalThis.fetch = fetch;
  t.after(() => { globalThis.fetch = before; });
};

// The microtasks that run while a stand-in waits on the request's stream.
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

const aborted = () => Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });

test('the API of a URL with no path is its /api/v0, and of host, protocol and port too', () => {
  const at = (...args) => {
    const storage = new Storage();
    storage.initialize(...args);
    return storage.api.url;
  };
  assert.equal(at('http://127.0.0.1:5001'), 'http://127.0.0.1:5001/api/v0');
  assert.equal(at('https://ipfs.invalid/api/v0/'), 'https://ipfs.invalid/api/v0');
  assert.equal(at('127.0.0.1', 'http', 5001), 'http://127.0.0.1:5001/api/v0');
});

test('an add whose bytes run past ten minutes is not ended', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const content = new Uint8Array(4 * BLOCK_SIZE).fill(7);
  let chunks = 0;
  installFetch(t, async (url, init) => {
    const taken = [];
    for await (const chunk of init.body) {
      taken.push(Buffer.from(chunk));
      chunks += 1;
      // Each chunk is taken four minutes after the one before.
      t.mock.timers.tick(4 * MINUTE);
      await settle();
      if (init.signal.aborted) throw aborted();
    }
    const part = filePart(Buffer.concat(taken), init.headers['Content-Type']);
    return new Response(JSON.stringify({ Hash: unixfsCid(part) }), { status: 200 });
  });
  assert.equal(await storageOf().add(content), unixfsCid(content));
  assert.ok(chunks * 4 > NO_PROGRESS_SECONDS / 60, `${chunks} chunks, four minutes apart`);
});

test('an add in which the storage takes no byte for ten minutes is ended', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  installFetch(t, async (url, init) => {
    const reader = init.body.getReader();
    await reader.read();
    await settle();
    // The storage takes nothing more: 599 s pass, then the 600th.
    t.mock.timers.tick(599 * 1000);
    await settle();
    assert.equal(init.signal.aborted, false);
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(init.signal.aborted, true);
    throw aborted();
  });
  await assert.rejects(storageOf().add(new Uint8Array(3 * BLOCK_SIZE)), {
    name: 'StorageRefused',
    message: /^The storage did not take a file: http:\/\/kubo\.invalid:5001\/api\/v0\/add took no byte of the add for 600 s \(/
  });
});

test('an answer of 200 that names no CID is refused', async (t) => {
  installFetch(t, async (url, init) => {
    for await (const chunk of init.body) Buffer.from(chunk);
    return new Response('not json', { status: 200 });
  });
  await assert.rejects(storageOf().add(new Uint8Array(1)), { name: 'StorageRefused', message: /answered the add with no CID \(not json\)/ });
});

// A stand-in for XMLHttpRequest: `answer(xhr)` runs on send.
const installXhr = (t, answer) => {
  const sent = [];
  class StandInXhr {
    constructor() {
      this.headers = {};
      this.upload = {};
      this.aborted = false;
    }

    open(method, url) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader(name, value) {
      this.headers[name] = value;
    }

    abort() {
      this.aborted = true;
    }

    send(body) {
      sent.push(this);
      this.body = body;
      answer(this);
    }
  }
  globalThis.XMLHttpRequest = StandInXhr;
  t.after(() => { delete globalThis.XMLHttpRequest; });
  return sent;
};

test('in a browser the add goes through XMLHttpRequest, and its progress events keep it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const content = new Uint8Array(2 * BLOCK_SIZE + 5).fill(3);
  const sent = installXhr(t, (xhr) => {
    (async () => {
      const part = filePart(Buffer.from(await xhr.body.arrayBuffer()), xhr.headers['Content-Type']);
      for (let i = 0; i < 3; i += 1) {
        t.mock.timers.tick(9 * MINUTE);
        xhr.upload.onprogress();
      }
      xhr.status = 200;
      xhr.responseText = JSON.stringify({ Hash: unixfsCid(part) });
      xhr.onload();
    })();
  });
  assert.equal(await storageOf().add(content), unixfsCid(content));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'POST');
  assert.equal(sent[0].url, `${API}/api/v0/add?cid-version=1&raw-leaves=true&chunker=size-262144`);
  assert.equal(sent[0].headers.authorization, 'writer-token');
  assert.equal(sent[0].aborted, false);
});

test('in a browser an add with no progress event for ten minutes is ended', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = installXhr(t, () => {});
  const added = storageOf().add(new Uint8Array(1));
  await settle();
  t.mock.timers.tick(NO_PROGRESS_SECONDS * 1000);
  await assert.rejects(added, { name: 'StorageRefused', message: /took no byte of the add for 600 s/ });
  assert.equal(sent[0].aborted, true);
});
