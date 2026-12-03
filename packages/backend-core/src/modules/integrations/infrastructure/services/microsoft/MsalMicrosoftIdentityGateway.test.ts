import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { AuthError, ConfidentialClientApplication, InteractionRequiredAuthError, TokenCache } from '@azure/msal-node';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import {
  MsalMicrosoftIdentityGateway,
  verifyMicrosoftIdentity,
  type MicrosoftSigningJwk,
} from './MsalMicrosoftIdentityGateway.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { MicrosoftAccount } from '../../../domain/models/MicrosoftIntegration.js';

describe('Microsoft cached authorization failures', () => {
  const sandbox = sinon.createSandbox();
  const account: MicrosoftAccount = {
    userId: 'user',
    providerAccountId: 'microsoft-account',
    tenantId: '12345678-1234-1234-1234-123456789abc',
    localAccountId: 'local-account',
    homeAccountId: 'home-account',
    username: 'synthetic@example.test',
    accountKind: 'organization',
    enabledCapabilities: ['outlook.read'],
    grantedScopes: ['Mail.Read'],
    reconnectRequired: false,
    version: 1,
    cacheVersion: 1,
  };

  afterEach(() => sandbox.restore());

  function setup() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('integrations.microsoft.oauth.clientId').returns(account.tenantId);
    config.getString.withArgs('integrations.microsoft.oauth.clientSecret').returns('synthetic-secret');

    const cache = sandbox.createStubInstance(TokenCache);
    cache.getAccountByHomeId.resolves({
      homeAccountId: account.homeAccountId,
      localAccountId: account.localAccountId,
      tenantId: account.tenantId,
      environment: 'login.windows.net',
      username: account.username,
    });
    sandbox.stub(ConfidentialClientApplication.prototype, 'getTokenCache').returns(cache);
    const acquire = sandbox.stub(ConfidentialClientApplication.prototype, 'acquireTokenSilent');

    return { gateway: new MsalMicrosoftIdentityGateway(config), cache, acquire };
  }

  it('does not expose provider descriptions or serialized cache errors', async () => {
    const { gateway, cache, acquire } = setup();
    acquire.rejects(new AuthError('network_error', 'private-token private@example.test'));

    for (const corruptCache of [false, true]) {
      if (corruptCache) cache.deserialize.throws(new Error('private-serialized-cache'));

      const error = await rejected(() => gateway.acquire(account, 'private-cache', ['Mail.Read']));

      expect(error).to.be.instanceOf(AppError)
        .and.have.property('code', 'microsoft_token_acquisition_failed');
      expect(error.message).not.to.include('private');
      expect(JSON.stringify(error)).not.to.include('private');
      expect(error).to.have.property('cause', undefined);
    }
  });

  it('preserves reconnect-required outcomes for revoked grants and mismatched cache identities', async () => {
    const { gateway, cache, acquire } = setup();
    acquire.rejects(new InteractionRequiredAuthError('interaction_required', 'private-description'));

    const revoked = await rejected(() => gateway.acquire(account, '{}', ['Mail.Read']));

    expect(revoked).to.have.property('code', 'microsoft_reconnect_required');
    cache.getAccountByHomeId.resolves(null);

    const missing = await rejected(() => gateway.acquire(account, '{}', ['Mail.Read']));

    expect(missing).to.have.property('code', 'microsoft_reconnect_required');
    sinon.assert.calledOnce(acquire);
  });
});

describe('Microsoft OIDC identity binding', () => {
  const tenantId = '12345678-1234-1234-1234-123456789abc';
  const localAccountId = 'verified-object-id';
  it('uses the default MSAL network client for a real SDK code exchange against controlled HTTP responses', async () => {
    const sandbox = sinon.createSandbox();

    try {
      const config = sandbox.createStubInstance(ConfigService);
      config.getString.withArgs('integrations.microsoft.oauth.clientId').returns('12345678-1234-1234-1234-123456789abc');
      config.getString.withArgs('integrations.microsoft.oauth.clientSecret').returns('private-client-secret');
      config.getString.withArgs('integrations.microsoft.oauth.redirectUri').returns('http://localhost/callback');
      let tokenPosts = 0;
      sandbox.stub(globalThis, 'fetch').callsFake(async (input, options) => {
        const url = new URL(String(input));

        if (options?.method === 'POST' && url.pathname.endsWith('/oauth2/v2.0/token')) {
          tokenPosts++;

          return Response.json(
            { error: 'invalid_grant', error_description: 'private provider description', error_codes: [70000] },
            { status: 400 }
          );
        }
        if (url.pathname.includes('/discovery/instance')) return Response.json({
          tenant_discovery_endpoint: 'https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration',
          metadata: [{
            preferred_network: 'login.microsoftonline.com',
            preferred_cache: 'login.windows.net',
            aliases: ['login.microsoftonline.com', 'login.windows.net', 'login.microsoft.com', 'sts.windows.net']
          }],
        });
        if (url.pathname.endsWith('/.well-known/openid-configuration')) return Response.json({
          authorization_endpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
          token_endpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
          end_session_endpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/logout',
          issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
          jwks_uri: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
        });

        throw new Error('Unexpected controlled SDK request');
      });
      const gateway = new MsalMicrosoftIdentityGateway(config);

      const error = await rejected(() => gateway.exchangeCode('synthetic-code', 'synthetic-verifier', 'synthetic-nonce', ['User.Read']));

      expect(tokenPosts).to.equal(1);
      expect(error).to.have.property('code', 'microsoft_token_exchange_grant_rejected');
      expect(JSON.stringify(error)).not.to.include('private');
    } finally { sandbox.restore(); }
  });
  it('classifies token exchange failures with fixed codes without retaining provider messages or credentials', async () => {
    const sandbox = sinon.createSandbox();

    try {
      const config = sandbox.createStubInstance(ConfigService);
      config.getString
        .withArgs('integrations.microsoft.oauth.clientId')
        .returns('12345678-1234-1234-1234-123456789abc');
      config.getString
        .withArgs('integrations.microsoft.oauth.clientSecret')
        .returns('private-client-secret');
      config.getString
        .withArgs('integrations.microsoft.oauth.redirectUri')
        .returns('http://localhost/callback');
      const exchange = sandbox.stub(ConfidentialClientApplication.prototype, 'acquireTokenByCode');
      const gateway = new MsalMicrosoftIdentityGateway(config);

      for (const [providerCode, expected] of [
        ['invalid_client', 'microsoft_token_exchange_client_rejected'],
        ['invalid_grant', 'microsoft_token_exchange_grant_rejected'],
        ['nonce_mismatch', 'microsoft_token_exchange_nonce_invalid'],
        ['private-unrecognized-error', 'microsoft_token_exchange_failed'],
        ['constructor', 'microsoft_token_exchange_failed'],
      ]) {
        exchange.rejects(new AuthError(providerCode, 'private-token private@example.test'));

        const error = await rejected(() =>
          gateway.exchangeCode('private-code', 'private-verifier', 'private-nonce', ['User.Read']),
        );

        expect(error).to.be.instanceOf(AppError).and.have.property('code', expected);
        expect(JSON.stringify(error)).not.to.include('private');
        expect(error).to.have.property('cause', undefined);
      }
    } finally {
      sandbox.restore();
    }
  });
  it('requires a valid Microsoft-signed tenant issuer, client audience, expiry, nonce and stable account id', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const jwk = {
      ...(await exportJWK(publicKey)),
      kid: 'test-key',
      alg: 'RS256',
      use: 'sig',
      issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
    };

    const keys = createLocalJWKSet({ keys: [jwk] });
    const sign = (claims: Record<string, unknown> = {}) =>
      new SignJWT({
        tid: tenantId,
        oid: localAccountId,
        nonce: 'expected-nonce',
        ...claims,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setIssuer(
          `https://login.microsoftonline.com/${typeof claims.tid === 'string' ? claims.tid : tenantId}/v2.0`,
        )
        .setAudience('client-id')
        .setSubject('pairwise-sub')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);

    const token = await sign();
    await verifyMicrosoftIdentity(
      token,
      { tenantId, localAccountId },
      'expected-nonce',
      'client-id',
      keys,
    );

    const consumerJwk: MicrosoftSigningJwk = {
      ...jwk,
      issuer: 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0',
    };
    const consumerKeys = createLocalJWKSet({ keys: [consumerJwk] });
    const personalTenant = '9188040d-6c67-4c5b-b112-36a304b66dad';

    await verifyMicrosoftIdentity(
      await sign({ tid: personalTenant }),
      { tenantId: personalTenant, localAccountId },
      'expected-nonce',
      'client-id',
      consumerKeys,
      'consumers',
    );
    const wrongKeyIssuer = await rejected(() =>
      verifyMicrosoftIdentity(
        token,
        { tenantId, localAccountId },
        'expected-nonce',
        'client-id',
        consumerKeys,
      ),
    );

    expect(wrongKeyIssuer).to.have.property('code', 'microsoft_identity_key_issuer_invalid');

    await rejected(() =>
      verifyMicrosoftIdentity(
        token,
        { tenantId, localAccountId },
        'expected-nonce',
        'client-id',
        keys,
        'consumers',
      ),
    );
    await rejected(() =>
      verifyMicrosoftIdentity(
        token,
        { tenantId, localAccountId },
        'expected-nonce',
        'client-id',
        keys,
        '00000000-0000-0000-0000-000000000000',
      ),
    );

    for (const [account, nonce, client, expected] of [
      [
        { tenantId, localAccountId },
        'wrong-nonce',
        'client-id',
        'microsoft_identity_nonce_invalid',
      ],
      [
        { tenantId, localAccountId: 'another-user' },
        'expected-nonce',
        'client-id',
        'microsoft_identity_account_invalid',
      ],
      [
        { tenantId: 'other-tenant', localAccountId },
        'expected-nonce',
        'client-id',
        'microsoft_identity_account_invalid',
      ],
      [
        { tenantId, localAccountId },
        'expected-nonce',
        'different-client',
        'microsoft_identity_claims_invalid',
      ],
    ] as const) {
      const error = await rejected(() =>
        verifyMicrosoftIdentity(token, account, nonce, client, keys),
      );

      expect(error).to.have.property('code', expected);
    }

    expect(
      await rejected(() =>
        verifyMicrosoftIdentity(
          'private-malformed-token',
          { tenantId, localAccountId },
          'nonce',
          'client-id',
          keys,
        ),
      ),
    ).to.have.property('code', 'microsoft_identity_token_invalid');
    const { publicKey: wrongKey } = await generateKeyPair('RS256');
    const wrongKeys = createLocalJWKSet({
      keys: [{ ...(await exportJWK(wrongKey)), kid: 'test-key', alg: 'RS256' }],
    });
    await rejected(() =>
      verifyMicrosoftIdentity(
        token,
        { tenantId, localAccountId },
        'expected-nonce',
        'client-id',
        wrongKeys,
      ),
    );
    const wrongIssuer = await new SignJWT({
      tid: tenantId,
      oid: localAccountId,
      nonce: 'expected-nonce',
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer('https://evil.example')
      .setAudience('client-id')
      .setSubject('sub')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
    await rejected(() =>
      verifyMicrosoftIdentity(
        wrongIssuer,
        { tenantId, localAccountId },
        'expected-nonce',
        'client-id',
        keys,
      ),
    );
  });
});

async function rejected(action: () => Promise<unknown>): Promise<Error> {
  let error: unknown;

  try {
    await action();
  } catch (caught) {
    error = caught;
  }

  expect(error).to.be.instanceOf(Error);

  return error as Error;
}
