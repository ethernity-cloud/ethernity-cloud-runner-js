// The bytes the specification's generators draw from fixed labels: `count`
// bytes of keccak256 of "<file> <label>", then of keccak256 of the previous
// hash, chained (pox-smart-contract-litvm spec/make/*.js bytesOf).
import { ethers } from 'ethers';

export const labelBytes = (file, label, count) => {
  const out = new Uint8Array(count);
  let h = ethers.id(`${file} ${label}`);
  for (let at = 0; at < count; at += 32) {
    out.set(ethers.getBytes(h).subarray(0, Math.min(32, count - at)), at);
    h = ethers.keccak256(h);
  }
  return out;
};

// The address of the key keccak256 of "<file> <label>", lower case.
export const labelAccount = (file, label) => new ethers.Wallet(ethers.id(`${file} ${label}`)).address.toLowerCase();
