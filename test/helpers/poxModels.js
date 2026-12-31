// Models of the PoX 2.0 contracts for the stand-in chain (chainStandIn.js),
// in the release's fragments (contract/abi/poxAbi.js, tokenAbi.js): the
// token, the PoX's requests, escrows, ledger and orders as the
// specification's rules have them (Ethernity20.sol addDORequestV2,
// _approveOrder; Ethernity20Extension.sol rejectOrder, _cancelDORequest;
// ledger.json rules.charge and payments), and the state registry
// (EnclaveStateRegistry.sol getState, commitFor).
import { ethers } from 'ethers';
import { POX_ABI, STATE_REGISTRY_ABI } from '../../contract/abi/poxAbi.js';
import { TOKEN_ABI } from '../../contract/abi/tokenAbi.js';
import { statePointer } from '../../ipfs.js';
import { keyHash } from '../../stateRegistry.js';
import { Revert } from './chainStandIn.js';

const ZERO = ethers.ZeroAddress;
const low = (a) => String(a).toLowerCase();

// The token: balances and allowances by lower-case address; faucet() gives
// `faucetAmount` to the caller.
export const tokenModel = ({ faucetAmount = 10n ** 21n } = {}) => ({
  iface: new ethers.Interface(TOKEN_ABI),
  state: { balances: {}, allowances: {} },
  views: {
    balanceOf: (s, [account]) => s.balances[low(account)] || 0n,
    allowance: (s, [owner, spender]) => s.allowances[`${low(owner)}|${low(spender)}`] || 0n
  },
  sends: {
    approve: (s, [spender, amount], ctx) => {
      s.allowances[`${ctx.from}|${low(spender)}`] = amount;
      return true;
    },
    faucet: (s, args, ctx) => {
      s.balances[ctx.from] = (s.balances[ctx.from] || 0n) + faucetAmount;
      return true;
    }
  }
});

// Moves `amount` of `token`'s from `owner` to `to` under the allowance of
// `spender`; false where the balance or the allowance is short.
export const transferFrom = (token, owner, spender, to, amount) => {
  const s = token.state;
  const key = `${low(owner)}|${low(spender)}`;
  if ((s.allowances[key] || 0n) < amount || (s.balances[low(owner)] || 0n) < amount) return false;
  s.allowances[key] -= amount;
  s.balances[low(owner)] -= amount;
  s.balances[low(to)] = (s.balances[low(to)] || 0n) + amount;
  return true;
};

// An order's deadline as the PoX's _due and _resultDue count it: with no
// start, the second after its approval plus its start time-out; with one,
// its placement plus its request's hours plus the pricing's epochSeconds, or
// its termination plus epochSeconds where that is earlier.
const dueOf = (s, o, ctx) => {
  const epoch = Number(ctx.model(s.named.pricing).state.params[10]);
  if (o.status === 1 && !o.startedAt) return o.approvedAt + o.startTimeout + 1;
  const ends = o.placedAt + s.requests[o.request].hours * 3600 + epoch;
  return o.terminatedAt && o.terminatedAt + epoch < ends ? o.terminatedAt + epoch : ends;
};

// Whether the approvals contract the PoX names holds a sealed verdict of
// order `id`.
const heldOf = (s, id, ctx) => {
  const approvals = s.named.approvals && ctx.model(s.named.approvals);
  return Boolean(approvals && approvals.state.held && approvals.state.held[Number(id)]);
};

// The tests of a notice and an expiry of order `id` (the PoX's
// _requireOverdue, _requireNotHeld, _lateEnd): { due, late }, or a Revert.
const overdueOf = (s, id, ctx) => {
  const o = s.orders[Number(id)];
  if (!o || (o.status !== 0 && o.status !== 1)) throw new Revert('order not live');
  const due = dueOf(s, o, ctx);
  if (ctx.timestamp < due) throw new Revert('order not yet expired');
  const judging = s.endTerms[2];
  if (o.status === 1 && o.lastOutputAt && ctx.timestamp < due + judging) throw new Revert('order to be judged');
  if (heldOf(s, id, ctx)) throw new Revert('verdict held');
  return { o, due, late: judging !== 0 && ctx.timestamp >= due + judging };
};

// An end of order `o` closes its session as the PoX's _closeSession does: to
// status 3 where it stands at 1 or 2; a session that never started stays at
// 0.
const closeSession = (o) => {
  if (o.sessionStatus === 1 || o.sessionStatus === 2) o.sessionStatus = 3;
};

// The gas test of a send of order `o` (the PoX's _requireSendable): a gas
// price above the order's gasPriceCapWei, a cap of 0 bounding nothing.
const requireSendable = (s, o, ctx) => {
  const cap = BigInt(o.gasCap ?? s.gasCap ?? 0);
  if (cap !== 0n && ctx.gasPrice !== null && BigInt(ctx.gasPrice) > cap) throw new Revert("gas above the order's factor");
};

// The PoX at `address` paid in `token`: the escrow of an add is `escrow`
// (a function of the add's arguments, the state and the context), taken from
// the owner's ledger balance first and the rest pulled from the token. Its
// end terms are [bondPerOffer, noticeSeconds, judgingSeconds, unbondSeconds,
// graceSeconds]; its pricing (`named.pricing`) holds params and baseFee. Its
// DP requests, `offers`, each { resources, tip, available }: the offer's
// seven resources in the order of the struct Resources, its tip per CU-hour
// and whether it is AVAILABLE. `nodeCredit`: what a node's rejection of its
// order credits it, before the bound of the request's escrow (gPlaceSpot and
// gReject of the order's gas table, gas-table.json rules.rejection); 0 is
// the credit of a table that holds 0 for both. Its interface holds
// OrderRejected beside the runner's fragments.
export const poxModel = ({ address, token, escrow = () => 10n ** 18n, version = '2.0', suites = 2, named = {} }) => ({
  iface: new ethers.Interface([...POX_ABI, 'event OrderRejected(uint256 indexed orderId, uint256 indexed doRequestId)']),
  address,
  state: {
    requests: [], orders: [], ledger: {}, version, suites, token: low(token), named, endTerms: [0n, 600, 0, 0, 0], gasCap: 0n, verdicts: {}, offers: [],
    nodeCredit: 0n
  },
  views: {
    VERSION: (s) => s.version,
    _getDPRequestsCount: (s) => s.offers.length,
    erc20Address: (s) => s.token,
    suitesAdmitted: (s) => s.suites,
    imageRegistryAddress: (s) => s.named.imageRegistry || ZERO,
    stateRegistryAddress: (s) => s.named.stateRegistry || ZERO,
    approvalsAddress: (s) => s.named.approvals || ZERO,
    matchingAddress: (s) => s.named.matching || ZERO,
    pricingAddress: (s) => s.named.pricing || ZERO,
    readerAddress: (s) => s.named.reader || ZERO,
    reservationBrokerAddress: (s) => s.named.reservationBroker || ZERO,
    balanceOfLedger: (s, [account]) => s.ledger[low(account)] || 0n,
    _getDORequestsCount: (s) => s.requests.length,
    _getDORequest: (s, [id]) => {
      const r = s.requests[Number(id)];
      if (!r) throw new Revert('The request id does not exist');
      return [r.owner, 1, 1, 1, 1, r.hours, 0, r.status];
    },
    getDORequestStamp: (s, [id]) => {
      const r = s.requests[Number(id)];
      if (!r) throw new Revert('The request id does not exist');
      return [1, 1, 1, 1, r.hours * 3600, 1, r.createdAt, r.createdBlock, `0x${'00'.repeat(22)}`, r.status];
    },
    getDORequestImages: (s, [id]) => {
      const r = s.requests[Number(id)];
      if (!r) throw new Revert('The request id does not exist');
      return [0, 0, ethers.ZeroHash, r.session, r.pinned || ZERO];
    },
    escrowOf: (s, [id]) => (s.requests[Number(id)] ? s.requests[Number(id)].escrow : 0n),
    orderOfDORequest: (s, [id]) => {
      const r = s.requests[Number(id)];
      return r ? [r.status === 1, r.order ?? 0] : [false, 0];
    },
    _getOrder: (s, [id]) => {
      const o = s.orders[Number(id)];
      if (!o) throw new Revert('The order id does not exist');
      return [o.owner, o.node, o.request, 0, o.status];
    },
    getOrderStatus: (s, [id]) => {
      const o = s.orders[Number(id)];
      if (!o) throw new Revert('The order id does not exist');
      return o.status;
    },
    orderPlacedAt: (s, [id]) => (s.orders[Number(id)] ? s.orders[Number(id)].placedAt : 0),
    orderApprovedAt: (s, [id]) => (s.orders[Number(id)] ? s.orders[Number(id)].approvedAt : 0),
    orderDeclared: (s, [id]) => [0, 0, s.orders[Number(id)] ? s.orders[Number(id)].startTimeout : 0],
    settlementOutcome: (s, [id]) => (s.orders[Number(id)] ? s.orders[Number(id)].outcome : 0),
    orderStartedAt: (s, [id]) => (s.orders[Number(id)] && s.orders[Number(id)].startedAt) || 0,
    orderResultAt: (s, [id]) => {
      const o = s.orders[Number(id)];
      return o ? [o.resultAt || 0, o.resultBlock || 0] : [0, 0];
    },
    orderResultDigest: (s, [id]) => (s.orders[Number(id)] && s.orders[Number(id)].resultDigest) || ethers.ZeroHash,
    orderTerminatedAt: (s, [id]) => (s.orders[Number(id)] && s.orders[Number(id)].terminatedAt) || 0,
    orderCloseRowAt: (s, [id]) => (s.orders[Number(id)] && s.orders[Number(id)].closeRowAt) || 0,
    sessionOf: (s, [id]) => {
      const o = s.orders[Number(id)] || {};
      const rows = o.session || {};
      return [o.taskWallet || ZERO, o.startedAt || 0, o.startBlock || 0, o.sessionStatus || 0, rows.outputs || 0, rows.inputs || 0,
        rows.lastOutputBlock || 0, rows.lastInputBlock || 0, o.lastOutputAt || 0, rows.admitted || 0,
        rows.outputHead || ethers.ZeroHash, rows.inputHead || ethers.ZeroHash, o.node || ZERO, o.owner || ZERO];
    },
    endTerms: (s) => s.endTerms,
    orderTerms: (s, [id]) => {
      const o = s.orders[Number(id)] || {};
      return [0n, 0, 0n, BigInt(o.gasCap ?? s.gasCap ?? 0), 0n, 0n];
    },
    verdictOf: (s, [id]) => s.verdicts[Number(id)] || [0, 0]
  },
  sends: {
    addDORequestV2: (s, args, ctx) => {
      const [, , duration, , , , , , , metadata1, metadata2, metadata3, metadata4] = args;
      const amount = escrow(args, s, ctx);
      const owner = ctx.from;
      const ledger = s.ledger[owner] || 0n;
      const taken = ledger < amount ? ledger : amount;
      const pulled = amount - taken;
      if (pulled > 0n && !transferFrom(ctx.model(s.token), owner, address, address, pulled)) throw new Revert('token transfer failed');
      s.ledger[owner] = ledger - taken;
      const id = s.requests.length;
      s.requests.push({
        owner, hours: Number(duration), status: 0, escrow: amount, taken, createdAt: ctx.timestamp, createdBlock: ctx.block,
        session: String(metadata3).startsWith('v4s:'), pinned: metadata4 ? ethers.getAddress(metadata4) : null, order: null,
        strings: [metadata1, metadata2, metadata3, metadata4], arguments: [[...args[0]], ...args.slice(1, 9)]
      });
      ctx.emit('DORequestData', [id, metadata1, metadata2, metadata3, metadata4]);
      ctx.emit('_addDORequestEV', [ethers.getAddress(owner), id]);
      return id;
    },
    _approveOrder: (s, [id], ctx) => {
      const o = s.orders[Number(id)];
      if (!o) throw new Revert('The order id does not exist');
      if (low(o.owner) !== ctx.from && low(o.node) !== ctx.from) throw new Revert('downer or dproc invalid');
      if (o.status !== 0) throw new Revert('order must be open');
      if (ctx.timestamp >= o.placedAt + s.requests[o.request].hours * 3600) throw new Revert('order ended');
      o.status = 1;
      o.approvedAt = ctx.timestamp;
      return true;
    },
    // The PoX's rejectOrder: its data owner's at any time credits nobody and
    // leaves the request AVAILABLE with its whole escrow; its node's from the
    // order's placement plus its start time-out on credits the node (which
    // is its own payout address here) nodeCredit, at most the escrow, and a
    // credit above 0 leaves the request CANCELED, the rest of the escrow in
    // the data owner's ledger balance, LedgerCredited of kind 12 and
    // DORequestCancelled before OrderRejected.
    rejectOrder: (s, [id], ctx) => {
      const o = s.orders[Number(id)];
      if (!o) throw new Revert('The order id does not exist');
      const r = s.requests[o.request];
      let credit = 0n;
      if (low(o.owner) !== ctx.from) {
        if (low(o.node) !== ctx.from) throw new Revert('allowed only for downer');
        if (ctx.timestamp < o.placedAt + o.startTimeout) throw new Revert('order not yet rejectable');
        credit = s.nodeCredit < r.escrow ? s.nodeCredit : r.escrow;
      }
      if (o.status !== 0) throw new Revert('order must be open');
      o.status = 3;
      o.outcome = 4;
      closeSession(o);
      r.status = 0;
      if (credit !== 0n) {
        const refund = r.escrow - credit;
        r.status = 2;
        r.escrow = 0n;
        s.ledger[low(o.node)] = (s.ledger[low(o.node)] || 0n) + credit;
        s.ledger[low(o.owner)] = (s.ledger[low(o.owner)] || 0n) + refund;
        ctx.emit('LedgerCredited', [o.node, id, 12, credit]);
        ctx.emit('DORequestCancelled', [o.request, ethers.getAddress(o.owner), refund, true]);
      }
      ctx.emit('OrderRejected', [id, o.request]);
    },
    _cancelDORequest: (s, [id], ctx) => {
      const r = s.requests[Number(id)];
      if (!r || r.status !== 0) throw new Revert('status must be available');
      if (r.owner !== ctx.from) throw new Revert('Allowed only for delegated owner');
      const refund = r.escrow;
      r.status = 2;
      s.ledger[r.owner] = (s.ledger[r.owner] || 0n) + refund;
      r.escrow = 0n;
      ctx.emit('DORequestCancelled', [id, ethers.getAddress(r.owner), refund, true]);
    },
    terminateOrder: (s, [id], ctx) => {
      const o = s.orders[Number(id)];
      if (!o) throw new Revert('The order id does not exist');
      if (low(o.owner) !== ctx.from) throw new Revert('allowed only for downer');
      if (o.status !== 1) throw new Revert('order must be processing');
      if (o.terminatedAt) throw new Revert('already terminated');
      o.terminatedAt = ctx.timestamp;
      closeSession(o);
    },
    notice: (s, [id], ctx) => {
      const { o, late } = overdueOf(s, id, ctx);
      if (!ctx.model(s.named.pricing).state.baseFee) throw new Revert('no notice on this chain');
      if (late) throw new Revert('late end');
      if (o.noticedAt) throw new Revert('order noticed');
      requireSendable(s, o, ctx);
      o.noticedAt = ctx.timestamp;
      ctx.emit('OrderNoticed', [id, ethers.getAddress(ctx.from)]);
    },
    expire: (s, [id], ctx) => {
      const { o, due, late } = overdueOf(s, id, ctx);
      if (ctx.model(s.named.pricing).state.baseFee && !late) {
        requireSendable(s, o, ctx);
        if (!o.noticedAt || o.noticedAt < due || ctx.timestamp < o.noticedAt + s.endTerms[1]) throw new Revert('notice required');
      }
      const r = s.requests[o.request];
      Object.assign(o, { status: 3, outcome: 3 });
      closeSession(o);
      const refund = r.escrow;
      s.ledger[low(o.owner)] = (s.ledger[low(o.owner)] || 0n) + refund;
      r.escrow = 0n;
      ctx.emit('OrderExpired', [id, refund]);
    },
    reclaim: (s, [id], ctx) => {
      const o = s.orders[Number(id)];
      if (!o || o.status !== 2 || o.outcome !== 0) throw new Revert('order not closed');
      const judging = s.endTerms[2];
      if (!judging) throw new Revert('reclaim not set');
      if (ctx.timestamp < o.resultAt + judging) throw new Revert('order not yet reclaimable');
      if (heldOf(s, id, ctx)) throw new Revert('verdict held');
      const r = s.requests[o.request];
      o.outcome = 5;
      s.ledger[low(o.owner)] = (s.ledger[low(o.owner)] || 0n) + r.escrow;
      r.escrow = 0n;
    },
    withdraw: (s, [amount], ctx) => {
      const held = s.ledger[ctx.from] || 0n;
      if (held < BigInt(amount)) throw new Revert('ledger balance exceeded');
      s.ledger[ctx.from] = held - BigInt(amount);
      const t = ctx.model(s.token).state;
      t.balances[ctx.from] = (t.balances[ctx.from] || 0n) + BigInt(amount);
    },
    // The PoX's addInput: its refusals in their order ("session inputs
    // closed", "session not running", "allowed only for the order's
    // requester", "rows above the purchase", "row invalid" for no byte or
    // more than 512, and "close row invalid" for a row whose first byte is
    // 0x02 that is not 9 or 13 bytes whose bytes 1 to 8 are the order),
    // before anything is logged or written; the row at the next position,
    // the input head folded over it, InputRow; the close row alone closes the
    // session's inputs and records its block's time (orderCloseRowAt).
    addInput: (s, [id, row], ctx) => {
      const o = s.orders[Number(id)] || {};
      const status = o.sessionStatus || 0;
      if (status === 2) throw new Revert('session inputs closed');
      if (status !== 1) throw new Revert('session not running');
      if (low(o.owner) !== ctx.from) throw new Revert("allowed only for the order's requester");
      const rows = o.session;
      if (rows.inputs >= rows.admitted) throw new Revert('rows above the purchase');
      const bytes = ethers.getBytes(row);
      if (bytes.length === 0 || bytes.length > 512) throw new Revert('row invalid');
      const close = bytes[0] === 0x02;
      if (close && ((bytes.length !== 9 && bytes.length !== 13) || BigInt(ethers.hexlify(bytes.subarray(1, 9))) !== BigInt(id))) {
        throw new Revert('close row invalid');
      }
      const position = rows.inputs;
      ctx.emit('InputRow', [id, position, rows.lastInputBlock, rows.inputHead, row]);
      rows.inputHead = ethers.keccak256(ethers.concat([rows.inputHead, ethers.keccak256(row)]));
      rows.inputs += 1;
      rows.lastInputBlock = ctx.block;
      if (close) Object.assign(o, { sessionStatus: 2, closeRowAt: ctx.timestamp });
      return position;
    }
  }
});

// A node's start of the session of order `orderId` of `pox` (a model) on
// chain `chainId` with `taskWallet` and `attestation` in the block of `ctx`,
// its purchase admitting `admitted` rows in each direction, as the PoX's
// start leaves it: the output head keccak256(abi.encode("PoxSessions.start",
// chainId, pox, orderId, taskWallet, keccak256(attestation))), the blocks of
// both directions the start's, SessionStarted.
export const startSession = (pox, orderId, { chainId, taskWallet, attestation, admitted }, ctx) => {
  startOrder(pox, orderId, taskWallet, ctx);
  const outputHead = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
    ['string', 'uint256', 'address', 'uint256', 'address', 'bytes32'],
    ['PoxSessions.start', chainId, pox.address, orderId, taskWallet, ethers.keccak256(attestation)]
  ));
  pox.state.orders[Number(orderId)].session = {
    outputs: 0, inputs: 0, lastOutputBlock: ctx.block, lastInputBlock: ctx.block, admitted, outputHead, inputHead: ethers.ZeroHash
  };
  ctx.emit(pox.address, 'SessionStarted', [orderId, taskWallet, attestation]);
};

// A node's output row `row` with `signature` of order `orderId` of `pox` in
// the block of `ctx`, as the PoX's addOutput leaves it: the row at the next
// position below the purchase, the output head folded over it, the block
// and the time of the last output row, OutputRow.
export const outputRow = (pox, orderId, row, signature, ctx) => {
  const o = pox.state.orders[Number(orderId)];
  const rows = o.session;
  if (rows.outputs >= rows.admitted) throw new Error('rows above the purchase');
  ctx.emit(pox.address, 'OutputRow', [orderId, rows.outputs, rows.lastOutputBlock, rows.outputHead, row, signature]);
  rows.outputHead = ethers.keccak256(ethers.concat([rows.outputHead, ethers.keccak256(row)]));
  rows.outputs += 1;
  rows.lastOutputBlock = ctx.block;
  o.lastOutputAt = ctx.timestamp;
};

// A node's output rows `rows` (each a row's bytes) of the plain task's order
// `orderId` of `pox` after its start, landed in the block of `ctx`, as the
// PoX's addOutputWithCommits leaves them: the session's count, its output
// head folded over them from the start head `startHead`, the block and the
// time of the last row.
export const plainRows = (pox, orderId, startHead, rows, ctx) => {
  const o = pox.state.orders[Number(orderId)];
  o.session = { outputs: 0, inputs: 0, lastOutputBlock: o.startBlock, lastInputBlock: o.startBlock, admitted: rows.length, outputHead: startHead, inputHead: ethers.ZeroHash };
  for (const row of rows) outputRow(pox, orderId, row, '0x', ctx);
};

// A node's start of order `orderId` of `pox` (a model) with `taskWallet` in
// the block of `ctx` (a chain action's), as the PoX's start leaves it.
export const startOrder = (pox, orderId, taskWallet, ctx) => {
  Object.assign(pox.state.orders[Number(orderId)], { startedAt: ctx.timestamp, startBlock: ctx.block, taskWallet, sessionStatus: 1 });
};

// A node's result `stored` (the bytes of a stored result) of order
// `orderId` of `pox` in the block of `ctx`, as the PoX's
// _addResultToOrderV2 leaves it: the order CLOSED, its result's time, block
// and digest, its session closed where it started (closeSession), its
// OrderResult log.
export const resultOrder = (pox, orderId, stored, ctx) => {
  const o = pox.state.orders[Number(orderId)];
  Object.assign(o, { status: 2, resultAt: ctx.timestamp, resultBlock: ctx.block, resultDigest: ethers.keccak256(stored) });
  closeSession(o);
  ctx.emit(pox.address, 'OrderResult', [orderId, ethers.toUtf8String(stored)]);
};

// The low 24 bits of the word of a LIVE verdict (spec/verdict-word.json):
// the flags REFUND and LIVE and, in bits 8 to 11, the fault LIVENESS.
export const LIVE_WORD = 0x403;

// A LIVE verdict on the PROCESSING order `orderId` of `pox` in the block of
// `ctx`, as the PoX's _judge leaves it: the order CANCELED with outcome 2,
// the verdict's block where a result's stands and no time of a result
// (orderResultAt answers 0 and that block), its session closed where it
// started (closeSession), its escrow in its data owner's ledger balance (the
// stand-in credits the whole of it), the word and the block's time
// (verdictOf). No OrderResult is logged.
export const liveVerdict = (pox, orderId, ctx) => {
  const s = pox.state;
  const o = s.orders[Number(orderId)];
  if (o.status !== 1) throw new Error('order not judgeable');
  const r = s.requests[o.request];
  Object.assign(o, { status: 3, outcome: 2, resultBlock: ctx.block });
  closeSession(o);
  s.ledger[low(o.owner)] = (s.ledger[low(o.owner)] || 0n) + r.escrow;
  r.escrow = 0n;
  s.verdicts[Number(orderId)] = [LIVE_WORD, ctx.timestamp];
};

// The state registry at `address`: each (enclave, key hash) its pointer's
// kind and digest, its version and the block of its last commit (getState;
// zeros for a key never committed), the registry's commit sequence and the
// block of its last commit.
export const stateRegistryModel = (address) => ({
  iface: new ethers.Interface(STATE_REGISTRY_ABI),
  address,
  state: { entries: {}, sequence: 0, lastBlock: 0 },
  views: {
    getState: (s, [enclave, key]) => s.entries[`${low(enclave)}|${key}`] || [0, ethers.ZeroHash, 0, 0]
  },
  sends: {}
});

// A commit of `cid` under the key of text `key` of `wallet` that the state
// registry `registry` (a model) takes in the block of `ctx` (a chain
// action's), as commitFor leaves it: the version one up, the block of the
// commit, StateCommitted naming the block of the key's commit before it (0
// for its first) and of the registry's commit before it.
export const stateCommit = (registry, wallet, key, cid, ctx) => {
  const s = registry.state;
  const { kind, digest } = statePointer(cid);
  const held = `${low(wallet)}|${keyHash(key)}`;
  const [, , version, previous] = s.entries[held] || [0, ethers.ZeroHash, 0, 0];
  s.sequence += 1;
  s.entries[held] = [kind, ethers.hexlify(digest), version + 1, ctx.block];
  ctx.emit(registry.address, 'StateCommitted', [wallet, keyHash(key), kind, digest, version + 1, s.sequence, previous, s.lastBlock]);
  s.lastBlock = ctx.block;
};

// The PoX's CommitRefused of a record of `wallet` and the key of text `key`
// in output row `position` of order `orderId` of `pox` (a model), in the
// block of `ctx` (a chain action's): the registry passed the record over.
export const commitRefused = (pox, orderId, wallet, key, position, ctx) => {
  ctx.emit(pox.address, 'CommitRefused', [orderId, wallet, keyHash(key), position]);
};

// A node's placement of an order on request `id` of `pox` (a model), as the
// PoX's _placeOrder leaves it: OPEN, the request BOOKED; a pinned request's
// order is born approved. Returns the order's id.
export const placeOrder = (pox, id, node, timestamp, startTimeout = 900) => {
  const s = pox.state;
  const r = s.requests[Number(id)];
  const orderId = s.orders.length;
  const pinned = r.pinned !== null;
  s.orders.push({ owner: r.owner, node, request: Number(id), status: pinned ? 1 : 0, placedAt: timestamp, approvedAt: pinned ? timestamp : 0, startTimeout, outcome: 0 });
  r.status = 1;
  r.order = orderId;
  return orderId;
};
