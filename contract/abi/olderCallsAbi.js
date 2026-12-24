// The calls the runner makes on the PoX address that the PoX 2.0 release's
// PoX does not hold, in the form of the PoX 1.x contracts: the request
// metadata and the order list attachSession and listSessions read.
export const OLDER_CALLS_ABI = [
  'function _getDORequestMetadata(uint256 _requestListItem) view returns (address downer, string metadata1, string metadata2, string metadata3, string metadata4)',
  'function _getMyDOOrders() view returns (uint256[] req)'
];
