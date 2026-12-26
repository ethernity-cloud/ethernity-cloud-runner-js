// The fragments of the PoX 2.0 release the runner calls, in the form of
// pox-smart-contract-litvm's abi/ files: the PoX
// (EthernityImplementationV2_2_0), the pricing (IPoxPricing, and PoxPricing's
// hasBaseFee), the reader (IPoxReader), the matching (IPoxMatching), the
// matching's reader (IPoxMatchReader), the image registry (ECImageRegistryV4),
// the approvals contract (IPoxApprovals) and the state registry
// (EnclaveStateRegistry). test/releaseAbi.test.js holds each to its entry of
// spec/abi-selectors.json and to its ABI file.

export const POX_ABI = [
  'function VERSION() view returns (string)',
  'function erc20Address() view returns (address)',
  'function suitesAdmitted() view returns (uint8)',
  'function imageRegistryAddress() view returns (address)',
  'function stateRegistryAddress() view returns (address)',
  'function approvalsAddress() view returns (address)',
  'function matchingAddress() view returns (address)',
  'function pricingAddress() view returns (address)',
  'function readerAddress() view returns (address)',
  'function reservationBrokerAddress() view returns (address)',
  'function balanceOfLedger(address account) view returns (uint256)',
  'function NETWORK_FEE_PERCENT() view returns (uint8)',
  'function VALIDATOR_FEE_PERCENT() view returns (uint8)',
  'function publisherFees(string metadata1) view returns (uint8 trustedZoneFee, uint8 secureLockFee)',
  'function chainFeeOf(uint16 relaysPerHour, uint16 durationHours, uint256 gasLevel, bool session, uint16 commits, uint16 newKeys) view returns (uint256 feeWei, uint256 gasPriceCapWei, uint256 servingGas)',
  'function epochWords() view returns (uint256 price, uint256 tokenPerPol, uint256 avgGasPriceWei, uint16 epoch)',
  'function endTerms() view returns (uint256 bondPerOffer, uint32 noticeSeconds, uint32 judgingSeconds, uint32 unbondSeconds, uint32 graceSeconds)',
  'function _getDORequestsCount() view returns (uint256 _length)',
  'function _getDPRequestsCount() view returns (uint256 _length)',
  'function _getDORequest(uint256 _requestListItem) view returns (address downer, uint8 cpuRequest, uint8 memoryRequest, uint8 storageRequest, uint8 bandwidthRequest, uint16 duration, uint8 maxPrice, uint256 status)',
  'function getDORequestStamp(uint256 id) view returns (uint8 cpuCores, uint16 ramMemoryGB, uint8 storageGB, uint8 bandwidthMbps, uint32 durationSec, uint8 instances, uint32 createdAt, uint48 createdBlock, bytes22 seedStamp, uint8 status)',
  'function getDORequestImages(uint256 id) view returns (uint32 trustedZoneIndex, uint32 secureLockIndex, bytes32 trustedZoneKey, bool session, address pinnedNode)',
  'function doTerms(uint256 id) view returns (uint256 maxPricePerCuHourWei, uint256 reservedPricePerCuHourWei, uint32 maxGflops, uint16 relaysPerHour, uint256 gasLevel, uint256 chainFeeWei, uint8 instances, bool reserved, bool recorded)',
  'function escrowOf(uint256 doRequestId) view returns (uint256)',
  'function orderOfDORequest(uint256 doRequestId) view returns (bool booked, uint256 orderId)',
  'function _getOrder(uint256 _orderItem) view returns (address downer, address dproc, uint256 doRequest, uint256 dpRequest, uint256 status)',
  'function getOrderStatus(uint256 orderId) view returns (uint8 status)',
  'function orderPlacedAt(uint256 orderId) view returns (uint64)',
  'function orderApprovedAt(uint256 orderId) view returns (uint64)',
  'function orderDeclared(uint256 orderId) view returns (uint16 commits, uint16 newKeys, uint32 startTimeoutSeconds)',
  'function orderStartedAt(uint256 orderId) view returns (uint64)',
  'function orderResultAt(uint256 orderId) view returns (uint64 at, uint64 blockNumber)',
  'function orderResultDigest(uint256 orderId) view returns (bytes32)',
  'function orderTerminatedAt(uint256 orderId) view returns (uint64)',
  'function orderCloseRowAt(uint256 orderId) view returns (uint64)',
  'function orderTerms(uint256 orderId) view returns (uint256 pricePerCuHourWei, uint32 gflops, uint256 chainFeeWei, uint256 gasPriceCapWei, uint256 gasAllocated, uint256 tokenPerPol)',
  'function settlementOutcome(uint256 orderId) view returns (uint8)',
  'function verdictOf(uint256 orderId) view returns (uint24 word, uint40 judgedAt)',
  'function sessionOf(uint256 orderId) view returns (address taskWallet, uint64 startedAt, uint64 startBlock, uint8 status, uint32 outputs, uint32 inputs, uint64 lastOutputBlock, uint64 lastInputBlock, uint64 lastOutputAt, uint32 admitted, bytes32 outputHead, bytes32 inputHead, address node, address requester)',
  'function recordOf(address node) view returns (uint128 word, uint64 expiresAt, uint64 eventBlock, uint16 version, bool admitted, uint8 reason, bytes32 digest, uint256[] offerIds)',
  'function nodeTermsOf(address node) view returns (bool recordInForce, bool bonded_, uint64 since, uint8 live, bool found, uint256 lastOrderId, uint64 freedAt, bool paused)',
  'function addDORequestV2((uint16 cpu, uint16 memGB, uint16 storageGB, uint16 bandwidthMbps, uint16 enclaveGiB, uint16 epcUnits, uint32 gflops) resources, uint32 maxGflops, uint16 duration, uint8 instances, uint256 maxPricePerCuHourWei, uint16 relaysPerHour, uint256 gasLevel, uint16 commits, uint16 newKeys, string metadata1, string metadata2, string metadata3, string metadata4) returns (uint256 requestId)',
  'function _approveOrder(uint256 _orderItem) returns (bool success)',
  'function rejectOrder(uint256 orderId)',
  'function _cancelDORequest(uint256 _requestListItem)',
  'function terminateOrder(uint256 orderId)',
  'function notice(uint256 orderId)',
  'function expire(uint256 orderId)',
  'function reclaim(uint256 orderId)',
  'function withdraw(uint256 amount)',
  'function addInput(uint256 orderId, bytes row) returns (uint256 position)',
  'event _addDORequestEV(address indexed _from, uint256 _rowNumber)',
  'event DORequestData(uint256 indexed doRequestId, string metadata1, string metadata2, string metadata3, string metadata4)',
  'event _placeOrderEV(address indexed _from, uint256 _orderNumber)',
  'event _orderPlacedEV(uint256 _orderNumber, uint256 _doRequestId, uint256 _dpRequestId)',
  'event _orderApprovedEV(address indexed _downer, address _dproc, uint256 _orderNumber)',
  'event OrderRejected(uint256 indexed orderId, uint256 indexed doRequestId)',
  'event OrderResult(uint256 indexed orderId, string result)',
  'event OrderNoticed(uint256 indexed orderId, address indexed sender)',
  'event OrderExpired(uint256 indexed orderId, uint256 refundWei)',
  'event OrderReclaimed(uint256 indexed orderId, uint256 refundWei)',
  'event SessionStarted(uint256 indexed orderId, address taskWallet, bytes attestation)',
  'event OutputRow(uint256 indexed orderId, uint32 position, uint64 previousBlock, bytes32 previousHead, bytes row, bytes signature)',
  'event InputRow(uint256 indexed orderId, uint32 position, uint64 previousBlock, bytes32 previousHead, bytes row)',
  'event CommitRefused(uint256 indexed orderId, address indexed enclave, bytes32 indexed key, uint32 position)'
];

// The pricing's params(): one tuple, whose members the runner reads by
// position.
const PRICING_PARAMS = '(uint256 baseMinWei, uint256 baseRefWei, uint256 uRef, uint256 alpha, uint256 growth, uint256 decay, uint8 k, uint8 beta, uint32 cRef, uint32 gflopsMax, uint32 epochSeconds, uint16 maxOrderHours, uint32 gasEmaWindowEpochs, uint64 priorityFeeWei, uint32 oracleStaleSeconds, uint8 divergenceBoundPercent, uint32 emaWindowEpochs, uint32 gflopsMaxDefault)';
export const PARAM_GFLOPS_MAX = 9;
export const PARAM_EPOCH_SECONDS = 10;
export const PARAM_MAX_ORDER_HOURS = 11;
export const PARAM_GFLOPS_MAX_DEFAULT = 17;

export const PRICING_ABI = [
  `function params() view returns (${PRICING_PARAMS})`,
  'function hasBaseFee() view returns (bool)'
];

export const READER_ABI = [
  `function quote() view returns (uint256 pricePerCuHourWei, uint256 tokenPerPol, uint256 avgGasPriceWei, uint256 smoothedUtilization, uint256 capacityGflops, uint256 loadGflops, uint256 epochIndex, ${PRICING_PARAMS} params)`,
  'function keysOf(string metadata1) pure returns (bytes32 trustedZoneKey, bytes32 imageKey)',
  'function settlementOf(uint256 orderId) view returns (uint16 hoursBilled, uint256 workWei, uint256 feesWei, uint256 chainPaidWei, uint256 refundWei, uint8 outcome)',
  'function cheapestOffer(uint256 fromId, uint256 count, (uint16 cpu, uint16 memGB, uint16 storageGB, uint16 bandwidthMbps, uint16 enclaveGiB, uint16 epcUnits, uint32 gflops) ask, uint32 maxGflops) view returns (uint256 id, uint256 tipPerCuHourWei, uint32 gflops)'
];

// The matching's parameterSet(index): one tuple, whose members the runner
// reads by position.
export const SET_EFFECT_AT = 0;
export const SET_MESSAGE_MAX_BYTES = 30;
export const SET_FILE_MAX_BYTES = 31;
export const SET_LIMIT_SECONDS = 32;
export const SET_INPUT_SECONDS = 34;
export const SET_INPUT_BLOCKS = 35;
export const SET_ALLOWANCE_SECONDS = 36;
export const SET_ALLOWANCE_BLOCKS = 37;

export const MATCHING_ABI = [
  'function claimsOn() view returns (bool)',
  'function imageHealth(bytes31 image) view returns (uint16 s7, uint16 f7, uint8 nodes, uint8 owners, bool marked)',
  'function nodeStanding(address node) view returns (uint16 score, uint32 beatAgeSlots, uint32 bannedUntil)',
  'function parameterSetCount() view returns (uint256)',
  'function parameterSet(uint256 index) view returns ((uint32 effectAt, bool claims, uint8 fitPercent, uint8 maxSteps, uint8 maxRounds, uint8 fullBlockPercent, uint8 settleMax, uint8 pendingMax, uint8 correctionMaxEntries, uint16 stepBlocks, uint16 leadBlocks, uint16 banSlots, uint16 gain, uint16 missUnits, uint16 lateUnits, uint16 bandWidth, uint32 minListedSeconds, uint32 maxRequestAgeSeconds, uint32 startTimeoutSeconds, uint32 minPauseSeconds, uint32 servingGraceSeconds, uint32 correctionWindowSeconds, uint32 correctionAskSeconds, uint32 fullWindowSeconds, uint32 fetchTrySeconds, uint32 heldMarginSeconds, uint64 nodeFaultCodes, uint64 defaultFaultCodes, uint64 ambiguousCodes, uint64 runBilledCodes, uint32 messageMaxBytes, uint32 fileMaxBytes, uint16 limitSeconds, uint16 limitBlocks, uint16 inputSeconds, uint16 inputBlocks, uint16 allowanceSeconds, uint16 allowanceBlocks, uint16 membersSeconds, uint16 membersBlocks))',
  'function reader() view returns (address)'
];

export const MATCH_READER_ABI = [
  'function bidQuoteFor(uint8 cpu, uint8 memGB, uint8 storageGB, uint8 bandwidth, uint16 hoursWanted, uint16 needGflops, uint16 ceilGflops, uint16 epcUnits, bytes32 templateHash, uint16 minScore, uint8 fromBand, uint256 from, uint256 count, uint256 carry) view returns (uint32 counted, uint256 minBidWei, uint256 baseNowWei, uint8 nextBand, uint256 nextFrom, bool done)'
];

export const REGISTRY_ABI = [
  'function imageRecords(string ipfsHash) view returns ((uint8 kind, uint32 release, bool networkOn, uint8 enclaveMemoryGiB, bool minScoreSet, uint16 minScore, bytes32 bundleCiphertextSha256, bytes32 bundlePlaintextSha256))',
  'function imageEpcUnits(string ipfsHash) view returns (uint16)',
  'function imageKeySet(string ipfsHash, uint8 suite) view returns (bytes)',
  'function trustedZoneImageKeySet(string ipfsHash, uint8 suite) view returns (bytes)',
  'function getImageSession(string ipfsHash) view returns (string)',
  'function getTrustedZoneImageSession(string ipfsHash) view returns (string)',
  'function getLatestImageVersionPublicKey(string imageName, string version) view returns (string, string, string)',
  'function getLatestTrustedZoneImageCertPublicKey(string imageName, string version) view returns (string, string, string)',
  'function trustedZoneVersionsHash(string, string, uint256) view returns (string)',
  'function getTrustedZoneImageCertPublicKey(string ipfsHash) view returns (string)'
];

export const APPROVALS_ABI = [
  'function registry() view returns (address)',
  'function verdictHeld(uint256 orderId) view returns (bool)'
];

// The state registry the PoX names: a key's state, and the log of each
// commit of a key.
export const STATE_REGISTRY_ABI = [
  'function getState(address enclave, bytes32 key) view returns (uint8 kind, bytes32 digest, uint64 version, uint64 committedBlock)',
  'event StateCommitted(address indexed enclave, bytes32 indexed key, uint8 kind, bytes32 digest, uint64 version, uint256 sequence, uint64 previousKeyBlock, uint64 previousCommitBlock)'
];
