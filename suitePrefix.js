// The suite prefix of a DO request's payload string (metadata2) and input
// string (metadata3) (pox-smart-contract-litvm spec/reserved-prefixes.json
// suitePrefix): a string whose first bytes are `v`, a digit 3 to 9, then `:`
// or `s:` names the suite of the digit less 2, a session with `s:`; any other
// first bytes name suite 1 and no session, compared as they are. A PoX 2.0
// network admits suite 2 alone (MATCHING-DESIGN.md D306): every string the
// runner writes names suite 2, and the input string names the session.
export const SUITE2_PREFIX = 'v4';

// { suite, session } of a request string by the prefix rule.
export const readSuitePrefix = (text) => {
  const m = /^v([3-9])(s?):/.exec(String(text));
  return m ? { suite: Number(m[1]) - 2, session: m[2] === 's' } : { suite: 1, session: false };
};

// The payload string of suite 2: v4:<payload CID>:<SHA-256 of the payload>.
export const payloadString = (cid, checksum) => `${SUITE2_PREFIX}:${cid}:${checksum}`;

// The input string of suite 2: v4:<input CID>:<SHA-256 of the input>, the
// CID empty for a request without an input; v4s: for a session, which takes
// its inputs as rows.
export const inputString = ({ cid = '', checksum, session = false }) => `${SUITE2_PREFIX}${session ? 's' : ''}:${cid}:${checksum}`;
