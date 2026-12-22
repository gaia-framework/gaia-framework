import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { MicrosoftIntegrationAppService } from './MicrosoftIntegrationAppService.js';
import { KnexMicrosoftIntegrationRepository } from '../../../infrastructure/persistence/repositories/KnexMicrosoftIntegrationRepository.js';
import { MsalMicrosoftIdentityGateway } from '../../../infrastructure/services/microsoft/MsalMicrosoftIdentityGateway.js';
import { OAuthTempStateAppService } from '../oauth/OAuthTempStateAppService.js';
import type { MicrosoftAccount } from '../../../domain/models/MicrosoftIntegration.js';
import type { OAuthTempState } from '../../../../../shared/domain/models/OAuthTempState.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

describe('MicrosoftIntegrationAppService', () => {
  const sandbox = sinon.createSandbox();
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let states: sinon.SinonStubbedInstance<OAuthTempStateAppService>;
  let repository: sinon.SinonStubbedInstance<KnexMicrosoftIntegrationRepository>;
  let identity: sinon.SinonStubbedInstance<MsalMicrosoftIdentityGateway>;
  let service: MicrosoftIntegrationAppService;
  let pending: OAuthTempState | null;
  const record: MicrosoftAccount = {
    userId: 'owner',
    providerAccountId: 'tenant:local',
    tenantId: 'tenant',
    localAccountId: 'local',
    homeAccountId: 'home',
    username: 'person@example.com',
    accountKind: 'organization',
    enabledCapabilities: ['outlook.read', 'onedrive.read'],
    grantedScopes: ['Mail.Read', 'Files.Read'],
    reconnectRequired: false,
    version: 0,
    cacheVersion: 0,
  };
  beforeEach(() => {
    config = sandbox.createStubInstance(ConfigService);
    states = sandbox.createStubInstance(OAuthTempStateAppService);
    repository = sandbox.createStubInstance(KnexMicrosoftIntegrationRepository);
    identity = sandbox.createStubInstance(MsalMicrosoftIdentityGateway);
    config.getOptionalBoolean.withArgs('integrations.microsoft.enabled').returns(true);
    config.getStringArray.withArgs('frontendAllowedUrls').returns(['https://app.example/']);
    config.getOptionalStringArray.returns([]);
    repository.getAccount.resolves(record);
    repository.listAccounts.resolves([record]);
    repository.defaults.resolves({ outlook: record.providerAccountId });
    repository.saveAuthorizedAccount.resolves(true);
    repository.acquireCacheLease.resolves({
      owner: 'owner-lease',
      cacheVersion: 0,
      serializedCache: 'secret cache',
    });
    repository.renewCacheLease.resolves(true);
    repository.persistCache.resolves(true);
    identity.authorizationUrl.resolves('https://login.microsoftonline.com/authorize');
    identity.exchangeCode.resolves({
      tenantId: 'tenant',
      localAccountId: 'local',
      homeAccountId: 'home',
      username: 'new@example.com',
      accountKind: 'organization',
      scopes: ['Mail.Read'],
      serializedCache: 'secret cache',
    });
    identity.acquire.resolves({
      accessToken: 'secret access',
      scopes: ['Mail.Read'],
      serializedCache: 'renewed secret cache',
    });
    pending = null;
    states.createTempState.callsFake(async (userId, state, options) => {
      pending = { ...options, state, userId, createdAt: new Date() };
    });
    states.getTempState.callsFake(async () => pending);
    states.consumeTempState.callsFake(async () => {
      const value = pending;
      pending = null;

      return value;
    });
    service = new MicrosoftIntegrationAppService(config, states, repository, identity);
  });
  afterEach(() => sandbox.restore());

  it('starts separate owner-bound PKCE/OIDC transactions and returns no token material', async () => {
    repository.getAccount.resolves(undefined);

    const result = await service.startOAuth(
      'owner',
      ['outlook.read'],
      'https://app.example/#settings/integrations',
    );

    expect(result).to.have.keys('txnId', 'url');
    const state = pending!;

    expect(state.state).to.match(/^microsoft:/);
    expect(state.codeVerifier!.length).to.be.greaterThan(43);
    expect(state.continuation?.nonce).to.be.a('string');
    expect(identity.authorizationUrl.firstCall.args[3]).to.include.members([
      'openid',
      'offline_access',
      'Mail.Read',
    ]);

    const redirect = await service.callback(state.state, 'code');

    expect(new URL(redirect).searchParams.get('integrationProvider')).to.equal('microsoft');
    expect(repository.saveAuthorizedAccount.firstCall.args[0]).to.include({
      providerAccountId: 'tenant:local',
      username: 'new@example.com',
    });
    expect(repository.saveAuthorizedAccount.firstCall.args[1]).to.equal('secret cache');
    expect(JSON.stringify(result)).not.to.include('secret');

    await failure(() => service.callback(state.state, 'replay'), 'microsoft_invalid_state');
  });
  it('rejects arbitrary redirects, wrong-provider state, account substitution and stale reconnect policies', async () => {
    await failure(
      () => service.startOAuth('owner', ['outlook.read'], 'https://evil.example/'),
      'microsoft_invalid_arguments',
    );
    await failure(() => service.callback('google:other', 'code'), 'microsoft_invalid_state');
    await service.startOAuth(
      'owner',
      ['outlook.read'],
      'https://app.example/',
      record.providerAccountId,
    );

    identity.exchangeCode.resolves({
      tenantId: 'other',
      localAccountId: 'local',
      homeAccountId: 'home',
      username: 'person@example.com',
      accountKind: 'organization',
      scopes: ['Mail.Read'],
      serializedCache: 'cache',
    });

    await service.callback(pending!.state, 'code');

    expect(repository.finishTransaction.lastCall.args[4]).to.equal('microsoft_account_mismatch');
    expect(repository.saveAuthorizedAccount.called).to.equal(false);
  });
  it('persists a fixed safe identity failure code for authenticated transaction diagnostics', async () => {
    repository.getAccount.resolves(undefined);

    await service.startOAuth(
      'owner',
      ['outlook.read'],
      'https://app.example/#settings/integrations',
    );

    const state = pending!;
    identity.exchangeCode.rejects(
      new AppError(502, 'Microsoft identity verification failed.', {
        code: 'microsoft_identity_nonce_invalid',
      }),
    );

    const redirect = await service.callback(state.state, 'private-code');

    expect(new URL(redirect).searchParams.get('integrationStatus')).to.equal('failed');
    expect(repository.finishTransaction.lastCall.args).to.deep.equal([
      'owner',
      state.txnId,
      'failed',
      undefined,
      'microsoft_identity_nonce_invalid',
    ]);
    sinon.assert.notCalled(repository.saveAuthorizedAccount);
    expect(pending).to.be.null;
  });
  it('persists only under cache lease authority, preserving existing grant information', async () => {
    const action = sandbox.stub().resolves('result');

    expect(await service.withAccess('owner', undefined, 'outlook.read', action)).to.equal('result');

    expect(identity.acquire.firstCall.args[1]).to.equal('secret cache');
    expect(repository.persistCache.firstCall.args[4]).to.include.members([
      'Mail.Read',
      'Files.Read',
    ]);
    expect(action.firstCall.args[0]).to.equal('secret access');
    expect(repository.releaseCacheLease.calledOnce).to.equal(true);
  });
  it('requires all requested permissions in both account policy and the issued token', async () => {
    const action = sandbox.stub().resolves();
    const request = () => service.withAccess(
      'owner', record.providerAccountId, 'outlook.send', action, undefined, ['outlook.read'],
    );
    const sender: MicrosoftAccount = {
      ...record, enabledCapabilities: ['outlook.send'], grantedScopes: ['Mail.Send', 'Mail.Read'],
    };
    repository.getAccount.resolves(sender);
    await failure(request, 'microsoft_capability_disabled');
    sinon.assert.notCalled(identity.acquire);

    repository.getAccount.resolves({ ...sender, enabledCapabilities: ['outlook.send', 'outlook.read'] });
    identity.acquire.resolves({ accessToken: 'access', serializedCache: 'cache', scopes: ['Mail.Send'] });
    await failure(request, 'microsoft_reconnect_required');
    expect(identity.acquire.firstCall.args[2]).to.deep.equal(['User.Read', 'Mail.Send', 'Mail.Read']);
    sinon.assert.notCalled(action);
    sinon.assert.notCalled(repository.persistCache);
    sinon.assert.calledOnce(repository.releaseCacheLease);
  });
  it('rechecks secondary permissions after issuing the access token and before sending', async () => {
    const sender: MicrosoftAccount = {
      ...record, enabledCapabilities: ['outlook.send', 'outlook.read'], grantedScopes: ['Mail.Send', 'Mail.Read'],
    };
    repository.getAccount.resolves(sender);
    identity.acquire.resolves({ accessToken: 'access', serializedCache: 'cache', scopes: sender.grantedScopes });
    const request = () => service.withAccess(
      'owner', record.providerAccountId, 'outlook.send',
      async (_token, _account, verify) => {
        repository.getAccount.resolves({ ...sender, enabledCapabilities: ['outlook.send'] });
        await verify();
      },
      undefined, ['outlook.read'],
    );
    await failure(request, 'microsoft_capability_disabled');
    sinon.assert.calledOnce(repository.releaseCacheLease);
    sinon.assert.notCalled(repository.markReconnect);
  });
  it('fails closed when competing, expired or revoked cache authority cannot persist', async () => {
    const action = sandbox.stub().resolves();
    repository.persistCache.resolves(false);

    await failure(
      () => service.withAccess('owner', record.providerAccountId, 'outlook.read', action),
      'microsoft_account_changed',
    );

    expect(action.called).to.equal(false);
    expect(repository.releaseCacheLease.calledOnce).to.equal(true);
    const clock = sandbox.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    repository.acquireCacheLease.resolves(undefined);
    const busy = failure(
      () => service.withAccess('owner', record.providerAccountId, 'outlook.read', action),
      'microsoft_cache_busy',
    );

    await clock.tickAsync(30_000);
    await busy;
  });
  it('rechecks selected-account policy after silent acquisition and marks rejected refreshes reconnect-required', async () => {
    repository.getAccount.onCall(3).resolves({ ...record, enabledCapabilities: [] });
    const action = sandbox.stub().resolves();

    await failure(
      () => service.withAccess('owner', record.providerAccountId, 'outlook.read', action),
      'microsoft_capability_disabled',
    );

    expect(action.called).to.equal(false);
    repository.getAccount.resetBehavior();
    repository.getAccount.resolves(record);
    identity.acquire.rejects(
      new AppError(403, 'reconnect', { code: 'microsoft_reconnect_required' }),
    );

    await failure(
      () => service.withAccess('owner', record.providerAccountId, 'outlook.read', action),
      'microsoft_reconnect_required',
    );

    expect(repository.markReconnect.calledOnce).to.equal(true);
  });
  it('does not disclose caches and advertises no tools when disabled or missing grants', async () => {
    const result = await service.listAccounts('owner');

    expect(JSON.stringify(result)).not.to.include('secret');
    expect(result.accounts[0]).to.include({
      tenantId: 'tenant',
      providerAccountId: 'tenant:local',
    });
    config.getOptionalBoolean.withArgs('integrations.microsoft.enabled').returns(false);

    expect(await service.availableCapabilities('owner')).to.deep.equal([]);
    await failure(
      () => service.withAccess('owner', undefined, 'outlook.read', async () => undefined),
      'microsoft_disabled',
    );
  });
  it('renews cache authority while MSAL waits and fails closed if renewal is lost', async () => {
    const clock = sandbox.useFakeTimers({
      now: Date.now(),
      toFake: ['Date', 'setInterval', 'clearInterval'],
    });
    let complete: (value: Awaited<ReturnType<MsalMicrosoftIdentityGateway['acquire']>>) => void;
    const waiting = new Promise<Awaited<ReturnType<MsalMicrosoftIdentityGateway['acquire']>>>(
      (resolve) => {
        complete = resolve;
      },
    );
    identity.acquire.returns(waiting);
    repository.renewCacheLease.resolves(false);
    const action = sandbox.stub().resolves();
    const outcome = service
      .withAccess('owner', record.providerAccountId, 'outlook.read', action)
      .then(
        () => undefined,
        (error) => error,
      );

    await clock.tickAsync(5000);

    expect(repository.renewCacheLease.calledOnce).to.equal(true);
    complete!({
      accessToken: 'secret',
      scopes: ['Mail.Read'],
      serializedCache: 'cache',
    });

    expect(await outcome).to.have.property('code', 'microsoft_account_changed');

    expect(repository.persistCache.called).to.equal(false);
    expect(action.called).to.equal(false);
  });
  it('serializes two service instances through the distributed lease and loads the successor cache', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let leaseOwner: string | undefined;
    let cacheVersion = 0;
    let serializedCache = 'initial encrypted-cache plaintext inside repository boundary';
    repository.acquireCacheLease.callsFake(async (_user, _account, owner) => {
      if (leaseOwner) return undefined;

      leaseOwner = owner;

      return { owner, cacheVersion, serializedCache };
    });
    repository.persistCache.callsFake(async (_user, _account, lease, cache) => {
      if (lease.owner !== leaseOwner || lease.cacheVersion !== cacheVersion) return false;

      serializedCache = cache;
      cacheVersion += 1;

      return true;
    });
    repository.releaseCacheLease.callsFake(async (_user, _account, owner) => {
      if (leaseOwner === owner) leaseOwner = undefined;
    });
    const secondService = new MicrosoftIntegrationAppService(config, states, repository, identity);
    let releaseFirst!: () => void;
    const firstAction = sandbox.stub().returns(new Promise<void>((resolve) => { releaseFirst = resolve; }));
    const first = service.withAccess('owner', undefined, 'outlook.read', firstAction);

    await clock.tickAsync(0);

    const secondAction = sandbox.stub().resolves('second read');
    const second = secondService.withAccess('owner', undefined, 'outlook.read', secondAction);

    await clock.tickAsync(500);

    expect(identity.acquire.callCount).to.equal(1);
    expect(secondAction.called).to.equal(false);
    repository.defaults.resolves({ outlook: 'different-default' });
    releaseFirst();

    await first;

    repository.getAccount.resolves({ ...record, grantedScopes: [...record.grantedScopes, 'Calendars.Read'] });

    await clock.tickAsync(250);

    expect(await second).to.equal('second read');

    expect(identity.acquire.secondCall.args[1]).to.equal('renewed secret cache');
    expect(repository.persistCache.secondCall.args[4]).to.include('Calendars.Read');
    expect(repository.acquireCacheLease.getCalls().every((call) => call.args[1] === record.providerAccountId)).to.equal(true);
    expect(firstAction.calledOnce && secondAction.calledOnce).to.equal(true);
    expect(repository.releaseCacheLease.callCount).to.equal(2);
  });

  it('cancels a waiting caller before token or provider work and leaves the competing lease alone', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    repository.acquireCacheLease.resolves(undefined);
    const controller = new AbortController();
    const action = sandbox.stub().resolves();
    const outcome = service.withAccess('owner', undefined, 'outlook.read', action, controller.signal)
      .catch((error: unknown) => error);

    await clock.tickAsync(0);

    controller.abort(new Error('owned cancellation'));

    expect(await outcome).to.equal(controller.signal.reason);

    expect(identity.acquire.called || action.called || repository.releaseCacheLease.called).to.equal(false);

    await clock.tickAsync(1000);

    expect(repository.acquireCacheLease.calledOnce).to.equal(true);
  });

  it('rejects changed policy while waiting and immediately after a lease win', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    repository.acquireCacheLease.onFirstCall().resolves(undefined);
    const action = sandbox.stub().resolves();
    const waiting = failure(() => service.withAccess('owner', undefined, 'outlook.read', action), 'microsoft_account_changed');

    await clock.tickAsync(0);

    repository.getAccount.resolves({ ...record, version: 1 });

    await clock.tickAsync(250);
    await waiting;

    expect(identity.acquire.called || action.called).to.equal(false);
    repository.getAccount.resetHistory();
    repository.getAccount.resolves(record);
    repository.getAccount.onCall(2).resolves({ ...record, version: 1 });

    await failure(() => service.withAccess('owner', undefined, 'outlook.read', action), 'microsoft_account_changed');

    expect(identity.acquire.called || action.called).to.equal(false);
    expect(repository.releaseCacheLease.calledOnce).to.equal(true);
  });

  it('never retries a provider callback after dispatch failure', async () => {
    const providerFailure = new Error('unconfirmed provider response');
    const action = sandbox.stub().rejects(providerFailure);

    const outcome = await service.withAccess('owner', undefined, 'outlook.read', action).catch((error: unknown) => error);

    expect(outcome).to.equal(providerFailure);
    expect(action.calledOnce && repository.acquireCacheLease.calledOnce).to.equal(true);
    expect(repository.releaseCacheLease.calledOnce).to.equal(true);
  });

  it('does not enter the provider callback when cancellation arrives during the final lease renewal', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let finishRenewal!: (renewed: boolean) => void;
    repository.renewCacheLease.returns(new Promise<boolean>((resolve) => { finishRenewal = resolve; }));
    const controller = new AbortController();
    const action = sandbox.stub().resolves();
    const outcome = service.withAccess('owner', undefined, 'outlook.read', action, controller.signal)
      .catch((error: unknown) => error);

    await clock.tickAsync(0);

    expect(repository.renewCacheLease.calledOnce).to.equal(true);
    controller.abort();
    finishRenewal(true);

    expect(await outcome).to.equal(controller.signal.reason);

    expect(action.called).to.equal(false);
    expect(repository.releaseCacheLease.calledOnce).to.equal(true);
  });
});

async function failure(action: () => Promise<unknown>, code: string): Promise<void> {
  let error: unknown;

  try {
    await action();
  } catch (caught) {
    error = caught;
  }

  expect(error).to.have.property('code', code);
}
