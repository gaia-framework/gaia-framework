import { expect } from 'chai';
import sinon from 'sinon';
import { OAuth2, type Client } from '@xdevplatform/xdk';
import { createHash } from 'node:crypto';
import { ConfigService } from '@gaia-framework/config';
import type { NotificationAppService } from '../../../../../../shared/application/services/notifications/NotificationAppService.js';
import type { OAuthToken } from '../../../../../../shared/domain/models/OAuthToken.js';
import type { OAuthTempStateStore, OAuthTokenStore } from '../../../../../../shared/interfaces/OauthTokenStore.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { TwitterToolService } from './TwitterToolService.js';

describe('TwitterToolService authorization', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('integrations.x.oauth.clientId').returns('test-client');
    config.getString.withArgs('integrations.x.oauth.clientSecret').returns('test-secret');
    config.getString.withArgs('integrations.x.oauth.redirectUri').returns('https://gaia.example.test/callback');
    config.getStringArray.returns(['tweet.read', 'users.read']);
    const createTempState = sandbox.stub().resolves();
    const service = new TwitterToolService(
      { createTempState } as unknown as OAuthTempStateStore,
      {} as OAuthTokenStore,
      sandbox.createStubInstance(WinstonLoggerService), config, {} as NotificationAppService,
    );
    return { service, createTempState };
  }

  it('retains the real SDK authorization URL and matching stored PKCE challenge', async () => {
    const { service, createTempState } = fixture();
    const result = await service.generateAuthorizationUrl('owner', '/after-connect', 'transaction');
    sinon.assert.calledOnce(createTempState);
    const [owner, state, stored] = createTempState.firstCall.args;
    const url = new URL(result.url);
    expect(owner).to.equal('owner');
    expect(url.searchParams.get('state')).to.equal(state);
    expect(url.searchParams.get('client_id')).to.equal('test-client');
    expect(url.searchParams.get('redirect_uri')).to.equal('https://gaia.example.test/callback');
    expect(url.searchParams.get('code_challenge')).to.equal(createHash('sha256').update(stored.codeVerifier).digest('base64url'));
    expect(url.searchParams.get('code_challenge_method')).to.equal('S256');
    expect(stored.redirectUri).to.equal('/after-connect');
    expect(stored.txnId).to.equal('transaction');
    expect(stored.type).to.equal('oauth');
  });

  it('waits for PKCE setup before storing state or generating the URL', async () => {
    const { service, createTempState } = fixture();
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const setupStarted = new Promise<void>(resolve => { markStarted = resolve; });
    sandbox.stub(OAuth2.prototype, 'setPkceParameters').callsFake(async () => {
      markStarted();
      await gate;
    });
    const authorization = sandbox.stub(OAuth2.prototype, 'getAuthorizationUrl').resolves('https://x.example.test/authorize');
    const result = service.generateAuthorizationUrl('owner');
    await setupStarted;
    await new Promise<void>(resolve => setImmediate(resolve));
    try {
      sinon.assert.notCalled(createTempState);
      sinon.assert.notCalled(authorization);
    } finally {
      release();
      await result;
    }
    sinon.assert.callOrder(createTempState, authorization);
  });

  it('propagates PKCE setup rejection without creating orphan state', async () => {
    const { service, createTempState } = fixture();
    const failure = new Error('PKCE setup failed');
    sandbox.stub(OAuth2.prototype, 'setPkceParameters').rejects(failure);
    const authorization = sandbox.stub(OAuth2.prototype, 'getAuthorizationUrl');
    try {
      await service.generateAuthorizationUrl('owner');
      expect.fail('Expected PKCE setup rejection');
    } catch (error) {
      expect(error).to.equal(failure);
    }
    sinon.assert.notCalled(createTempState);
    sinon.assert.notCalled(authorization);
  });
});

describe('TwitterToolService bookmarks', () => {
  it('uses the current GAIA user primary X credential and provider account ID', async () => {
    const tokenStore = {
      getTokens: sinon.stub(),
    } as sinon.SinonStubbedInstance<OAuthTokenStore>;
    const primary = credential({
      id: 'credential-primary',
      providerAccountId: 'x-user-primary',
      providerAccountUsername: 'primary-user',
      isPrimary: true,
    });
    tokenStore.getTokens.resolves([
      credential({
        id: 'credential-secondary',
        providerAccountId: 'x-user-secondary',
        providerAccountUsername: 'secondary-user',
      }),
      primary,
    ]);
    const service = createService(tokenStore);
    const getBookmarks = sinon.stub().resolves({ data: [] });
    const client = { users: { getBookmarks } } as unknown as Client;
    const createUserClient = sinon.stub(
      service as unknown as { createUserClient(credential: OAuthToken): Client },
      'createUserClient',
    ).returns(client);

    const result = await service.getUserBookmarks('gaia-user-1');

    expect(result).to.equal('[]');
    sinon.assert.calledOnceWithExactly(tokenStore.getTokens, 'gaia-user-1', 'x');
    sinon.assert.calledOnceWithExactly(createUserClient, primary);
    sinon.assert.calledOnceWithExactly(getBookmarks, 'x-user-primary');
  });

  it('requires a primary linked X credential', async () => {
    const tokenStore = {
      getTokens: sinon.stub().resolves([
        credential({
          id: 'credential-secondary',
          providerAccountId: 'x-user-secondary',
          providerAccountUsername: 'secondary-user',
        }),
      ]),
    } as sinon.SinonStubbedInstance<OAuthTokenStore>;
    const service = createService(tokenStore);

    try {
      await service.getUserBookmarks('gaia-user-1');
      expect.fail('Expected the bookmark lookup to require a primary credential');
    } catch (error) {
      expect(error).to.be.instanceOf(Error);
      expect((error as Error).message).to.equal('No primary X (Twitter) access token found for user');
    }
  });
});

function createService(tokenStore: OAuthTokenStore): TwitterToolService {
  return new TwitterToolService(
    {} as OAuthTempStateStore,
    tokenStore,
    sinon.createStubInstance(WinstonLoggerService),
    sinon.createStubInstance(ConfigService),
    {} as NotificationAppService,
  );
}

function credential(overrides: Partial<OAuthToken>): OAuthToken {
  return {
    id: 'credential',
    authType: 'oauth',
    userId: 'gaia-user-1',
    provider: 'x',
    providerAccountId: 'x-user',
    providerAccountUsername: 'x-user',
    accessToken: 'test-access-token',
    createdAt: new Date('2026-08-17T00:00:00.000Z'),
    updatedAt: new Date('2026-08-17T00:00:00.000Z'),
    ...overrides,
  };
}
