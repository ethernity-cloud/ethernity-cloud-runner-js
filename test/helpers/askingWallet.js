// A wallet that signs and hands over itself, as a browser wallet does, in the
// place of the signer of the runner `runner` on the world `w`
// (runnerWorld.js). It asks its user for each transaction: the user refuses
// one that calls a function of `refused`, with ethers' error of such a
// refusal (ACTION_REJECTED), and takes every other, which the wallet signs
// with the world's key at the pending count and hands over. `asked` keeps
// the name of the function of each transaction it was asked for, `refusals`
// the error of each refusal. A runner that asks for ASKED_AT_MOST
// transactions is closed.
import { ethers } from 'ethers';
import { KEY, WALLET } from './runnerWorld.js';

export const ASKED_AT_MOST = 12;

export const askingWallet = (w, runner, refused) => {
  const key = new ethers.Wallet(KEY);
  const wallet = {
    asked: [],
    refusals: [],
    async getAddress() { return WALLET; },
    async signMessage(text) { return key.signMessage(text); },
    async sendUncheckedTransaction(tx) {
      const { name } = w.chain.model(tx.to).iface.parseTransaction({ data: tx.data });
      wallet.asked.push(name);
      if (wallet.asked.length === ASKED_AT_MOST) runner.close();
      if (refused.includes(name)) {
        const refusal = Object.assign(new Error('user rejected action'), { code: 'ACTION_REJECTED' });
        wallet.refusals.push(refusal);
        throw refusal;
      }
      const nonce = Number(BigInt(await w.provider.send('eth_getTransactionCount', [WALLET, 'pending'])));
      const raw = await key.signTransaction({ to: tx.to, data: tx.data, nonce, gasLimit: tx.gasLimit, gasPrice: tx.gasPrice ?? 2000000n, chainId: w.chain.chainId });
      await w.provider.send('eth_sendRawTransaction', [raw]);
      return ethers.keccak256(raw);
    }
  };
  runner.pox.getSigner = () => wallet;
  return wallet;
};
