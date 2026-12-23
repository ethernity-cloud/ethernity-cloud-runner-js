// A wallet's EIP-191 signature made with an ECDSA nonce of the test's
// choosing: valid and of the wallet's account, as the deterministic one of
// RFC 6979 is, with another r for another nonce, and its s left as the
// arithmetic gives it (the high s n - s as often as the low one).
import { ethers } from 'ethers';

const P = 2n ** 256n - 2n ** 32n - 977n;
const N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
const G = [
  0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798n,
  0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8n
];

const mod = (a, m) => ((a % m) + m) % m;

const power = (base, exponent, m) => {
  let result = 1n;
  let b = mod(base, m);
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
};

const inverse = (a, m) => power(a, m - 2n, m);

// The sum of two points of secp256k1 in affine coordinates, null the point
// at infinity.
const add = (a, b) => {
  if (a === null) return b;
  if (b === null) return a;
  if (a[0] === b[0] && mod(a[1] + b[1], P) === 0n) return null;
  const slope = a[0] === b[0]
    ? mod(3n * a[0] * a[0] * inverse(2n * a[1], P), P)
    : mod((b[1] - a[1]) * inverse(b[0] - a[0], P), P);
  const x = mod(slope * slope - a[0] - b[0], P);
  return [x, mod(slope * (a[0] - x) - a[1], P)];
};

const multiply = (k, point) => {
  let result = null;
  let addend = point;
  let e = k;
  while (e > 0n) {
    if (e & 1n) result = add(result, addend);
    addend = add(addend, addend);
    e >>= 1n;
  }
  return result;
};

// sign(text) of the wallet `wallet` (an ethers Wallet), each signature made
// with the next nonce of `nonces`, an iterator of BigInts.
export const signWithNonce = (wallet, nonces) => async (text) => {
  const { value: k } = nonces.next();
  const z = BigInt(ethers.hashMessage(text));
  const d = BigInt(wallet.privateKey);
  const r = mod(multiply(k, G)[0], N);
  const s = mod(inverse(k, N) * (z + r * d), N);
  const high = s > N - s;
  const low = high ? N - s : s;
  for (const parity of [0, 1]) {
    const signer = ethers.recoverAddress(ethers.hashMessage(text), { r: ethers.toBeHex(r, 32), s: ethers.toBeHex(low, 32), v: 27 + parity });
    if (signer === wallet.address) return ethers.concat([ethers.toBeHex(r, 32), ethers.toBeHex(s, 32), Uint8Array.of(27 + (parity ^ (high ? 1 : 0)))]);
  }
  throw new Error('no v recovers the account');
};

// The nonces from `first` on, one apart.
export function* counting(first) {
  for (let k = first; ; k += 1n) yield k;
}

// `k` each time.
export function* repeating(k) {
  for (;;) yield k;
}
