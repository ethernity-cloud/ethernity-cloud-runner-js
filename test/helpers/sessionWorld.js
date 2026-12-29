// A suite-2 session on the stand-in chain (runnerWorld.js) at the order, the
// chain and the PoX of spec/session-rows.json's vectors: order `sr.orderId`
// of request 0 of the runner's wallet, PROCESSING, placed and approved now,
// its request a session's of `hours`; the node's start of the session and
// its output rows, and input rows of the order, each landing in the next
// block; and the handle of the session (EthernityCloudSession.create) of a
// request whose keys are the vectors' challenge and the result key's `seed`
// and whose trustedzone's certificate is `keyPem`, on a runner of a Kubo API
// of the caller's own (kubo.js) that serves the rows' objects.
import { ethers } from 'ethers';
import { COMPOSE_CID, IMAGE_CID, NAMED, TRUSTEDZONE, WALLET, ZONE_CID, runnerWorld } from './runnerWorld.js';
import { outputRow, resultOrder, startSession } from './poxModels.js';
import { API, CAT, Kubo } from './kubo.js';
import { EthernityCloudSession } from '../../session.js';
import { cidv1Raw } from '../../ipfs.js';
import { imageString, inputString } from '../../suitePrefix.js';
import { beBytes, concatBytes, utf8Bytes } from '../../suite2Crypto.js';
import { outputRowDigest, outputTagMessage, proofKey, tag } from '../../proofTags.js';
import { OUTPUT_STATUS } from '../../sessionRows.js';

export const NODE = ethers.getAddress(`0x${'22'.repeat(20)}`);
const OTHER = `0x${'44'.repeat(20)}`;
// The ack of an output row that answers no input (spec/output-seal.json
// rows.noInputAck; session-rows.json suite2Outputs.answers.vectors.noInput).
export const NO_INPUT_ACK = 2n ** 64n - 1n;
const STATUS = Object.fromEntries(Object.entries(OUTPUT_STATUS).map(([n, name]) => [name, Number(n)]));

// The CID of the challenge line the session's request names.
export const CHALLENGE_CID = cidv1Raw(utf8Bytes('the challenge line'));

// `keySet`, { publicKey, keyVersion }, the trustedzone's key set its inputs
// are sealed to; `keySets`, key-set.json, the registry's key sets
// (runnerWorld); `matching`, whether the PoX names a PoxMatching; `status`,
// the order's (1 PROCESSING, 0 OPEN). The request's strings are logged in
// its createdBlock (DORequestData), and its add (_addDORequestEV).
export const sessionWorld = async (t, {
  sr, keyPem, seed = new Uint8Array(32), hours = 1, admitted = 16, keySet = null, keySets = null, matching = true, status = 1, create = true
} = {}) => {
  const orderId = sr.orderId;
  const w = runnerWorld({ chainId: sr.chainId, pox: ethers.getAddress(sr.pox), matching, keySets });
  w.kubo = new Kubo().install(t);
  await w.runner.initializeStorage(API);
  const now = w.chain.blocks[w.chain.head].timestamp;
  const { state } = w.pox;
  const strings = [imageString(IMAGE_CID, TRUSTEDZONE, COMPOSE_CID, CHALLENGE_CID), `v4:${CHALLENGE_CID}:${'0'.repeat(64)}`, inputString({ checksum: '1'.repeat(64), session: true }), ''];
  w.chain.actions.push((ctx) => {
    state.requests.push({
      owner: WALLET.toLowerCase(), hours, status: 1, escrow: 10n ** 18n, taken: 0n, createdAt: ctx.timestamp, createdBlock: ctx.block, session: true,
      pinned: null, order: orderId, strings, arguments: []
    });
    ctx.emit(w.pox.address, 'DORequestData', [0, ...strings]);
    ctx.emit(w.pox.address, '_addDORequestEV', [WALLET, 0]);
  });
  for (let id = 0; id < orderId; id += 1) state.orders.push({ owner: OTHER, node: NODE, request: 0, status: 2, placedAt: now, approvedAt: now, startTimeout: 900, outcome: 0 });
  state.orders.push({ owner: WALLET.toLowerCase(), node: NODE, request: 0, status, placedAt: now, approvedAt: status === 1 ? now : 0, startTimeout: 900, outcome: 0 });
  w.chain.mine();
  w.orderId = orderId;
  w.placedAt = now;
  // The node's start with `attestation`, the vectors' by default.
  w.start = (attestation = sr.suite2Session.start.attestation) => w.chain.actions.push((ctx) => startSession(w.pox, orderId, {
    chainId: sr.chainId, taskWallet: sr.session.taskWallet, attestation, admitted
  }, ctx));
  // The node's output row `row` (bytes) with `signature`.
  w.output = (row, signature = '0x') => w.chain.actions.push((ctx) => outputRow(w.pox, orderId, ethers.hexlify(row), signature, ctx));
  // An input row `row` (bytes) of the order's requester, as addInput takes
  // it.
  w.input = (row) => w.chain.actions.push((ctx) => w.pox.sends.addInput(w.pox.state, [BigInt(orderId), ethers.hexlify(row)], {
    from: WALLET.toLowerCase(), block: ctx.block, timestamp: ctx.timestamp, emit: (name, args) => ctx.emit(w.pox.address, name, args)
  }));
  // The order's termination by its requester (terminateOrder), and its
  // node's result `stored` (bytes), which closes its session.
  w.terminate = () => w.chain.actions.push((ctx) => w.pox.sends.terminateOrder(w.pox.state, [BigInt(orderId)], { from: WALLET.toLowerCase(), timestamp: ctx.timestamp }));
  w.result = (stored) => w.chain.actions.push((ctx) => resultOrder(w.pox, orderId, stored, ctx));
  // An output row at `position` with `ack`, `status`, `code` and `sha256`,
  // its object the raw block whose pointer digest is `digest` (none where
  // it is 32 zero bytes), tagged under the proof key of the vectors'
  // challenge.
  const key = await proofKey(sr.suite2Session.challenge);
  const order = { chainId: sr.chainId, pox: sr.pox, orderId, taskWallet: sr.session.taskWallet };
  // The output row's digest of `text` at `position` under that key and the
  // order's head.
  w.digest = (position, text) => outputRowDigest(key, order, position, utf8Bytes(text));
  w.row = async (position, { ack, status = 'ok', code = 0, sha256 = new Uint8Array(32), digest = new Uint8Array(32) }) => {
    const fields = concatBytes(Uint8Array.of(0x02), beBytes(ack, 8), Uint8Array.of(STATUS[status]), beBytes(code, 4), Uint8Array.of(2), digest, sha256, beBytes(1200 + position, 8));
    return concatBytes(fields, await tag(key, outputTagMessage(order, position, fields)));
  };
  w.handle = (position) => ({ orderId, position });
  // The object `bytes` served under `cid` by the caller's API.
  w.serve = (cid, bytes) => w.kubo.serve(CAT, cid, bytes);
  // A block made now, and the chain's time moved on by `seconds` first.
  w.mine = (seconds = 0) => {
    w.clock.at += seconds;
    w.chain.lastAuto = w.clock.at;
    w.chain.mine();
  };
  w.record = {
    ...w.runner.newRecord({ session: true }), chainId: BigInt(sr.chainId), pox: ethers.getAddress(sr.pox), account: WALLET,
    contracts: { ...NAMED, matching: matching ? NAMED.matching : ethers.ZeroAddress },
    orderId, doRequestId: 0, node: NODE, clientChallenge: sr.suite2Session.challenge, seed,
    challenge: { line: null, cid: CHALLENGE_CID, digest: null },
    trustedZone: { name: TRUSTEDZONE, imageHash: ZONE_CID, keySet, certificate: keyPem }
  };
  if (create) w.session = await EthernityCloudSession.create(w.runner, w.record);
  return w;
};

// The texts of the world's events.
export const texts = (w) => w.events.map(([message]) => message).join('\n');
