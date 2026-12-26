// The strings of a DO request (pox-smart-contract-litvm
// spec/reserved-prefixes.json suitePrefix and requestStrings): the image
// string (metadata1), the payload string (metadata2) and the input string
// (metadata3). The suite prefix of the payload and the input strings: a
// string whose first bytes are `v`, a digit 3 to 9, then `:` or `s:` names
// the suite of the digit less 2, a session with `s:`; any other first bytes
// name suite 1 and no session, compared as they are. A PoX 2.0 network
// admits suite 2 alone: every string the runner writes names suite 2, and
// the input string names the session.
export const SUITE2_PREFIX = 'v4';
export const IMAGE_PREFIX = 'v3';

// The prefixes of the statements an enclave signs (reserved-prefixes.json
// prefixes): client data whose bytes begin with one is refused.
export const RESERVED_PREFIXES = ['ecld-handover-v2:', 'etny-cu|', 'etny-sw|', 'etny-pb|'];

// The reserved prefix the first bytes of the text `data` are, compared byte
// for byte and case-sensitive, nothing trimmed or decoded; null for none.
export const reservedPrefix = (data) => RESERVED_PREFIXES.find((prefix) => String(data).startsWith(prefix)) || null;

// { suite, session } of a request string by the prefix rule.
export const readSuitePrefix = (text) => {
  const m = /^v([3-9])(s?):/.exec(String(text));
  return m ? { suite: Number(m[1]) - 2, session: m[2] === 's' } : { suite: 1, session: false };
};

// The image string: v3:<image>:<trustedzone>:<compose>:<challenge CID>:,
// six fields of which the last is empty.
export const imageString = (image, trustedZone, compose, challengeCid) => `${IMAGE_PREFIX}:${image}:${trustedZone}:${compose}:${challengeCid}:`;

// The payload string of suite 2: v4:<payload CID>:<the payload's digest>,
// the digest under the request digest key of the request's client challenge
// (taskDigest.requestDigest) as 64 lower-case hex digits.
export const payloadString = (cid, checksum) => `${SUITE2_PREFIX}:${cid}:${checksum}`;

// The input string of suite 2: v4:<input CID>:<the input's digest>, the CID
// empty and the digest of the empty plaintext for a request without an
// input; v4s: for a session, which takes its inputs as rows.
export const inputString = ({ cid = '', checksum, session = false }) => `${SUITE2_PREFIX}${session ? 's' : ''}:${cid}:${checksum}`;
