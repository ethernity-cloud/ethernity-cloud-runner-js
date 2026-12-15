// The stored object an output row of a suite-2 session points to: the row's
// pointer kind (byte 14) and digest (bytes 15 to 46) give the object's CID;
// a row whose digest is zero carries none (spec/output-seal.json rows.none).
// The rows are spec/session-rows.json suite2Session's; the chain is a
// stand-in (test/helpers/sessionChain.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOrSkip } from './helpers/litvmSpec.js';
import { sessionChain, sessionOn } from './helpers/sessionChain.js';
import { hexToBytes } from '../suite2Crypto.js';
import { cidPointer, pointerCid } from '../ipfs.js';

test('a delivered output names the CID of its row\'s object, and none for a row without one', async (t) => {
  const sr = specOrSkip(t, 'session-rows.json');
  if (!sr) return;
  const keyPem = specOrSkip(t, 'capability-record.json').trustedzoneKey.publicKeyPem;
  const chain = sessionChain({ orderId: sr.orderId, pox: sr.pox, taskWallet: sr.session.taskWallet, attestation: sr.suite2Session.start.attestation });
  chain.start();
  const { session } = await sessionOn(chain, { orderId: sr.orderId, pox: sr.pox, keyPem, challenge: sr.suite2Session.challenge });
  for (const o of sr.suite2Session.outputs) chain.output(hexToBytes(o.row), o.signature);
  const [withObject, without] = await session.pollOutputs();
  const row = hexToBytes(sr.suite2Session.outputs[0].row);
  assert.equal(withObject.cid, pointerCid(row[14], row.subarray(15, 47)));
  assert.deepEqual(cidPointer(withObject.cid), { kind: 2, digest: row.subarray(15, 47) });
  assert.equal(without.cid, null);
});

test('the CID of a pointer of kind 2 or 3 and its digest, none of another kind', () => {
  const digest = new Uint8Array(32).fill(0xab);
  for (const kind of [2, 3]) assert.deepEqual(cidPointer(pointerCid(kind, digest)), { kind, digest });
  assert.equal(pointerCid(1, digest), null);
  assert.equal(pointerCid(4, digest), null);
});
