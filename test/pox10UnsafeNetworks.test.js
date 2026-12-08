// The -unsafe networks of the PoX 1.0 testnet networks: ('BLOXBERG',
// 'TESTNET_POX10_UNSAFE') and ('POLYGON', 'AMOY_POX10_UNSAFE'). Each has the
// descriptor of its PoX 1.0 testnet network (chain, PoX, token, V1 image
// registry) and runs its own two trustedzones, which run without a CAS and
// sign their certificate themselves from their measurement, and no other;
// those run on no other network. The runner reads such a certificate from the
// V1 registry as it reads any other and seals a task's artefacts for its key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodeCrypto from 'node:crypto';
import elliptic from 'elliptic';
import jsrsasign from 'jsrsasign';
import EthernityCloudRunner from '../runner.js';
import {
  ECAddress,
  ECNetwork,
  ECNetworkConfig,
  ECPox10TestnetConfig,
  ECRunner,
  baseNetworkType,
  pox10NetworkOf,
  pox10ZoneNetwork,
  resolveNetworkConfig,
  trustedZonesOf
} from '../enums.js';
import { encryptWithCertificate } from '../crypto.js';
import { isInitialized } from '../ipfs.js';
import BloxbergProtocolContract from '../contract/operation/bloxbergProtocolContract.js';
import PolygonProtocolContract from '../contract/operation/polygonProtocolContract.js';
import ImageRegistryContract from '../contract/operation/imageRegistryContract.js';

const BLOXBERG_POX10 = '0x69A7bEB5Da2d3dA711d52E491D71e51296b08745';
const BLOXBERG_POX10_REGISTRY = '0x7dBC1b591cc3b7136D863bc7430C6Db50E929665';
const BLOXBERG_TESTNET = '0x02882F03097fE8cD31afbdFbB5D72a498B41112c';
const AMOY_TOKEN = '0x9927809B61122B2af3f3b3A3303875e0687b8eE3';
const AMOY_POX20 = '0xd1182deA61CDa785C320cdBE5888EaC4178cAAF2';
const AMOY_POX10 = '0x9Aad82557c84c11C4031382d8Bf2cacF8f256a02';
const AMOY_POX10_REGISTRY = '0xa2EE2a9118d0011AF05a6196c862D37d8c29F8eC';

const BLOXBERG_UNSAFE_ZONES = ['etny-pynithy-testnet-pox10-unsafe', 'etny-nodenithy-testnet-pox10-unsafe'];
const AMOY_UNSAFE_ZONES = ['ecld-pynithy-amoy-pox10-unsafe', 'ecld-nodenithy-amoy-pox10-unsafe'];

// The certificate the V1 image registry 0x7dBC1b59... of the bloxberg testnet
// answers for etny-nodenithy-testnet-pox10-unsafe (image
// QmTMVCJLqPd9CXpr5fpjAfDV8YdSXwuTcSCNeJ4dhd7icv, registered 2026-12-08):
// self-signed, a P-384 key, its MRENCLAVE in the extension 1.3.6.1.4.1.99999.1.
const REGISTERED_UNSAFE_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIB3zCCAWagAwIBAgICemkwCgYIKoZIzj0EAwIwMTEvMC0GA1UEAwwmVHJ1c3Rl
ZFpvbmUgRW5jbGF2ZSBbVEVTVE5FVC1JTlNFQ1VSRV0wHhcNMjUwMTAxMDAwMDAw
WhcNMzUwMTAxMDAwMDAwWjAxMS8wLQYDVQQDDCZUcnVzdGVkWm9uZSBFbmNsYXZl
IFtURVNUTkVULUlOU0VDVVJFXTB2MBAGByqGSM49AgEGBSuBBAAiA2IABIFiBFq/
kAy/WR6rmG91Ed7PmUR2SbfqJUNEM1I1cMXsfuv7ILVa80UKVppFHPg2HAv3lBjK
zKDO+3wDxc06//EcSyDpDwReWLGL3YwZ13qJcR9kqYHIwAwuiRqnkHQNRKNRME8w
TQYJKwYBBAGGjR8BBEAxODU1MjgzODhiM2YwNDAyYTU2NjI3ZDcxOGQ1YzQ5N2Y2
OGMxZDI4MjNhNmQ3ZDRiNDJkM2ZlZmFlMjhlYTMzMAoGCCqGSM49BAMCA2cAMGQC
MFagkDqvxJes1zvdQ7mNjgrEOblG8PPAtir5GFP35vGbcEHu+EQD57TU5eZQ3+Qf
RgIwRF9gty2tjyREsTnv8/b8lExL919VuLN+UfPuO5q3PZJE/QEel6Am+wrMP8jA
EKB5
-----END CERTIFICATE-----`;
const REGISTERED_MRENCLAVE = '185528388b3f0402a56627d718d5c497f68c1d2823a6d7d4b42d3fefae28ea33';
const MRENCLAVE_EXTENSION = '1.3.6.1.4.1.99999.1';

// eslint-disable-next-line new-cap
const curve = new elliptic.ec('p384');

// A provider that answers the chain id and nothing else.
const providerOn = (chainId) => ({ getNetwork: async () => ({ chainId: BigInt(chainId) }) });

// A runner on `address` whose wallet is on `chainId`, its network resolved as
// a run resolves it, its events discarded.
const runnerOn = async (address, chainId) => {
  const runner = new EthernityCloudRunner(address, { provider: providerOn(chainId) });
  runner.dispatchECEvent = () => {};
  await runner.resolveNetworkContext();
  return runner;
};

const bloxbergUnsafe = async () => {
  const runner = await runnerOn(BLOXBERG_POX10, 8995);
  await runner.setNetwork('BLOXBERG', 'TESTNET_POX10_UNSAFE');
  return runner;
};

const amoyUnsafe = async () => {
  const runner = await runnerOn(AMOY_TOKEN, 80002);
  await runner.setNetwork('POLYGON', 'AMOY_POX10_UNSAFE');
  return runner;
};

// A certificate of the form an -unsafe trustedzone registers, over a P-384
// key the test holds: self-signed, SHA256withECDSA, the measurement in the
// extension 1.3.6.1.4.1.99999.1.
const selfSignedZone = (mrenclave) => {
  const kp = jsrsasign.KEYUTIL.generateKeypair('EC', 'secp384r1');
  const certificate = new jsrsasign.KJUR.asn1.x509.Certificate({
    version: 3,
    serial: { int: 31337 },
    issuer: { str: '/CN=TrustedZone Enclave [TESTNET-INSECURE]' },
    subject: { str: '/CN=TrustedZone Enclave [TESTNET-INSECURE]' },
    notbefore: '250101000000Z',
    notafter: '350101000000Z',
    sbjpubkey: kp.pubKeyObj,
    ext: [{ extname: MRENCLAVE_EXTENSION, extn: Buffer.from(mrenclave).toString('hex') }],
    sigalg: 'SHA256withECDSA',
    cakey: kp.prvKeyObj
  }).getPEM();
  return { privateKeyHex: kp.prvKeyObj.prvKeyHex, certificate };
};

// The measurement the certificate carries in 1.3.6.1.4.1.99999.1, as text:
// the content of the OCTET STRING that follows the extension's OID.
const mrenclaveOf = (certificate) => {
  const x509 = new jsrsasign.X509();
  x509.readCertPEM(certificate);
  assert.ok(x509.getExtInfo(MRENCLAVE_EXTENSION), `no extension ${MRENCLAVE_EXTENSION}`);
  const oid = new jsrsasign.KJUR.asn1.DERObjectIdentifier({ oid: MRENCLAVE_EXTENSION }).tohex();
  const value = jsrsasign.ASN1HEX.getNextSiblingIdx(x509.hex, x509.hex.indexOf(oid));
  return Buffer.from(jsrsasign.ASN1HEX.getV(x509.hex, value), 'hex').toString('latin1');
};

// The trustedzone's opening of an envelope (etny-nodenithy etny_crypto.js
// decrypt_ecc): the ephemeral point times the enclave's scalar, the AES-256
// key the SHA-256 of the shared point's decimal x and y, AES-256-GCM.
const openEnvelope = (envelope, privateKeyHex) => {
  const { ciphertext, nonce, authTag, x, y } = JSON.parse(Buffer.from(envelope, 'base64').toString('utf8'));
  const ephemeral = curve.keyFromPublic({ x, y }, 'hex');
  const shared = ephemeral.getPublic().mul(curve.keyFromPrivate(privateKeyHex, 'hex').getPrivate());
  const key = nodeCrypto.createHash('sha256').update(shared.getX().toString() + shared.getY().toString()).digest();
  const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'hex'));
  decipher.setAuthTag(Buffer.from(authTag, 'hex'));
  return decipher.update(ciphertext, 'hex', 'utf8') + decipher.final('utf8');
};

// An image registry that answers the enclave details: `certificates` by
// trustedzone name, the securelock's image and compose for any name.
const registryAnswering = (certificates) => ({
  getLatestTrustedZoneImageCertPublicKey: async (name, version) => {
    assert.equal(version, 'v3');
    if (!(name in certificates)) throw new Error(`no trustedzone ${name}`);
    return ['QmTrustedzoneTree', certificates[name], 'QmTrustedzoneCompose'];
  },
  getLatestImageVersionPublicKey: async (name, version) => {
    assert.equal(version, 'v3');
    return [`Qm${name}`, '', `Qm${name}Compose`];
  }
});

test('the names of the two -unsafe networks and their trustedzones', () => {
  assert.equal(ECNetwork.BLOXBERG.TESTNET_POX10_UNSAFE, 'Bloxberg TESTNET_POX10_UNSAFE');
  assert.equal(ECNetwork.POLYGON.AMOY_POX10_UNSAFE, 'Polygon AMOY_POX10_UNSAFE');
  assert.deepEqual(trustedZonesOf('BLOXBERG', 'TESTNET_POX10_UNSAFE'), BLOXBERG_UNSAFE_ZONES);
  assert.deepEqual(trustedZonesOf('POLYGON', 'AMOY_POX10_UNSAFE'), AMOY_UNSAFE_ZONES);
  assert.equal(ECRunner.BLOXBERG.PYNITHY_RUNNER_TESTNET_POX10_UNSAFE, 'etny-pynithy-testnet-pox10-unsafe');
  assert.equal(ECRunner.POLYGON.NODENITHY_RUNNER_AMOY_POX10_UNSAFE, 'ecld-nodenithy-amoy-pox10-unsafe');
  // Each trustedzone names its network and type; the PoX 1.0 ones keep theirs.
  for (const zone of BLOXBERG_UNSAFE_ZONES) {
    assert.deepEqual(pox10ZoneNetwork(zone), { key: 'BLOXBERG', type: 'TESTNET_POX10_UNSAFE' }, zone);
    assert.equal(pox10NetworkOf(zone), 'BLOXBERG', zone);
  }
  for (const zone of AMOY_UNSAFE_ZONES) {
    assert.deepEqual(pox10ZoneNetwork(zone), { key: 'POLYGON', type: 'AMOY_POX10_UNSAFE' }, zone);
    assert.equal(pox10NetworkOf(zone), 'POLYGON', zone);
  }
  assert.deepEqual(pox10ZoneNetwork('etny-nodenithy-testnet-pox10'), { key: 'BLOXBERG', type: 'TESTNET_POX10' });
  assert.deepEqual(pox10ZoneNetwork('ecld-pynithy-amoy-pox10'), { key: 'POLYGON', type: 'AMOY_POX10' });
  for (const other of ['etny-pynithy-testnet-unsafe', 'ecld-pynithy-amoy-unsafe', 'etny-pynithy', 'etny-pynithy-testnet-pox10-unsafe-x', '']) {
    assert.equal(pox10ZoneNetwork(other), undefined, other);
  }
  // No other ECRunner key and no other type carries them.
  assert.equal(ECRunner.POLYGON.PYNITHY_RUNNER_TESTNET_POX10_UNSAFE, undefined);
  assert.equal(ECRunner.BLOXBERG.PYNITHY_RUNNER_AMOY_POX10_UNSAFE, undefined);
  assert.equal(baseNetworkType('TESTNET_POX10_UNSAFE'), 'TESTNET_POX10');
  assert.equal(baseNetworkType('AMOY_POX10_UNSAFE'), 'AMOY_POX10');
  assert.equal(baseNetworkType('TESTNET_UNSAFE'), 'TESTNET');
  assert.equal(baseNetworkType('MAINNET'), 'MAINNET');
  assert.equal(baseNetworkType(undefined), undefined);
});

test('an -unsafe type resolves to the descriptor of its PoX 1.0 testnet network, on the token that pays for it alone', () => {
  assert.equal(resolveNetworkConfig(BLOXBERG_POX10, 8995, 'TESTNET_POX10_UNSAFE'), ECPox10TestnetConfig.BLOXBERG);
  assert.equal(resolveNetworkConfig(BLOXBERG_POX10, undefined, 'TESTNET_POX10_UNSAFE'), ECPox10TestnetConfig.BLOXBERG);
  assert.equal(resolveNetworkConfig(AMOY_TOKEN, 80002, 'AMOY_POX10_UNSAFE'), ECPox10TestnetConfig.POLYGON);
  assert.equal(resolveNetworkConfig(AMOY_TOKEN, undefined, 'AMOY_POX10_UNSAFE'), ECPox10TestnetConfig.POLYGON);
  assert.equal(resolveNetworkConfig(AMOY_TOKEN, 80002, 'TESTNET_POX10_UNSAFE'), undefined);
  assert.equal(resolveNetworkConfig(BLOXBERG_TESTNET, 8995, 'TESTNET_POX10_UNSAFE'), undefined);
  assert.equal(resolveNetworkConfig(ECAddress.BLOXBERG.MAINNET_ADDRESS, 8995, 'TESTNET_POX10_UNSAFE'), undefined);
  assert.equal(resolveNetworkConfig(BLOXBERG_POX10, 8995, 'AMOY_POX10_UNSAFE'), undefined);
  // The PoX 2.0 -unsafe type of the Amoy token stays on the PoX 2.0 network.
  assert.equal(resolveNetworkConfig(AMOY_TOKEN, 80002, 'TESTNET_UNSAFE'), ECNetworkConfig[AMOY_TOKEN]);
});

test('setNetwork(BLOXBERG, TESTNET_POX10_UNSAFE) keeps the bloxberg PoX 1.0 runner on its PoX and V1 registry, with the -unsafe trustedzone', async () => {
  const runner = await runnerOn(BLOXBERG_POX10, 8995);
  const protocol = runner.protocolContract;
  await runner.setNetwork('BLOXBERG', 'TESTNET_POX10_UNSAFE');
  assert.equal(runner.networkConfig, ECPox10TestnetConfig.BLOXBERG);
  assert.equal(runner.protocolContract, protocol);
  assert.ok(runner.protocolContract instanceof BloxbergProtocolContract);
  assert.equal(runner.protocolContract.getContract().target, BLOXBERG_POX10);
  assert.equal(runner.tokenContract.contractAddress(), BLOXBERG_POX10);
  assert.equal(runner.isUnsafe(), true);
  assert.equal(runner.isMainnet(), false);
  assert.equal(runner.network, 'bloxberg_TESTNET_POX10_UNSAFE');
  assert.equal(runner.resolveTrustedZoneImage(), 'etny-pynithy-testnet-pox10-unsafe');
  runner.getEnclaveDetails = async () => true;
  await runner.initializeImageRegistry('a-securelock-unsafe');
  assert.equal(runner.imageRegistryContract.getContract().target, BLOXBERG_POX10_REGISTRY);
  // The network resolution of a run keeps it there.
  await runner.resolveNetworkContext();
  assert.equal(runner.networkConfig, ECPox10TestnetConfig.BLOXBERG);
  assert.equal(runner.isUnsafe(), true);
  // The request takes its escrow in the same call, as on the PoX 1.0 network.
  runner.resources = { taskPrice: 3, duration: 1, validators: 1 };
  runner.tokenContract.checkAndSetAllowance = async () => assert.fail('approved');
  await runner.checkAllowance();
  // The PoX 1.0 name puts the trustedzones back.
  await runner.setNetwork('BLOXBERG', 'TESTNET_POX10');
  assert.equal(runner.isUnsafe(), false);
  assert.equal(runner.resolveTrustedZoneImage(), 'etny-pynithy-testnet-pox10');
  assert.equal(runner.protocolContract, protocol);
});

test('setNetwork(POLYGON, AMOY_POX10_UNSAFE) puts the Amoy runner on the PoX 1.0 contracts, and the PoX 2.0 names put it back', async () => {
  const runner = await amoyUnsafe();
  assert.equal(runner.networkConfig, ECPox10TestnetConfig.POLYGON);
  assert.ok(runner.protocolContract instanceof PolygonProtocolContract);
  assert.equal(runner.protocolContract.getContract().target, AMOY_POX10);
  assert.equal(runner.tokenContract.contractAddress(), AMOY_TOKEN);
  assert.equal(runner.isUnsafe(), true);
  assert.equal(runner.resolveTrustedZoneImage(), 'ecld-pynithy-amoy-pox10-unsafe');
  runner.getEnclaveDetails = async () => true;
  await runner.initializeImageRegistry('a-securelock-unsafe');
  assert.equal(runner.imageRegistryContract.getContract().target, AMOY_POX10_REGISTRY);
  await runner.resolveNetworkContext();
  assert.equal(runner.networkConfig, ECPox10TestnetConfig.POLYGON);
  // The PoX pulls the escrow: the approval names the PoX 1.0 contract.
  const approvals = [];
  runner.resources = { taskPrice: 5, duration: 1, validators: 1 };
  runner.tokenContract.checkAndSetAllowance = async (protocol, escrow) => { approvals.push([protocol, escrow]); return true; };
  await runner.checkAllowance();
  assert.deepEqual(approvals, [[AMOY_POX10, '5']]);
  for (const [type, zone, descriptor, pox] of [
    ['AMOY_POX10', 'ecld-pynithy-amoy-pox10', ECPox10TestnetConfig.POLYGON, AMOY_POX10],
    ['TESTNET_UNSAFE', 'ecld-pynithy-amoy-unsafe', ECNetworkConfig[AMOY_TOKEN], AMOY_POX20],
    ['TESTNET', 'ecld-pynithy-amoy', ECNetworkConfig[AMOY_TOKEN], AMOY_POX20],
    ['AMOY_POX10_UNSAFE', 'ecld-pynithy-amoy-pox10-unsafe', ECPox10TestnetConfig.POLYGON, AMOY_POX10]
  ]) {
    await runner.setNetwork('POLYGON', type);
    assert.equal(runner.networkConfig, descriptor, type);
    assert.equal(runner.protocolContract.getContract().target, pox, type);
    assert.equal(runner.resolveTrustedZoneImage(), zone, type);
    assert.equal(runner.isUnsafe(), type.endsWith('_UNSAFE'), type);
  }
});

test('the -unsafe names are refused on a runner whose token pays for neither, on another chain and on the other key', async () => {
  const testnet = await runnerOn(BLOXBERG_TESTNET, 8995);
  await assert.rejects(testnet.setNetwork('BLOXBERG', 'TESTNET_POX10_UNSAFE'), {
    message: `setNetwork: BLOXBERG TESTNET_POX10_UNSAFE is paid with the token ${BLOXBERG_POX10}: construct the runner with that address`
  });
  assert.equal(testnet.networkConfig, ECNetworkConfig[BLOXBERG_TESTNET]);
  assert.equal(testnet.isUnsafe(), false);
  const mainnet = await runnerOn(ECAddress.BLOXBERG.MAINNET_ADDRESS, 8995);
  await assert.rejects(mainnet.setNetwork('BLOXBERG', 'TESTNET_POX10_UNSAFE'), {
    message: "setNetwork: BLOXBERG TESTNET_POX10_UNSAFE is not on the chain of this runner's address (BLOXBERG MAINNET)"
  });
  const bloxberg = await runnerOn(BLOXBERG_POX10, 8995);
  await assert.rejects(bloxberg.setNetwork('POLYGON', 'AMOY_POX10_UNSAFE'), {
    message: "setNetwork: POLYGON AMOY_POX10_UNSAFE is not on the chain of this runner's address (BLOXBERG TESTNET_POX10)"
  });
  await assert.rejects(bloxberg.setNetwork('BLOXBERG', 'AMOY_POX10_UNSAFE'), {
    message: 'setNetwork: BLOXBERG AMOY_POX10_UNSAFE is not a network this runner knows'
  });
  // The PoX 2.0 -unsafe name is the PoX 2.0 network's, not the copy's.
  await assert.rejects(bloxberg.setNetwork('BLOXBERG', 'TESTNET_UNSAFE'), {
    message: "setNetwork: BLOXBERG TESTNET_UNSAFE is not the network of this runner's address (BLOXBERG TESTNET_POX10)"
  });
  const amoy = await runnerOn(AMOY_TOKEN, 80002);
  await assert.rejects(amoy.setNetwork('POLYGON', 'TESTNET_POX10_UNSAFE'), {
    message: 'setNetwork: POLYGON TESTNET_POX10_UNSAFE is not a network this runner knows'
  });
  const polygon = await runnerOn(ECAddress.POLYGON.MAINNET_ADDRESS, 137);
  await assert.rejects(polygon.setNetwork('POLYGON', 'AMOY_POX10_UNSAFE'), {
    message: "setNetwork: POLYGON AMOY_POX10_UNSAFE is not on the chain of this runner's address (POLYGON MAINNET)"
  });
});

test('an -unsafe PoX 1.0 network runs its two trustedzones and no other', async () => {
  for (const [runner, label, zones] of [
    [await bloxbergUnsafe(), 'BLOXBERG TESTNET_POX10_UNSAFE', BLOXBERG_UNSAFE_ZONES],
    [await amoyUnsafe(), 'POLYGON AMOY_POX10_UNSAFE', AMOY_UNSAFE_ZONES]
  ]) {
    for (const zone of [null, ...zones]) {
      assert.doesNotThrow(() => runner.selectTrustedZone(zone), `${label} ${zone}`);
    }
    for (const zone of [
      'etny-pynithy-testnet-pox10', 'ecld-nodenithy-amoy-pox10', 'etny-pynithy-testnet-unsafe',
      'ecld-pynithy-amoy-unsafe', 'etny-pynithy-testnet', 'ecld-pynithy',
      ...BLOXBERG_UNSAFE_ZONES, ...AMOY_UNSAFE_ZONES
    ].filter((zone) => !zones.includes(zone))) {
      assert.throws(() => runner.selectTrustedZone(zone), {
        message: `${label} runs only its PoX 1.0 trustedzones (${zones[0]}, ${zones[1]}), and ${zone} is not one of them`
      }, `${label} ${zone}`);
    }
  }
  // The PoX 1.0 networks refuse the trustedzones of their -unsafe networks.
  const bloxberg = await runnerOn(BLOXBERG_POX10, 8995);
  for (const zone of BLOXBERG_UNSAFE_ZONES) {
    assert.throws(() => bloxberg.selectTrustedZone(zone), {
      message: `BLOXBERG TESTNET_POX10 runs only its PoX 1.0 trustedzones (etny-pynithy-testnet-pox10, etny-nodenithy-testnet-pox10), and ${zone} is not one of them`
    });
  }
  const amoy = await amoyUnsafe();
  await amoy.setNetwork('POLYGON', 'AMOY_POX10');
  for (const zone of AMOY_UNSAFE_ZONES) {
    assert.throws(() => amoy.selectTrustedZone(zone), {
      message: `POLYGON AMOY_POX10 runs only its PoX 1.0 trustedzones (ecld-pynithy-amoy-pox10, ecld-nodenithy-amoy-pox10), and ${zone} is not one of them`
    });
  }
});

test('an -unsafe PoX 1.0 trustedzone runs on no other network: the run is refused with the way to name its network', async () => {
  const runners = [
    await runnerOn(BLOXBERG_TESTNET, 8995),
    await runnerOn(ECAddress.BLOXBERG.MAINNET_ADDRESS, 8995),
    await runnerOn(AMOY_TOKEN, 80002),
    await runnerOn(ECAddress.POLYGON.MAINNET_ADDRESS, 137)
  ];
  const testnetUnsafe = await runnerOn(BLOXBERG_TESTNET, 8995);
  await testnetUnsafe.setNetwork('BLOXBERG', 'TESTNET_UNSAFE');
  const amoyTestnetUnsafe = await runnerOn(AMOY_TOKEN, 80002);
  await amoyTestnetUnsafe.setNetwork('POLYGON', 'TESTNET_UNSAFE');
  for (const runner of [...runners, testnetUnsafe, amoyTestnetUnsafe]) {
    for (const zone of BLOXBERG_UNSAFE_ZONES) {
      assert.throws(() => runner.selectTrustedZone(zone), {
        message: `${zone} is a trustedzone of the PoX 1.0 network BLOXBERG TESTNET_POX10_UNSAFE: construct the runner with that network's token ${BLOXBERG_POX10} and name the network with setNetwork('BLOXBERG', 'TESTNET_POX10_UNSAFE')`
      });
    }
    for (const zone of AMOY_UNSAFE_ZONES) {
      assert.throws(() => runner.selectTrustedZone(zone), {
        message: `${zone} is a trustedzone of the PoX 1.0 network POLYGON AMOY_POX10_UNSAFE: construct the runner with that network's token ${AMOY_TOKEN} and name the network with setNetwork('POLYGON', 'AMOY_POX10_UNSAFE')`
      });
    }
  }
  // The PoX 2.0 -unsafe networks keep their own trustedzones.
  assert.doesNotThrow(() => testnetUnsafe.selectTrustedZone('etny-nodenithy-testnet-unsafe'));
  assert.doesNotThrow(() => amoyTestnetUnsafe.selectTrustedZone('ecld-nodenithy-amoy-unsafe'));
});

test('neither -unsafe PoX 1.0 network has an intake route, and neither takes a V2 request', async () => {
  assert.equal(isInitialized(), false);
  const terms = { maxPricePerCuHourWei: 1n, maxGflops: 0n, relaysPerHour: 1n, gasLevel: 1n, escrowWei: 1n };
  for (const [runner, label] of [[await bloxbergUnsafe(), 'BLOXBERG TESTNET_POX10'], [await amoyUnsafe(), 'POLYGON AMOY_POX10']]) {
    assert.throws(() => runner.initializeDefaultStorage(), (e) => {
      assert.match(e.message, new RegExp(`^${label} has no payload intake route: configure the storage before submitting a task`));
      return true;
    });
    assert.throws(() => runner.selectRequestTerms(terms), {
      message: `options.v2: ${label} is a PoX 1.0 network, whose PoX takes no V2 request`
    });
  }
  assert.equal(isInitialized(), false);
});

test('the certificate a registered -unsafe trustedzone signed itself: P-384, its MRENCLAVE in 1.3.6.1.4.1.99999.1, and a key the runner seals for', async () => {
  const x509 = new jsrsasign.X509();
  x509.readCertPEM(REGISTERED_UNSAFE_CERTIFICATE);
  assert.equal(x509.getIssuerString(), x509.getSubjectString());
  assert.equal(x509.getSubjectString(), '/CN=TrustedZone Enclave [TESTNET-INSECURE]');
  assert.equal(x509.getPublicKey().curveName, 'secp384r1');
  assert.equal(x509.getSignatureAlgorithmField(), 'SHA256withECDSA');
  assert.equal(mrenclaveOf(REGISTERED_UNSAFE_CERTIFICATE), REGISTERED_MRENCLAVE);
  // Self-signed: the certificate's own key verifies its signature.
  assert.equal(x509.verifySignature(x509.getPublicKey()), true);
  const envelope = await encryptWithCertificate('challenge', REGISTERED_UNSAFE_CERTIFICATE);
  const members = JSON.parse(Buffer.from(envelope, 'base64').toString('utf8'));
  assert.deepEqual(Object.keys(members).sort(), ['authTag', 'ciphertext', 'nonce', 'x', 'y']);
  assert.equal(curve.keyFromPublic({ x: members.x, y: members.y }, 'hex').validate().result, true);
});

test('on an -unsafe PoX 1.0 network the runner reads the -unsafe trustedzone\'s self-signed certificate and seals the task for its key', async () => {
  for (const [make, zones] of [[bloxbergUnsafe, BLOXBERG_UNSAFE_ZONES], [amoyUnsafe, AMOY_UNSAFE_ZONES]]) {
    for (const zone of zones) {
      const runner = await make();
      const enclave = selfSignedZone(REGISTERED_MRENCLAVE);
      runner.selectTrustedZone(zone);
      runner.secureLockEnclave = 'a-securelock-unsafe';
      runner.imageRegistryContract = new ImageRegistryContract(
        runner.networkAddress, zone, runner.walletContext, runner.networkConfig.imageRegistry.PYNITHY);
      runner.imageRegistryContract.contract = registryAnswering({ [zone]: enclave.certificate });
      assert.equal(await runner.getEnclaveDetails(), true, zone);
      assert.equal(runner.enclavePublicKey, enclave.certificate, zone);
      assert.equal(runner.enclaveDetailsTrustedZone, zone, zone);
      assert.equal(runner.enclaveImageIPFSHash, 'Qma-securelock-unsafe', zone);
      assert.equal(runner.trustedZoneCertificate(runner.networkConfig, zone), enclave.certificate, zone);
      assert.equal(mrenclaveOf(runner.enclavePublicKey), REGISTERED_MRENCLAVE, zone);
      // The envelope opens with the key of the self-signed certificate alone.
      const envelope = await encryptWithCertificate('the task', runner.enclavePublicKey);
      assert.equal(openEnvelope(envelope, enclave.privateKeyHex), 'the task', zone);
      assert.throws(() => openEnvelope(envelope, selfSignedZone(REGISTERED_MRENCLAVE).privateKeyHex), zone);
    }
  }
});
