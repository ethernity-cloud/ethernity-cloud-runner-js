import jsSHA256 from 'js-sha256';

// The SHA-256 of the UTF-8 bytes of `value`, as lower-case hex.
export const sha256 = (value) => jsSHA256.sha256(new TextEncoder().encode(value));
