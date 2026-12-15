// A provider stand-in for ethers contracts' reads: `contracts` maps an
// address to { abi, answers }, answers mapping a function name to a function
// of the call's arguments that returns the function's results. Every call is
// recorded as [address, name, ...arguments].
import { ethers } from 'ethers';

export const callStandIn = (contracts) => {
  const calls = [];
  const byAddress = Object.fromEntries(Object.entries(contracts).map(([address, c]) => [address.toLowerCase(), { iface: new ethers.Interface(c.abi), answers: c.answers }]));
  const provider = {
    calls,
    provider: null,
    getNetwork: async () => ({ chainId: 31337n }),
    resolveName: async (name) => name,
    call: async (tx) => {
      const c = byAddress[String(tx.to).toLowerCase()];
      if (!c) throw new Error(`no contract at ${tx.to}`);
      const parsed = c.iface.parseTransaction({ data: tx.data });
      calls.push([String(tx.to).toLowerCase(), parsed.name, ...parsed.args]);
      const result = await c.answers[parsed.name](...parsed.args);
      return c.iface.encodeFunctionResult(parsed.fragment, Array.isArray(result) ? result : [result]);
    }
  };
  provider.provider = provider;
  return provider;
};
