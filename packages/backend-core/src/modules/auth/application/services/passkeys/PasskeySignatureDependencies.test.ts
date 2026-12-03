import { generateKeyPairSync, sign } from 'node:crypto';
import { expect } from 'chai';
import { cose, isoCrypto } from '@simplewebauthn/server/helpers';

describe('Passkey signature dependencies', () => {
  it('verifies ES256 DER signatures and rejects changed data with the installed verifier', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const publicJwk = publicKey.export({ format: 'jwk' });
    if (!publicJwk.x || !publicJwk.y) throw new Error('P-256 public key coordinates are missing');
    const cosePublicKey: cose.COSEPublicKeyEC2 = new Map();
    cosePublicKey.set(cose.COSEKEYS.kty, cose.COSEKTY.EC2);
    cosePublicKey.set(cose.COSEKEYS.alg, cose.COSEALG.ES256);
    cosePublicKey.set(cose.COSEKEYS.crv, cose.COSECRV.P256);
    cosePublicKey.set(cose.COSEKEYS.x, new Uint8Array(Buffer.from(publicJwk.x, 'base64url')));
    cosePublicKey.set(cose.COSEKEYS.y, new Uint8Array(Buffer.from(publicJwk.y, 'base64url')));

    const data = new TextEncoder().encode('GAIA passkey dependency regression');
    // DER decoding must share the schema registered by the installed ECC package.
    const signature = new Uint8Array(sign('sha256', data, { key: privateKey, dsaEncoding: 'der' }));
    expect(await isoCrypto.verify({ cosePublicKey, signature, data })).to.equal(true);

    const changedData = data.slice();
    changedData[0] ^= 1;
    expect(await isoCrypto.verify({ cosePublicKey, signature, data: changedData })).to.equal(false);
  });
});
