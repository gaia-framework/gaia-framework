import { expect } from 'chai';
import { OAuth2Client, type LoginTicket } from 'google-auth-library';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { GoogleIdentityGatewayImpl } from './GoogleIdentityGatewayImpl.js';

describe('GoogleIdentityGatewayImpl', () => {
  const clientId = '123456789-test.apps.googleusercontent.com';
  let sandbox: sinon.SinonSandbox;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let verifyIdToken: sinon.SinonStub;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('auth.providers.google.clientId').returns(clientId);
    config.getStringArray.withArgs('auth.providers.google.allowedHostedDomains').returns([]);
    verifyIdToken = sandbox.stub(OAuth2Client.prototype, 'verifyIdToken');
  });

  afterEach(() => sandbox.restore());

  const ticket = (payload: Record<string, unknown>): LoginTicket => ({
    getPayload: () => payload,
  }) as unknown as LoginTicket;

  const expectRejected = async (promise: Promise<unknown>, message: string): Promise<void> => {
    try {
      await promise;
      expect.fail('Expected promise to reject');
    } catch (error) {
      expect(error).to.be.instanceOf(Error);
      expect((error as Error).message).to.include(message);
    }
  };

  it('validates and normalizes a Gmail identity', async () => {
    verifyIdToken.resolves(ticket({
      iss: 'https://accounts.google.com',
      aud: clientId,
      sub: 'google-subject',
      email: 'Person@Gmail.com',
      email_verified: true,
      nonce: 'expected-nonce',
      name: ' Example Person ',
    }));

    const identity = await new GoogleIdentityGatewayImpl(config).verifyCredential('credential', 'expected-nonce');

    expect(identity).to.deep.equal({
      subject: 'google-subject',
      email: 'person@gmail.com',
      name: 'Example Person',
      hostedDomain: undefined,
      recoveryEmailAuthoritative: true,
    });
    expect(verifyIdToken.calledWith({ idToken: 'credential', audience: clientId })).to.equal(true);
  });

  it('rejects nonce, issuer, audience, and unverified-email mismatches', async () => {
    const gateway = new GoogleIdentityGatewayImpl(config);
    for (const payload of [
      { iss: 'https://accounts.google.com', aud: clientId, sub: 'sub', email: 'a@example.com', email_verified: true, nonce: 'wrong' },
      { iss: 'https://issuer.example', aud: clientId, sub: 'sub', email: 'a@example.com', email_verified: true, nonce: 'nonce' },
      { iss: 'https://accounts.google.com', aud: 'other-client', sub: 'sub', email: 'a@example.com', email_verified: true, nonce: 'nonce' },
      { iss: 'https://accounts.google.com', aud: clientId, sub: 'sub', email: 'a@example.com', email_verified: false, nonce: 'nonce' },
    ]) {
      verifyIdToken.resetBehavior();
      verifyIdToken.resolves(ticket(payload));
      await expectRejected(gateway.verifyCredential('credential', 'nonce'), 'Google authentication failed.');
    }
  });

  it('enforces the signed hosted-domain claim', async () => {
    config.getStringArray.withArgs('auth.providers.google.allowedHostedDomains').returns(['allowed.example.test']);
    verifyIdToken.resolves(ticket({
      iss: 'accounts.google.com',
      aud: clientId,
      sub: 'google-subject',
      email: 'person@example.com',
      email_verified: true,
      nonce: 'nonce',
      hd: 'example.com',
    }));

    await expectRejected(
      new GoogleIdentityGatewayImpl(config).verifyCredential('credential', 'nonce'),
      'This Google account is not allowed for this GAIA deployment.',
    );
  });

  it('does not treat a third-party Google Account email as an authoritative recovery address', async () => {
    verifyIdToken.resolves(ticket({
      iss: 'accounts.google.com',
      aud: clientId,
      sub: 'google-subject',
      email: 'person@example.com',
      email_verified: true,
      nonce: 'nonce',
    }));

    const identity = await new GoogleIdentityGatewayImpl(config).verifyCredential('credential', 'nonce');
    expect(identity.recoveryEmailAuthoritative).to.equal(false);
  });
});
