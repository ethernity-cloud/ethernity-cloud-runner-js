// What a task's result carries of states, and where each stands on the
// chain.
//
// A result's esr is the program's text (pox-smart-contract-litvm
// spec/session-commits.json envelope.rules): { wallet, entries }, each entry
// { key, version, cid } and, where the program attached it, state; both
// securelocks write this form, and both trustedzones pass it on unread. An
// entry is a state only in this form (entryRefusal, read on the nodes of
// jsonText.readJsonText, which tell a number literal from a string): key a
// string; version a number literal with no fraction and no exponent whose
// value is a whole number of 0 to 2^64 - 1, its digits counted before a
// number is built of them; cid a CID of a pointer kind in its canonical
// spelling (ipfs.statePointer), and null at version 0 alone; the wallet 0x
// and 40 hex digits (walletRefusal), the address the state registry keys the
// entry's state under. The entry's state is the program's word, which
// nothing outside the enclave holds to its cid.
//
// Of one result the first MAX_ENTRIES entries are held to the chain, each at
// one block at or above the result's block (standingOf), its standing one of:
//
// - SAVED: the registry's pointer of (wallet, key) is the entry's cid; for an
//   entry of version 0 with no cid, the registry answers version 0. The
//   entry's version is not compared. Only such an entry enters the state
//   cache.
// - REPLACED: the pointer is another, and the key's own chain, walked back
//   from getState's committedBlock by each commit's previousKeyBlock, holds a
//   commit of the entry's version with the entry's pointer: the state stood,
//   and a later save took its place.
// - REFUSED: a CommitRefused of the order names the wallet and the key: the
//   PoX passed the save over, in the output rows the logs name.
// - UNSAVED: none of the three. The walk reads KEY_CHAIN_COMMITS commits at
//   most: an entry it does not reach by then is UNSAVED.
import { NotHeld } from './chainReads.js';
import { statePointer } from './ipfs.js';

export const SAVED = 'saved';
export const REPLACED = 'replaced';
export const REFUSED = 'refused';
export const UNSAVED = 'unsaved';
// The entries of one result held to the chain: the most saves one run of a
// securelock makes.
export const MAX_ENTRIES = 256;
// The commits of a key's chain one entry's walk reads at most.
export const KEY_CHAIN_COMMITS = 256;
const VERSION_MAX = 2n ** 64n - 1n;
// The digits of VERSION_MAX.
const VERSION_DIGITS = 20;
const WALLET = /^0x[0-9a-fA-F]{40}$/;
const WHOLE_LITERAL = /^-?(0|[1-9][0-9]*)$/;

// Why the esr member `esr` (its value) keys no state, null where its wallet
// is 0x and 40 hex digits.
export const walletRefusal = (esr) => (esr !== null && typeof esr === 'object' && typeof esr.wallet === 'string' && WALLET.test(esr.wallet)
  ? null : 'its wallet is not 0x and 40 hex digits');

// The value of the version node `node` (a bigint), null where it is no
// number literal with no fraction and no exponent whose value is 0 to
// 2^64 - 1 (-0 is 0).
export const versionOf = (node) => {
  if (!node || node.kind !== 'number') return null;
  const whole = WHOLE_LITERAL.exec(node.text);
  if (!whole || whole[1].length > VERSION_DIGITS) return null;
  const value = BigInt(node.text);
  return value >= 0n && value <= VERSION_MAX ? value : null;
};

// Why the entry whose node is `node` is no state, the first that holds in
// this order; null where it is one (the module's comment).
export const entryRefusal = (node) => {
  if (!node || node.kind !== 'object') return 'the entry is no object';
  const key = node.members.get('key');
  if (!key || key.kind !== 'string') return 'its key is no string';
  const version = versionOf(node.members.get('version'));
  if (version === null) return 'its version is no whole number of 0 to 2^64 - 1';
  if (!node.members.has('cid')) return 'it holds no cid';
  const cid = node.members.get('cid');
  if (cid.kind === 'null') return version === 0n ? null : 'its cid is none at a version above 0';
  if (version === 0n) return 'its cid stands at version 0';
  if (cid.kind !== 'string' || statePointer(cid.value) === null) return 'its cid is no CID of a pointer kind in its canonical spelling';
  return null;
};

// [whether the key's chain holds a commit of `version` with the CID `cid`,
// the commits read, the lowest version read (null where none was read)],
// read through `registry` from the commit in `state`'s committedBlock back,
// one block at a time, KEY_CHAIN_COMMITS commits at most. A block whose
// commits are not the next versions down is no answer (NotHeld).
const walk = async (registry, wallet, key, state, version, cid) => {
  let block = state.committedBlock;
  let expected = state.version;
  let walked = 0;
  let lowest = null;
  while (block !== 0n && walked < KEY_CHAIN_COMMITS) {
    const commits = await registry.commits(Number(block), wallet, key);
    for (const commit of commits) {
      if (commit.version !== expected) throw new NotHeld(`block ${block} holds version ${commit.version} of the key, not ${expected}`);
      walked += 1;
      lowest = commit.version;
      expected -= 1n;
      if (commit.version === version) return [commit.cid === cid, walked, lowest];
      if (walked === KEY_CHAIN_COMMITS) return [false, walked, lowest];
    }
    block = commits[commits.length - 1].previousKeyBlock;
  }
  return [false, walked, lowest];
};

// The standing of the state `entry` ({ key, version (a bigint), cid }) of
// `wallet` (the module's comment), the registry `registry`
// (stateRegistry.StateRegistry) read at `block`; `refused(key)` gives the
// output rows of the order whose CommitRefused names the wallet and the key.
// { standing, registry, rows, walked, lowest }: the registry's state of the
// key at the block, the rows of a REFUSED entry, the commits the walk read
// and the lowest version among them (null where it read none).
export const standingOf = async (registry, block, wallet, entry, refused) => {
  const { key, version, cid } = entry;
  const state = await registry.state(block, wallet, key);
  const standing = (name, rows = [], walked = 0, lowest = null) => ({ standing: name, registry: state, rows, walked, lowest });
  if (cid === null ? state.version === 0n : state.cid === cid) return standing(SAVED);
  let [walked, lowest] = [0, null];
  if (cid !== null && version <= state.version) {
    let found;
    [found, walked, lowest] = await walk(registry, wallet, key, state, version, cid);
    if (found) return standing(REPLACED, [], walked, lowest);
    if (lowest === null || lowest > version) return standing(UNSAVED, [], walked, lowest);
  }
  const rows = await refused(key);
  return rows.length ? standing(REFUSED, rows, walked, lowest) : standing(UNSAVED, [], walked, lowest);
};
