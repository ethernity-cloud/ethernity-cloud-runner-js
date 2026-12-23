// The one road to a network's PoX 2.0 deployment: the PoX through the
// release's fragments (poxAbi.POX_ABI) and the calls of the older road
// (olderCallsAbi.OLDER_CALLS_ABI), its token (tokenAbi.TOKEN_ABI), and any
// contract the PoX names, each on the wallet context's provider and signer.
import { ethers } from 'ethers';
import { POX_ABI } from '../abi/poxAbi.js';
import { OLDER_CALLS_ABI } from '../abi/olderCallsAbi.js';
import { TOKEN_ABI } from '../abi/tokenAbi.js';
import { contractRunners } from '../../walletContext.js';

// What a runner is told for a network whose PoX 2.0 contracts it does not
// hold: its table entry records none and no contracts were given.
export const noPox = (network) =>
  `This release holds no PoX 2.0 contract of ${network}. new EthernityCloudRunner(networkAddress, { contracts: { pox, token } }) and setNetwork(network, type, { pox, token }) take the PoX and the token of a deployment.`;

// The PoX and the token of network `entry` (enums.networkEntry) as
// { pox, token }, each in its EIP-55 form: `contracts` where given, else the
// entry's; null where neither names a deployment. `contracts` names exactly
// `pox` and `token`, each an address: anything else throws.
export const deploymentOf = (entry, contracts) => {
  if (contracts !== undefined && contracts !== null) {
    const keys = typeof contracts === 'object' && !Array.isArray(contracts) ? Object.keys(contracts).sort() : [];
    if (keys.length !== 2 || keys[0] !== 'pox' || keys[1] !== 'token') {
      throw new Error(`contracts names the PoX and the token of a deployment of ${entry.name}, as { pox: <address>, token: <address> }, and nothing else; given ${JSON.stringify(keys)}.`);
    }
    const { pox, token } = contracts;
    if (!ethers.isAddress(pox) || !ethers.isAddress(token)) {
      throw new Error(`contracts of ${entry.name}: ${JSON.stringify(pox)} or ${JSON.stringify(token)} is no address.`);
    }
    return { pox: ethers.getAddress(pox), token: ethers.getAddress(token) };
  }
  if (!entry.pox || !entry.token) return null;
  return { pox: ethers.getAddress(entry.pox), token: ethers.getAddress(entry.token) };
};

export default class PoxContract {
  // The deployment `deployment` ({ pox, token }, or null where the network
  // holds none) of network `entry`, on `walletContext`'s provider and signer.
  constructor(entry, walletContext, deployment) {
    this.entry = entry;
    this.walletContext = walletContext;
    ({ provider: this.provider, signer: this.signer } = contractRunners(walletContext));
    this.deployment = deployment;
    this.poxContract = deployment ? new ethers.Contract(deployment.pox, [...POX_ABI, ...OLDER_CALLS_ABI], this.signer || this.provider) : null;
    this.tokenContract = deployment ? new ethers.Contract(deployment.token, TOKEN_ABI, this.signer || this.provider) : null;
  }

  // Throws noPox where the network holds no deployment and none was given.
  requireDeployment() {
    if (!this.deployment) throw new Error(noPox(this.entry.name));
    return this.deployment;
  }

  // The PoX's ethers contract.
  getContract() {
    this.requireDeployment();
    return this.poxContract;
  }

  // The token's ethers contract.
  getToken() {
    this.requireDeployment();
    return this.tokenContract;
  }

  getProvider() {
    return this.provider;
  }

  getSigner() {
    return this.signer;
  }

  // The contract at `address` with `abi`, on the provider: a read of a
  // contract the PoX names.
  at(address, abi) {
    return new ethers.Contract(address, abi, this.provider);
  }
}
