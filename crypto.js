import { Buffer } from 'buffer';
import jsSHA256 from 'js-sha256';
import jsrsasign from 'jsrsasign';
import { decrypt as ethSigUtilDecrypt } from '@metamask/eth-sig-util';
import ascii from './ascii.js';

export const sha256 = (value, asHex = false) => {
  const buffer = new TextEncoder().encode(value);
  const sha = jsSHA256.sha256(buffer);
  if (asHex) {
    return sha.toString('hex');
  }
  return sha.toString();
};

// Whether `signatureHex` (ECDSA, SHA-256, DER) over the string `message` was
// made with the key of the certificate `certificate` carries: the signatures a
// trustedzone makes with its certificate key, its session's task wallet
// attestation among them.
export const verifyCertificateSignature = (certificate, message, signatureHex) => {
  try {
    const c = new jsrsasign.X509();
    c.readCertPEM(certificate);
    const signature = new jsrsasign.KJUR.crypto.Signature({ alg: 'SHA256withECDSA' });
    signature.init(c.getPublicKey());
    signature.updateString(message);
    return signature.verify(signatureHex.startsWith('0x') ? signatureHex.slice(2) : signatureHex);
  } catch (e) {
    return false;
  }
};

// Decrypts an enclave result (x25519-xsalsa20-poly1305 / NaCl box).
//   encryptedMessage - hex string: ephemPublicKey(32) | nonce(24) | ciphertext
//   account          - wallet address (used for the MetaMask eth_decrypt path)
//   privateKey       - optional raw private key ('0x...'); when provided we
//                      decrypt locally with @metamask/eth-sig-util (the exact
//                      reference implementation MetaMask's eth_decrypt uses), so
//                      Web3Auth / raw-key / WalletConnect wallets work without
//                      window.ethereum. Falls back to eth_decrypt otherwise.
export const decryptWithPrivateKey = async (encryptedMessage, account, privateKey = null) => {
  try {
    const data = Buffer.from(encryptedMessage, 'hex');

    const structuredData = {
      version: 'x25519-xsalsa20-poly1305',
      ephemPublicKey: data.slice(0, 32).toString('base64'),
      nonce: data.slice(32, 56).toString('base64'),
      ciphertext: data.slice(56).toString('base64')
    };

    if (privateKey) {
      const pkHex = privateKey.startsWith('0x') ? privateKey.slice(2) : privateKey;
      const decryptedMessage = ethSigUtilDecrypt({ encryptedData: structuredData, privateKey: pkHex });
      const decodedMessage = ascii.decode(decryptedMessage).toString();
      return { success: true, data: decodedMessage };
    }

    const ct = `0x${Buffer.from(JSON.stringify(structuredData), 'utf8').toString('hex')}`;
    const decryptedMessage = await window.ethereum.request({ method: 'eth_decrypt', params: [ct, account] });
    const decodedMessage = ascii.decode(decryptedMessage).toString();
    return { success: true, data: decodedMessage };
  } catch (error) {
    console.log(error.message);
    return { success: false };
  }
};
