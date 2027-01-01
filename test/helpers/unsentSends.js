// A send of a runner on the stand-in chain (chainStandIn.js) that the
// contract does not answer and nothing of which is sent, by either of its
// two reasons: a fee above the ceiling (feeCeiling.js), and a node's error
// answer, no revert, to its gas estimate.
import assert from 'node:assert/strict';
import { NoNodeError, RequestError } from '../../runner.js';
import { FeeCeilingError } from '../../sends.js';
import { providerMessage } from '../../utils.js';
import { rpcError } from './chainStandIn.js';
import { CEILING_SENTENCE, feeRises, feeRisesAfter, onceEstimated, underCeiling } from './feeCeiling.js';

export const REASONS = ['ceiling', 'node'];
// What the node of the reason 'node' answers.
export const NODE_MESSAGE = 'the node is out of its request quota';

// The name of the function the call `call` of the world `w` calls.
const nameOf = (w, call) => w.chain.model(call.to).iface.parseTransaction({ data: call.data }).name;

// The calls of `name` of `runner` on the world `w` not sent by the reason
// `reason`: from begin() on, or from the block on that holds the first call
// of beginAfter()'s name, and until admit(). `meanwhile`, where given, is
// called once, as soon as a node has answered the gas estimate of such a
// call, before the runner learns that the call is not sent. `once`, the
// clause of the error's text that says when the call it names is sent;
// `held(error, what, stands, ids)` holds `error` to the reason's class, to
// its text, the reason's sentence of the send `what` and `stands`, and to
// `ids`, [the request's id, the order's].
export const unsent = (w, runner, reason, name, meanwhile = null) => {
  if (reason === 'ceiling') {
    underCeiling(w, runner);
    if (meanwhile) onceEstimated(w, name, meanwhile);
    return {
      once: 'once the ceiling admits the send',
      begin: () => feeRises(w),
      beginAfter: (sent) => feeRisesAfter(w, sent),
      admit: () => runner.setMaxFeePerGas(100),
      held: (error, what, stands, ids) => {
        assert.ok(error instanceof FeeCeilingError, error && error.message);
        assert.equal(error.message, `${CEILING_SENTENCE} ${stands}`);
        assert.deepEqual([error.name, error.doRequestId, error.orderId], ['FeeCeilingError', ...ids]);
      }
    };
  }
  let answering = false;
  let after = null;
  let called = meanwhile === null;
  const answer = w.chain.answer.bind(w.chain);
  w.chain.answer = (method, params, index) => {
    if (after !== null && w.chain.sentNames().includes(after) && w.chain.pool.size === 0) answering = true;
    if (!answering || method !== 'eth_estimateGas' || nameOf(w, params[0]) !== name) return answer(method, params, index);
    if (!called) {
      called = true;
      meanwhile();
    }
    throw rpcError(-32005, NODE_MESSAGE);
  };
  return {
    once: 'once the node answers the estimate',
    begin: () => { answering = true; },
    beginAfter: (sent) => { after = sent; },
    admit: () => { answering = false; after = null; },
    held: (error, what, stands, ids) => {
      assert.ok(error instanceof RequestError && !(error instanceof NoNodeError), error && error.message);
      assert.equal(error.message, `${what}: the node answered its gas estimate with an error (${NODE_MESSAGE}); nothing was sent. ${stands}`);
      assert.deepEqual([error.name, error.doRequestId, error.orderId], ['RequestError', ...ids]);
      assert.equal(providerMessage(error.cause), NODE_MESSAGE);
    }
  };
};
