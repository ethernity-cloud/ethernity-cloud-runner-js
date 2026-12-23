// The calls the runner makes on the PoX address that the PoX 2.0 release's
// PoX does not hold, in the form of the PoX 1.x contracts: the result and the
// node's start rows getResultFromOrder and waitforTaskToBeProcessed read, and
// the request metadata and the order list attachSession and listSessions read;
// and _addResultToOrder(uint256,string), the call inside the transaction a
// trustedzone signs for a result, whose input the runner decodes
// (parseTransactionBytes).
export const OLDER_CALLS_ABI = [
  'function _getResultFromOrder(uint256 _orderItem) view returns (string _Result)',
  'function _getDORequestMetadata(uint256 _requestListItem) view returns (address downer, string metadata1, string metadata2, string metadata3, string metadata4)',
  'function _getDPRequestMetadata(uint256 _requestListItem) view returns (address dproc, string metadata1, string metadata2, string metadata3, string metadata4)',
  'function _getMetadataCountForDPRequest(uint256 _requestListItem) view returns (uint256 _length)',
  'function _getMetadataValueForDPRequest(uint256 _requestListItem, uint256 _metadataItem) view returns (string key, string value)',
  'function _getMyDOOrders() view returns (uint256[] req)',
  'function _addResultToOrder(uint256 _orderItem, string _result) returns (bool success)'
];
