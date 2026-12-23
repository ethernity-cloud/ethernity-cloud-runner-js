// The token's functions the runner calls: allowance, approve and balanceOf of
// pox-smart-contract-litvm abi/IEthernityCloudERC20.json, and faucet() of the
// testnet token (ethernitycloudERC20/EthernityCloudERC20.sol), which gives
// tokens to the calling wallet.
export const TOKEN_ABI = [
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
  'function faucet() returns (bool success)'
];
