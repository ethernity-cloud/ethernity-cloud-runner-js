// The session functions and events of the PoX 2.0 (pox-smart-contract-litvm
// abi/IEthernityCloudV2.json at c7e8f4a9; spec/session-rows.json events).
export default [
  'function addInput(uint256 orderId, bytes row) returns (uint256 position)',
  'function sessionOf(uint256 orderId) view returns (address taskWallet, uint64 startedAt, uint64 startBlock, uint8 status, uint32 outputs, uint32 inputs, uint64 lastOutputBlock, uint64 lastInputBlock, uint64 lastOutputAt, uint32 admitted, bytes32 outputHead, bytes32 inputHead, address node, address requester)',
  'event SessionStarted(uint256 indexed orderId, address taskWallet, bytes attestation)',
  'event OutputRow(uint256 indexed orderId, uint32 position, uint64 previousBlock, bytes32 previousHead, bytes row, bytes signature)',
  'event InputRow(uint256 indexed orderId, uint32 position, uint64 previousBlock, bytes32 previousHead, bytes row)'
];
