import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Storage, cidv1Raw, unixfsCid, BLOCK_SIZE } from '../ipfs.js';
import { TestClock } from './helpers/chainStandIn.js';

// The storage under test, its endpoint set by each test; the waits between
// the tries of an add are the test's clock.
const storage = new Storage(new TestClock());
const initialize = (...args) => storage.initialize(...args);
const uploadToIPFS = (...args) => storage.uploadToIPFS(...args);

// A loopback HTTP server standing in for a Kubo RPC API: every request it
// receives is recorded, and `answer` decides the reply.
const requests = [];
let answer = () => ({ status: 200, body: '' });
let base = '';
const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  requests.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
  const reply = answer();
  res.writeHead(reply.status, reply.headers || { 'Content-Type': 'text/plain' });
  res.end(reply.body);
});

const addAnswer = (cid) => ({
  status: 200,
  headers: { 'Content-Type': 'application/json' },
  body: `${JSON.stringify({ Name: cid, Hash: cid, Size: '5' })}\n`
});

const cidOf = (text) => cidv1Raw(new TextEncoder().encode(text));

before(async () => {
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => {
    server.close(resolve);
  });
});

beforeEach(() => {
  requests.length = 0;
  answer = () => ({ status: 200, body: '' });
});

test('initialize sends the token as given in the URL form', async () => {
  initialize(base, undefined, undefined, 'Bearer writer-token');
  answer = () => addAnswer(cidOf('hello'));
  assert.equal(await uploadToIPFS('hello'), cidOf('hello'));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.authorization, 'Bearer writer-token');
  assert.match(requests[0].url, /^\/api\/v0\/add\?/);
});

test('initialize sends no Authorization header without a token', async () => {
  initialize(base);
  answer = () => addAnswer(cidOf('hello'));
  await uploadToIPFS('hello');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.authorization, undefined);
});

test('initialize sends the token as given in the host form', async () => {
  initialize('127.0.0.1', 'http', server.address().port, 'raw-token');
  answer = () => addAnswer(cidOf('hello'));
  await uploadToIPFS('hello');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.authorization, 'raw-token');
});

test('a 403 on add is not tried again and names the writer token and the call that passes it', async () => {
  initialize(base);
  answer = () => ({ status: 403, body: 'writer token required' });
  await assert.rejects(uploadToIPFS('hello'), (e) => {
    assert.equal(e.name, 'StorageRefused');
    assert.match(e.message, /refused the add \(403\)/);
    assert.match(e.message, /writer token/);
    assert.match(e.message, /initializeStorage\(url, undefined, undefined, token\)/);
    return true;
  });
  assert.equal(requests.length, 1);
});

test('a 401 on add is not tried again either', async () => {
  initialize(base);
  answer = () => ({ status: 401, body: 'unauthorized' });
  await assert.rejects(uploadToIPFS('hello'), /refused the add \(401\)/);
  assert.equal(requests.length, 1);
});

test('a 5xx on add is tried again 5 s apart until the waits reach ten minutes', async () => {
  initialize(base);
  answer = () => ({ status: 500, body: 'boom' });
  await assert.rejects(uploadToIPFS('hello'), /took no add for 600 s \(the last answer: 500 boom\)/);
  assert.equal(requests.length, 121);
});

// The first n bytes of the byte values 0..250 repeated: the files Kubo 0.36.0
// and 0.42.0 named the CIDs below, through `add --cid-version=1 --raw-leaves`,
// with the default chunker and with the chunker passed.
const pattern = (n) => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) out[i] = i % 251;
  return out;
};

test('content up to one block is named by its raw CID', () => {
  assert.equal(BLOCK_SIZE, 262144);
  const content = pattern(BLOCK_SIZE);
  assert.equal(unixfsCid(content), cidv1Raw(content));
  assert.equal(unixfsCid(content), 'bafkreibruh455iawsviqslif5c7uurdcfdemh22mtnytyzvnzn75kpejxy');
});

test('content above one block is named by its UnixFS root', () => {
  assert.equal(unixfsCid(pattern(BLOCK_SIZE + 1)), 'bafybeiexg2oqkfnj56l7fcmawswqbijt5shq4b5rg6a546uwpkqqzwjioi');
  assert.equal(unixfsCid(pattern(648000)), 'bafybeicnawjqvxvtindqftaj5acjkqb6lh5sove2uqkdrzjkwooypl56zu');
  assert.equal(unixfsCid(pattern(1048576)), 'bafybeiedpcapwld4tkgtzwahfofgn4wex5ryysf4se6hwpmlrsh4ntnrau');
  assert.equal(unixfsCid(pattern(2621440)), 'bafybeichq3thyi62tokqze6l4467yvja3nw7w34y7w52vn6h7lyo7qgxoy');
});

test('more blocks than a node links make a second level', () => {
  // 184330 bytes in 1 KiB blocks are 181 leaves: 174 under one node and 7
  // under another, both under the root (Kubo, chunker=size-1024).
  assert.equal(unixfsCid(pattern(184330), 1024), 'bafybeids2yxkrcqqq6cpa7lgs6hv5xpsfn2bctwvljcrq73hhhzhszxkvy');
});

test("an add to an IPFS API passes Kubo's default chunk size", async () => {
  initialize(`${base}/api/v0`);
  answer = () => addAnswer(cidOf('epsilon'));
  await uploadToIPFS('epsilon');
  assert.match(requests[0].url, /chunker=size-262144/);
});
