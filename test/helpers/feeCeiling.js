// A fee ceiling above which the base fee of the stand-in chain (chainStandIn.js)
// rises while a call is under way.
const GWEI = 10n ** 9n;

// What sends.Sender refuses a send with at the base fee feeRises gives the
// chain under underCeiling's ceiling.
export const CEILING_SENTENCE = "The network's base fee is 20 gwei; the maxFeePerGas computed for the transaction, 22 gwei (the base fee plus 10 %, plus the priority fee of 0 gwei), is above the fee ceiling of 10 gwei (set with setMaxFeePerGas), so the transaction was not sent. To send at this fee, raise the ceiling with setMaxFeePerGas(gwei) or, where that was not called, with the environment variable ECLD_MAX_FEE_PER_GAS (a whole number of gwei).";

// The chain of the world `w` at a base fee of 1 gwei, and `runner` on an
// entry whose fees follow EIP-1559, its ceiling set to 10 gwei.
export const underCeiling = (w, runner) => {
  w.chain.baseFee = GWEI;
  runner.entry = { ...runner.entry, eip1559: true, maxFeePerGasGwei: 1000, priorityFeeGwei: 0 };
  runner.setMaxFeePerGas(10);
  w.chain.mine();
};

// The chain's base fee at 20 gwei, above the ceiling, from the next block on,
// which is made at once.
export const feeRises = (w) => {
  w.chain.baseFee = 20n * GWEI;
  w.chain.mine();
};

// feeRises once a block holds a transaction that calls `name`.
export const feeRisesAfter = (w, name) => {
  w.chain.mined = (block, receipts) => {
    const calls = receipts.map((receipt) => w.chain.model(receipt.to).iface.parseTransaction({ data: w.chain.transactions.get(receipt.transactionHash).data }).name);
    if (!calls.includes(name)) return;
    w.chain.mined = () => {};
    feeRises(w);
  };
};

// `act()` once, as soon as a node has answered the gas estimate of a call of
// `name`, before the fee of its send is read.
export const onceEstimated = (w, name, act) => {
  const answer = w.chain.answer.bind(w.chain);
  let done = false;
  w.chain.answer = (method, params, index) => {
    const given = answer(method, params, index);
    if (!done && method === 'eth_estimateGas' && w.chain.model(params[0].to).iface.parseTransaction({ data: params[0].data }).name === name) {
      done = true;
      act();
    }
    return given;
  };
};
