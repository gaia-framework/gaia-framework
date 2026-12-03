import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { OAuthToken } from '../../../../../shared/domain/models/OAuthToken.js';
import type { OAuthTempState } from '../../../../../shared/domain/models/OAuthTempState.js';
import { OAuthTokenAppService } from '../oauth/OAuthTokenAppService.js';
import { OAuthTempStateAppService } from '../oauth/OAuthTempStateAppService.js';
import { KnexGoogleIntegrationRepository } from '../../../infrastructure/persistence/repositories/KnexGoogleIntegrationRepository.js';
import { GoogleWorkspaceGatewayImpl } from '../../../infrastructure/services/google/GoogleWorkspaceGatewayImpl.js';
import { GoogleIntegrationAppService } from './GoogleIntegrationAppService.js';
import { GoogleWorkspaceOperations } from './GoogleWorkspaceOperations.js';
import { GOOGLE_SCOPE_BY_CAPABILITY } from '../../../domain/models/GoogleCapabilities.js';
import { OAuthRefreshRejectedError } from '../../../../../shared/interfaces/OauthTokenStore.js';
import type { GoogleCapability } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';

describe('GoogleIntegrationAppService', () => {
  const sandbox = sinon.createSandbox();
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let tokens: sinon.SinonStubbedInstance<OAuthTokenAppService>;
  let states: sinon.SinonStubbedInstance<OAuthTempStateAppService>;
  let repository: sinon.SinonStubbedInstance<KnexGoogleIntegrationRepository>;
  let gateway: sinon.SinonStubbedInstance<GoogleWorkspaceGatewayImpl>;
  let service: GoogleIntegrationAppService;
  let pending: OAuthTempState | null;

  beforeEach(() => {
    config = sandbox.createStubInstance(ConfigService);
    tokens = sandbox.createStubInstance(OAuthTokenAppService);
    states = sandbox.createStubInstance(OAuthTempStateAppService);
    repository = sandbox.createStubInstance(KnexGoogleIntegrationRepository);
    gateway = sandbox.createStubInstance(GoogleWorkspaceGatewayImpl);
    config.getOptionalBoolean.withArgs('integrations.google.enabled').returns(true);
    config.getStringArray.withArgs('frontendAllowedUrls').returns(['https://app.example/']);
    config.getOptionalStringArray.returns([]);
    tokens.getTokens.resolves([]);
    tokens.storeTokensIfAbsent.callsFake(async (_user, _provider, sub, email, value) => ({ credential: credential({ providerAccountId: sub, providerAccountUsername: email, ...value }), created: true }));
    tokens.updateCredentialMetadata.callsFake(async (value, metadata) => ({ ...value, metadata }));
    tokens.refreshCredential.callsFake(async (value, refresh) => {
      const update = await refresh(value);
      const expiresAt = update.expiresAt === undefined ? value.expiresAt : update.expiresAt ?? undefined;
      return { ...value, ...update, expiresAt, credentialVersion: (value.credentialVersion ?? 0) + 1 };
    });
    repository.saveAccount.resolves(true);
    repository.defaults.resolves({});
    repository.listAccounts.resolves([]);
    gateway.authorizationUrl.returns('https://accounts.google.com/authorize');
    gateway.exchangeCode.resolves({
      accessToken: 'new-access',
      scopes: [GOOGLE_SCOPE_BY_CAPABILITY['gmail.read']],
      expiresAt: new Date(Date.now() + 3_600_000)
    });
    gateway.identity.resolves({ sub: 'account', email: 'person@example.com', name: 'Person' });
    pending = null;
    states.createTempState.callsFake(async (userId, state, opts) => { pending = { ...opts, state, userId, createdAt: new Date() }; });
    states.getTempState.callsFake(async () => pending);
    states.consumeTempState.callsFake(async () => {
      const state = pending;
      pending = null;

      return state;
    });
    service = new GoogleIntegrationAppService(config, tokens, states, repository, gateway);
  });
  afterEach(() => sandbox.restore());

  async function start(accountId?: string) {
    return service.startOAuth('owner', ['gmail.read', 'gmail.send'], 'https://app.example/#settings/integrations', accountId);
  }

  it('keeps a persisted read on account A after the default changes and fails if A is revoked', async () => {
    const accountA = credential({ providerAccountId: 'account-a', accessToken: 'token-a' });
    const accountB = credential({ providerAccountId: 'account-b', accessToken: 'token-b' });
    let defaultAccountId = 'account-a';
    let revokedA = false;
    repository.defaults.callsFake(async () => ({ gmail: defaultAccountId }));
    tokens.getTokens.callsFake(async (_user, _provider, accountId) => [accountId === 'account-a' ? accountA : accountB]);
    repository.getAccount.callsFake(async (_user, accountId) => ({
      userId: 'owner', providerAccountId: accountId,
      enabledCapabilities: accountId === 'account-a' && revokedA ? [] : ['gmail.read'], version: 0,
    }));
    gateway.json.resolves({ messages: [] });
    const operations = new GoogleWorkspaceOperations(service, repository, gateway);

    const prepared = await operations.prepareRead('owner', 'gmail.search', { query: 'report' });

    const restored = JSON.parse(JSON.stringify(prepared)) as Record<string, unknown>;

    expect(restored).to.deep.equal({ query: 'report', providerAccountId: 'account-a' });
    expect(JSON.stringify(prepared)).not.to.include('token-a');

    defaultAccountId = 'account-b';

    expect(await operations.prepareRead('owner', 'gmail.search', restored)).to.deep.equal(restored);
    expect(await operations.execute('owner', 'gmail.search', restored)).to.have.property('providerAccountId', 'account-a');

    sinon.assert.calledWith(gateway.json, 'token-a', 'gmail', '/messages');

    revokedA = true;

    expect(await failureCode(() => operations.execute('owner', 'gmail.search', restored))).to.equal('google_capability_disabled');

    sinon.assert.calledOnce(gateway.json);

    expect(await operations.execute('owner', 'gmail.search', {})).to.have.property('providerAccountId', 'account-b');

    sinon.assert.calledWith(gateway.json, 'token-b', 'gmail', '/messages');
  });

  it('creates owner-bound one-time state with server PKCE and returns only transaction and consent URL', async () => {
    const result = await start();

    expect(result).to.have.keys('txnId', 'url');
    const state = states.createTempState.firstCall.args[1];

    expect(state).to.match(/^google:/);
    expect(states.createTempState.firstCall.args[2].codeVerifier).to.have.length.greaterThan(42);

    const redirect = await service.callback(state, 'code');

    expect(new URL(redirect).searchParams.get('integrationTxnId')).to.equal(result.txnId);
    expect(new URL(redirect).hash).to.equal('#settings/integrations');
    expect(new URL(redirect).searchParams.get('integrationStatus')).to.equal('connected');

    expect(await failureCode(() => service.callback(state, 'code'))).to.equal('google_invalid_state');

    sinon.assert.calledOnce(gateway.exchangeCode);
  });

  it('never consumes another provider state and persists sanitized consent denial', async () => {
    await start();

    expect(await failureCode(() => service.callback('github:state', 'code'))).to.equal('google_invalid_state');

    sinon.assert.notCalled(states.consumeTempState);
    const state = states.createTempState.firstCall.args[1];

    const redirect = await service.callback(state, undefined, 'access_denied');

    expect(new URL(redirect).searchParams.get('integrationStatus')).to.equal('failed');
    expect(repository.finishTransaction.lastCall.args).to.include('consent_denied');
    sinon.assert.notCalled(gateway.exchangeCode);
  });

  it('preserves absent refresh token on reconnect and trusts only actual granted scopes', async () => {
    tokens.getTokens.resolves([credential()]);
    repository.getAccount.resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: ['gmail.read'], version: 0 });

    await start('account');
    await service.callback(states.createTempState.firstCall.args[1], 'code');

    sinon.assert.calledOnce(tokens.refreshCredential);
    const newCredential = tokens.updateCredentialMetadata.firstCall.args[0];

    expect(newCredential.refreshToken).to.equal('existing-refresh');
    expect(newCredential.scopes).to.deep.equal([GOOGLE_SCOPE_BY_CAPABILITY['gmail.read']]);
    expect(newCredential.scopes).not.to.include(GOOGLE_SCOPE_BY_CAPABILITY['gmail.send']);
  });

  it('rejects wrong-account reconnect before changing credentials', async () => {
    tokens.getTokens.resolves([credential()]);
    repository.getAccount.resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: ['gmail.read'], version: 0 });
    gateway.identity.resolves({ sub: 'different', email: 'other@example.com' });

    await start('account');
    await service.callback(states.createTempState.firstCall.args[1], 'code');

    sinon.assert.notCalled(tokens.refreshCredential);
    sinon.assert.notCalled(tokens.storeTokensIfAbsent);
    expect(repository.finishTransaction.lastCall.args).to.include('google_account_mismatch');
  });

  it('does not report reconnect success if another refresh won the lease', async () => {
    tokens.getTokens.resolves([credential()]);
    repository.getAccount.resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: ['gmail.read'], version: 0 });
    tokens.refreshCredential.resolves(credential({ accessToken: 'refresh-winner' }));

    await start('account');
    await service.callback(states.createTempState.firstCall.args[1], 'code');

    sinon.assert.notCalled(tokens.updateCredentialMetadata);
    sinon.assert.notCalled(repository.saveAccount);
    expect(repository.finishTransaction.lastCall.args).to.include('google_account_changed');
  });

  it('exposes granted enabled capabilities independently of other missing consent and omits credentials', async () => {
    tokens.getTokens.resolves([credential({ metadata: { email: 'person@example.com', accessToken: 'LEAK', anything: 'private' } })]);
    repository.listAccounts.resolves([{ userId: 'owner', providerAccountId: 'account', enabledCapabilities: ['gmail.read', 'gmail.send'], version: 0 }]);

    expect(await service.availableCapabilities('owner')).to.deep.equal(['gmail.read']);
    const { accounts } = await service.listAccounts('owner');

    expect(accounts[0].missingCapabilities).to.deep.equal(['gmail.send']);
    expect(accounts[0].reconnectRequired).to.equal(false);
    expect(JSON.stringify(accounts)).not.to.include('LEAK');
    expect(JSON.stringify(accounts)).not.to.include('existing-refresh');
  });

  it('disables local account authority before revoke and retains credential for retry on provider failure', async () => {
    tokens.getTokens.resolves([credential()]);
    repository.getAccount.resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: ['gmail.read'], version: 0 });
    repository.beginDisconnect.resolves(true);
    gateway.revoke.rejects(new Error('network'));

    expect(await failureCode(() => service.disconnect('owner', 'account'))).to.equal('unexpected');

    sinon.assert.calledOnce(repository.beginDisconnect);
    sinon.assert.notCalled(repository.removeAccount);
    sinon.assert.notCalled(tokens.deleteCredential);
    expect(repository.beginDisconnect.calledBefore(gateway.revoke)).to.equal(true);
  });

  it('supports only exact configured native callbacks and never widens their schemes', async () => {
    config.getOptionalStringArray.withArgs('integrations.google.returnUris').returns(['gaia://oauth-callback', 'gaiaai://integrations']);

    await service.startOAuth('owner', ['gmail.read'], 'gaia://oauth-callback');
    await service.startOAuth('owner', ['gmail.read'], 'gaiaai://integrations');

    expect(await failureCode(() => service.startOAuth('owner', ['gmail.read'], 'gaiaai://attacker'))).to.equal('invalid_redirect_uri');
    expect(await failureCode(() => service.startOAuth('owner', ['gmail.read'], 'gaiaai://integrations?next=attacker'))).to.equal('invalid_redirect_uri');
  });

  it('revokes every owned Google account during deletion even when the integration is disabled', async () => {
    tokens.getTokens.resolves([credential()]);
    config.getOptionalBoolean.withArgs('integrations.google.enabled').returns(false);

    await service.disconnectAll('owner');

    sinon.assert.calledWith(gateway.revoke, 'existing-refresh');
    sinon.assert.calledWith(tokens.deleteCredential, 'owner', 'credential');
  });

  it('rechecks disabled or deleted policy after a credential refresh', async () => {
    tokens.getTokens.resolves([credential({ expiresAt: new Date(0) })]);
    repository.getAccount.onFirstCall().resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: ['gmail.read'], version: 0 });
    repository.getAccount.onSecondCall().resolves(undefined);
    gateway.refresh.resolves({ accessToken: 'fresh', scopes: [GOOGLE_SCOPE_BY_CAPABILITY['gmail.read']] });

    expect(await failureCode(() => service.authorizedCredential('owner', 'gmail.read', 'account'))).to.equal('google_capability_disabled');

    sinon.assert.calledOnce(tokens.refreshCredential);
  });

  it('rejects non-allowlisted return origins and remains disabled by default', async () => {
    expect(await failureCode(() => service.startOAuth('owner', ['gmail.read'], 'https://attacker.example/'))).to.equal('invalid_redirect_uri');

    config.getOptionalBoolean.withArgs('integrations.google.enabled').returns(undefined);

    expect(await service.availableCapabilities('owner')).to.deep.equal([]);
    expect(await failureCode(() => start())).to.equal('google_disabled');
  });

  it('does not exchange an expired one-time state', async () => {
    await start();

    const state = states.createTempState.firstCall.args[1];
    states.consumeTempState.resolves(null);

    expect(await failureCode(() => service.callback(state, 'code'))).to.equal('google_invalid_state');

    sinon.assert.notCalled(gateway.exchangeCode);
  });

  it('requests only Calendar event authoring and calendar metadata when write alone is selected', async () => {
    await service.startOAuth('owner', ['calendar.write'], 'https://app.example/');

    const scopes = gateway.authorizationUrl.firstCall.args[2];

    expect(scopes).to.include('https://www.googleapis.com/auth/calendar.events');
    expect(scopes).to.include('https://www.googleapis.com/auth/calendar.calendarlist.readonly');
    expect(scopes).not.to.include('https://www.googleapis.com/auth/calendar');
    expect(scopes).not.to.include(GOOGLE_SCOPE_BY_CAPABILITY['gmail.send']);
  });

  it('preserves a saved permission removal when account-bound consent adds another permission', async () => {
    const { account } = await configuredAccount(['gmail.read', 'gmail.send']);

    const selected = ['gmail.read', 'drive.read'] as const;
    repository.saveAccount.callsFake(async (_user, _account, capabilities, expectedVersion) => {
      if (expectedVersion !== account.version) return false;

      account.enabledCapabilities = [...capabilities];
      account.version += 1;

      return true;
    });
    gateway.exchangeCode.resolves({
      accessToken: 'new-access',
      scopes: Object.values(GOOGLE_SCOPE_BY_CAPABILITY),
    });

    await service.setCapabilities('owner', 'account', [...selected]);

    expect(await failureCode(() => service.authorizedCredential('owner', 'gmail.send', 'account')))
      .to.equal('google_capability_disabled');
    await service.startOAuth('owner', [...selected], 'https://app.example/', 'account');

    expect(states.createTempState.firstCall.args[2].continuation?.policyVersion).to.equal(1);

    const redirect = await service.callback(states.createTempState.firstCall.args[1], 'code');

    expect(new URL(redirect).searchParams.get('integrationStatus')).to.equal('connected');
    expect(repository.saveAccount.args).to.deep.equal([
      ['owner', 'account', [...selected], 0],
      ['owner', 'account', [...selected], 1],
    ]);

    expect(await failureCode(() => service.authorizedCredential('owner', 'gmail.send', 'account')))
      .to.equal('google_capability_disabled');
  });

  it('rejects a reconnect whose policy changed while consent was open', async () => {
    tokens.getTokens.resolves([credential()]);
    repository.getAccount.onFirstCall().resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: ['gmail.read'], version: 0 });
    repository.getAccount.onSecondCall().resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: [], version: 1 });

    await start('account');
    await service.callback(states.createTempState.firstCall.args[1], 'code');

    expect(repository.finishTransaction.lastCall.args).to.include('google_account_changed');
    sinon.assert.notCalled(tokens.refreshCredential);
  });

  it('does not restore permissions disabled while accountless consent resolves an existing account', async () => {
    await start();

    tokens.getTokens.resolves([credential()]);
    repository.getAccount.resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: [], version: 1 });

    const redirect = await service.callback(states.createTempState.firstCall.args[1], 'code');

    expect(new URL(redirect).searchParams.get('integrationStatus')).to.equal('failed');
    expect(repository.finishTransaction.lastCall.args).to.include('google_account_changed');
    sinon.assert.notCalled(tokens.refreshCredential);
    sinon.assert.notCalled(tokens.storeTokensIfAbsent);
    sinon.assert.notCalled(tokens.updateCredentialMetadata);
    sinon.assert.notCalled(repository.saveAccount);
    sinon.assert.notCalled(repository.setDefault);
  });

  it('requires an account-bound reconnect when accountless consent encounters an existing policy', async () => {
    await start();

    repository.getAccount.resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: [], version: 1 });

    await service.callback(states.createTempState.firstCall.args[1], 'code');

    expect(repository.finishTransaction.lastCall.args).to.include('google_account_changed');
    sinon.assert.notCalled(tokens.storeTokensIfAbsent);
    sinon.assert.notCalled(repository.saveAccount);
  });

  it('recovers an orphan credential through accountless consent when no account policy exists', async () => {
    tokens.getTokens.resolves([credential()]);

    await start();

    const redirect = await service.callback(states.createTempState.firstCall.args[1], 'code');

    expect(new URL(redirect).searchParams.get('integrationStatus')).to.equal('connected');
    sinon.assert.calledOnce(tokens.refreshCredential);
    sinon.assert.notCalled(tokens.storeTokensIfAbsent);
    sinon.assert.calledOnceWithExactly(repository.saveAccount, 'owner', 'account', ['gmail.read', 'gmail.send'], undefined);
  });

  it('sets an initial default only for enabled capabilities actually granted by consent', async () => {
    tokens.getTokens.resolves([credential()]);
    repository.getAccount.resolves({ userId: 'owner', providerAccountId: 'account', enabledCapabilities: ['gmail.read'], version: 0 });

    await service.startOAuth('owner', ['drive.read'], 'https://app.example/', 'account');
    await service.callback(states.createTempState.firstCall.args[1], 'code');

    sinon.assert.calledOnceWithExactly(repository.setDefault, 'owner', 'gmail', 'account', true);

    const { account } = await configuredAccount(['gmail.send']);

    expect(await failureCode(() => service.setDefault('owner', 'gmail', account.providerAccountId))).to.equal('google_capability_disabled');
  });

  it('retains a visible disabled account when revocation is pending and permits a retry', async () => {
    const policy = { userId: 'owner', providerAccountId: 'account', enabledCapabilities: [], version: 1, revocationPending: true };
    tokens.getTokens.resolves([credential()]);
    repository.getAccount.resolves(policy);
    repository.listAccounts.resolves([policy]);
    repository.beginDisconnect.resolves(true);

    expect((await service.listAccounts('owner')).accounts[0]).to.include({ revocationPending: true, reconnectRequired: true });
    expect(await service.availableCapabilities('owner')).to.deep.equal([]);
    expect(await failureCode(() => start('account'))).to.equal('google_revocation_pending');
    await service.disconnect('owner', 'account');

    sinon.assert.calledWithExactly(repository.beginDisconnect, 'owner', 'account', 1);
    sinon.assert.calledWithExactly(tokens.deleteCredential, 'owner', 'credential');
  });

  it('uses independent defaults and never authorizes another owner or an ungranted capability', async () => {
    await configuredAccount(['gmail.read', 'gmail.send']);

    repository.defaults.resolves({ gmail: 'account', drive: 'drive-account' });

    expect((await service.authorizedCredential('owner', 'gmail.read')).providerAccountId).to.equal('account');

    sinon.assert.calledWith(tokens.getTokens, 'owner', 'google', 'account');

    expect(await failureCode(() => service.authorizedCredential('owner', 'gmail.send'))).to.equal('google_reconnect_required');

    tokens.getTokens.withArgs('other', 'google', 'account').resolves([]);

    expect(await failureCode(() => service.authorizedCredential('other', 'gmail.read'))).to.equal('not_found');
  });

  it('reports rejected refresh grants as reconnect required and respects a winner marked for reconnect', async () => {
    await configuredAccount(['gmail.read']);

    tokens.getTokens.resolves([credential({ expiresAt: new Date(0) })]);
    tokens.refreshCredential.rejects(new OAuthRefreshRejectedError('invalid_grant'));

    expect(await failureCode(() => service.authorizedCredential('owner', 'gmail.read', 'account'))).to.equal('google_reconnect_required');

    tokens.refreshCredential.resolves(credential({ metadata: { reconnectRequired: true } }));

    expect(await failureCode(() => service.authorizedCredential('owner', 'gmail.read', 'account'))).to.equal('google_reconnect_required');
  });

  it('immediately marks a rejected access credential for reconnect without retrying or changing another account', async () => {
    await configuredAccount(['drive.read']);

    const used = credential({ scopes: [GOOGLE_SCOPE_BY_CAPABILITY['drive.read']], credentialVersion: 7 });
    const retained = credential({ id: 'retained', providerAccountId: 'retained-account' });
    let stored = used;
    tokens.getTokens.callsFake(async (_user, _provider, accountId) => accountId ? [stored] : [stored, retained]);
    repository.defaults.resolves({ drive: 'account' });
    tokens.markReconnectRequired.callsFake(async value => {
      stored = { ...value, credentialVersion: 8, metadata: { reconnectRequired: true } };

      return stored;
    });
    const rejected = new ExternalProviderRejection(401, 'Reconnect Google.', 'google_reconnect_required');
    gateway.json.rejects(rejected);
    const operations = new GoogleWorkspaceOperations(service, repository, gateway);

    try {
      await operations.execute('owner', 'drive.search', { providerAccountId: 'account', query: 'synthetic' });

      expect.fail('A revoked credential must not return a successful search.');
    } catch (error) {
      expect(error).to.equal(rejected);
    }

    sinon.assert.calledOnceWithExactly(tokens.markReconnectRequired, used, 'provider_rejected_authorization');
    sinon.assert.calledOnce(gateway.json);
    sinon.assert.notCalled(tokens.refreshCredential);
    sinon.assert.notCalled(repository.saveAccount);
    sinon.assert.notCalled(repository.setDefault);
    expect(retained.metadata?.reconnectRequired).not.to.equal(true);

    const result = await service.listAccounts('owner');

    expect(result.accounts[0]).to.include({ reconnectRequired: true, status: 'reconnect_required' });
    expect(result.defaults).to.deep.equal({ drive: 'account' });

    expect(await service.availableCapabilities('owner')).to.deep.equal([]);
    expect(await failureCode(() => operations.execute('owner', 'drive.search', { providerAccountId: 'account' })))
      .to.equal('google_reconnect_required');

    sinon.assert.calledOnce(gateway.json);
  });

  for (const downloadService of ['gmail', 'drive'] as const) {
    it(`marks revoked ${downloadService} credentials when retrieving an existing private download`, async () => {
      const capability = `${downloadService}.read` as const;

      await configuredAccount([capability]);

      const used = credential({ scopes: [GOOGLE_SCOPE_BY_CAPABILITY[capability]], credentialVersion: 7 });
      tokens.getTokens.resolves([used]);
      repository.getDownload.resolves({
        id: 'download',
        userId: 'owner',
        providerAccountId: 'account',
        service: downloadService,
        resource: downloadService === 'gmail' ? { messageId: 'message', attachmentId: 'attachment' } : { fileId: 'file' },
        name: 'fixture.txt',
        mimeType: 'text/plain',
        size: 5,
        sha256: 'unused',
        expiresAt: Date.now() + 60_000,
      });
      const rejected = new ExternalProviderRejection(401, 'Reconnect Google.', 'google_reconnect_required');
      gateway.bytes.rejects(rejected);
      gateway.json.rejects(rejected);
      const operations = new GoogleWorkspaceOperations(service, repository, gateway);

      try {
        await operations.download('owner', 'download');

        expect.fail('Revoked access must not return download bytes.');
      } catch (error) {
        expect(error).to.equal(rejected);
      }

      sinon.assert.calledOnceWithExactly(tokens.markReconnectRequired, used, 'provider_rejected_authorization');
      expect(gateway.bytes.callCount + gateway.json.callCount).to.equal(1);
      sinon.assert.notCalled(tokens.refreshCredential);
      sinon.assert.notCalled(repository.setDefault);
    });
  }

  it('marks only the rejected credential version when a reconnect wins concurrently', async () => {
    const used = credential({ credentialVersion: 7 });
    const winner = credential({ credentialVersion: 8, accessToken: 'reconnected-access' });
    tokens.getTokens.resolves([winner]);
    tokens.markReconnectRequired.resolves(null);
    const rejected = new ExternalProviderRejection(401, 'Reconnect Google.', 'google_reconnect_required');
    const operation = sandbox.stub().rejects(rejected);

    try {
      await service.withAuthorization(used, operation);

      expect.fail('The failed operation must not be retried with a different credential.');
    } catch (error) {
      expect(error).to.equal(rejected);
    }

    sinon.assert.calledOnceWithExactly(tokens.markReconnectRequired, used, 'provider_rejected_authorization');
    sinon.assert.calledOnceWithExactly(operation, used.accessToken);

    expect((await tokens.getTokens('owner', 'google', 'account'))[0]).to.equal(winner);

    expect(winner.metadata?.reconnectRequired).not.to.equal(true);
  });

  for (const status of [403, 404, 412, 429, 502]) {
    it(`does not invalidate Google authorization for a provider ${status} response`, async () => {
      const rejected = new ExternalProviderRejection(status, 'Provider rejected the operation.', 'provider_error');
      const operation = sandbox.stub().rejects(rejected);

      try {
        await service.withAuthorization(credential(), operation);

        expect.fail('The provider failure must propagate.');
      } catch (error) {
        expect(error).to.equal(rejected);
      }

      sinon.assert.notCalled(tokens.markReconnectRequired);
      sinon.assert.calledOnce(operation);
    });
  }

  it('preserves successful results and does not invalidate authorization for a network failure', async () => {
    const used = credential();
    const result = { messages: [] };
    const operation = sandbox.stub().resolves(result);

    expect(await service.withAuthorization(used, operation)).to.equal(result);

    sinon.assert.calledOnceWithExactly(operation, used.accessToken);
    const failed = sandbox.stub().rejects(new Error('network'));

    expect(await failureCode(() => service.withAuthorization(used, failed))).to.equal('unexpected');

    sinon.assert.calledOnce(failed);
    sinon.assert.notCalled(tokens.markReconnectRequired);
  });

  it('does not create account authority when fresh credentials changed before metadata persistence', async () => {
    tokens.updateCredentialMetadata.resolves(null);

    await start();
    await service.callback(states.createTempState.firstCall.args[1], 'code');

    sinon.assert.notCalled(repository.saveAccount);
    expect(repository.finishTransaction.lastCall.args).to.include('google_account_changed');
  });

  it('keeps owned account and transaction reads available while disabled but denies new authority', async () => {
    await configuredAccount(['gmail.read']);

    config.getOptionalBoolean.withArgs('integrations.google.enabled').returns(false);
    repository.getTransaction.resolves({
      userId: 'owner',
      txnId: 'transaction',
      status: 'connected',
      providerAccountId: 'account',
      expiresAt: Date.now() + 60_000
    });

    expect((await service.listAccounts('owner')).accounts[0].providerAccountId).to.equal('account');
    expect(await service.transaction('owner', 'transaction')).to.include({ status: 'connected', providerAccountId: 'account' });

    sinon.assert.calledWithExactly(repository.getTransaction, 'owner', 'transaction');

    expect(await failureCode(() => start())).to.equal('google_disabled');
    expect(await failureCode(() => service.setCapabilities('owner', 'account', ['gmail.read']))).to.equal('google_disabled');
    expect(await failureCode(() => service.setDefault('owner', 'gmail', 'account'))).to.equal('google_disabled');
    expect(await failureCode(() => service.authorizedCredential('owner', 'gmail.read', 'account'))).to.equal('google_disabled');
    expect(await service.availableCapabilities('owner')).to.deep.equal([]);
  });

  async function configuredAccount(enabledCapabilities: GoogleCapability[]) {
    const account = { userId: 'owner', providerAccountId: 'account', enabledCapabilities, version: 0 };
    tokens.getTokens.resolves([credential()]);
    repository.getAccount.resolves(account);
    repository.listAccounts.resolves([account]);

    return { account };
  }
});

function credential(overrides: Partial<OAuthToken> = {}): OAuthToken {
  return {
    id: 'credential',
    userId: 'owner',
    provider: 'google',
    authType: 'oauth',
    providerAccountId: 'account',
    providerAccountUsername: 'person@example.com',
    accessToken: 'existing-access',
    refreshToken: 'existing-refresh',
    credentialVersion: 0,
    scopes: [GOOGLE_SCOPE_BY_CAPABILITY['gmail.read']],
    expiresAt: new Date(Date.now() + 3_600_000),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides
  };
}

async function failureCode(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();

    return 'none';
  } catch (error) { return error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unexpected'; }
}
