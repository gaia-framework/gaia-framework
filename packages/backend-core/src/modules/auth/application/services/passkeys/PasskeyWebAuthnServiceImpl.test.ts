import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { PasskeyWebAuthnServiceImpl } from './PasskeyWebAuthnServiceImpl.js';

describe('PasskeyWebAuthnServiceImpl', () => {
  it('verifies a DER-encoded ES256 assertion from a synced passkey', async () => {
    const origin = 'https://gaia.example';
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('auth.webauthn.rpId').returns('gaia.example');
    config.getOptionalStringArray.withArgs('auth.webauthn.origins').returns([origin]);
    const service = new PasskeyWebAuthnServiceImpl(config);

    // Synthetic credential and signed assertion for gaia.example, using a DER-encoded P-256 signature.
    const id = Buffer.from('test-credential').toString('base64url');
    const challenge = Buffer.from('local-regression-test-challenge').toString('base64url');
    const clientData = JSON.stringify({ type: 'webauthn.get', challenge, origin });
    const result = await service.verifyAuthenticationResponse({
      expectedChallenge: challenge,
      credential: {
        id,
        counter: 0,
        publicKey:
          'pQECAyYgASFYIF_CtuqbU1LIk3nGffik6QdESjij6sBlMImC-LbjzwHiIlggH6kD34w_wJnchoFAzWKElaRzKr9pmsKRYY9sXNGniRg',
      },
      response: {
        id,
        rawId: id,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          clientDataJSON: Buffer.from(clientData).toString('base64url'),
          authenticatorData: 'FzTgO6s5MlxeZMSF7xp50UZtSEuKNsFRyjBacssoCI0dAAAAAQ',
          signature:
            'MEQCIElT_XI97nMGe0qHlzq3byN6Yp0EGWyAnwzgeMiL9h4iAiA8AuSUlbQzGP5q5mhW_0RMIQvWBpMJfndmgSW923Nmkg',
        },
      },
    });
    expect(result).to.deep.equal({
      credentialId: id,
      newCounter: 1,
      deviceType: 'multiDevice',
      backedUp: true,
    });
  });
});
