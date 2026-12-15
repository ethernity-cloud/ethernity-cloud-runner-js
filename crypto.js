import jsSHA256 from 'js-sha256';

// The SHA-256 of the UTF-8 bytes of `value`, as lower-case hex.
export const sha256 = (value, asHex = false) => {
  const buffer = new TextEncoder().encode(value);
  const sha = jsSHA256.sha256(buffer);
  if (asHex) {
    return sha.toString('hex');
  }
  return sha.toString();
};
