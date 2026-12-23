import { ethers } from 'ethers';
import contract from '../abi/polygonProtocolAbi.js';
import { contractRunners } from '../../walletContext.js';

class PolygonProtocolContract {
  networkAddress = null;

  protocolContract = null;

  protocolContractWithProvider = null;

  provider = null;

  signer = null;

  constructor(networkAddress, walletContext = null) {
    console.log('Polygon protocol address: ', networkAddress);
    this.networkAddress = networkAddress;
    ({ provider: this.provider, signer: this.signer } = contractRunners(walletContext));
    this.protocolContract = new ethers.Contract(networkAddress || contract.address, contract.abi, this.signer);
    this.protocolContractWithProvider = new ethers.Contract(networkAddress || contract.address, contract.abi, this.provider);
  }

  // eslint-disable-next-line class-methods-use-this
  contractAddress = () => this.networkAddress;

  // eslint-disable-next-line class-methods-use-this

  getSigner() {
    return this.signer;
  }

  getContract() {
    return this.protocolContract;
  }

  getProvider() {
    return this.provider;
  }

  async getOrder(orderId) {
    return this.protocolContract._getOrder(orderId);
  }

  async approveOrder(orderId) {
    return this.protocolContract._approveOrder(orderId);
  }

  async cancelDORequest(doRequestId) {
    return withGasHeadroom(this.protocolContract._cancelDORequest, [doRequestId]);
  }

  async getResultFromOrder(orderId) {
    return this.protocolContract._getResultFromOrder(orderId);
  }

  async getFaucetTokens(account) {
    return this.protocolContract.faucet({ from: account });
  }

  // Whether `account` holds a DP request on this PoX. A read the contract or
  // the RPC refuses is thrown: it says nothing about the account.
  async isNodeOperator(account) {
    const requests = await this.protocolContractWithProvider._getMyDPRequests({ from: account });
    return requests.length > 0;
  }

  // { storage, admitted }: the EthernityCloudStorage this implementation
  // names (ethStorageAddress) and whether that storage lists the
  // implementation among its allowed callers (allowedCallers); null when
  // either read fails. The storage refuses every call, reads included, made
  // through an implementation it does not list ("Allowed caller: caller is
  // not allowed"), and its owner takes an implementation off the list when
  // another one replaces it.
  async storageAdmission() {
    try {
      const storage = await this.protocolContractWithProvider.ethStorageAddress();
      const allowList = new ethers.Contract(storage, ['function allowedCallers(address) view returns (bool)'], this.provider);
      const admitted = await allowList.allowedCallers(await this.protocolContractWithProvider.getAddress());
      return { storage, admitted };
    } catch (ex) {
      return null;
    }
  }

  async signMessage(message) {
    const signer = this.getSigner();
    return signer.signMessage(message);
  }
}

export default PolygonProtocolContract;
