import { preserveDeskPermissions } from '../../../domain/models/DeskPermissions.js';
import { randomBytes } from 'node:crypto';
import { inject, injectable, optional } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { IntegrationTypes } from '../../../infrastructure/di/types.js';
import {
  OAuthRefreshRejectedError,
  type OAuthTempStateStore,
  type OAuthTokens,
  type OAuthTokenStore
} from '../../../../../shared/interfaces/OauthTokenStore.js';
import type { OAuthToken } from '../../../../../shared/domain/models/OAuthToken.js';
import { ConfirmationAuthorizationError, ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import type { OAuthTempState } from '../../../../../shared/domain/models/OAuthTempState.js';
import type {
  GoogleAccountDto,
  GoogleCapability,
  GoogleService
} from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import type { GoogleIntegrationRepository } from '../../../domain/ports/repositories/GoogleIntegrationRepository.js';
import type { GoogleWorkspaceGateway } from '../../ports/providers/GoogleWorkspaceGateway.js';
import {
  googleEnabledCapabilities,
  googleGrantedCapabilities,
  googleScopesForCapabilities
} from '../../../domain/models/GoogleCapabilities.js';
import type { ExternalOperationRepository } from '../../../domain/ports/repositories/ExternalOperationRepository.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

@injectable()
export class GoogleIntegrationAppService {
  constructor(
    @inject(SharedTypes.ConfigService) private readonly config: ConfigService,
    @inject(SharedTypes.OAuthTokenStore) private readonly tokens: OAuthTokenStore,
    @inject(SharedTypes.OAuthTempStateStore) private readonly states: OAuthTempStateStore,
    @inject(IntegrationTypes.GoogleIntegrationRepository) private readonly repository: GoogleIntegrationRepository,
    @inject(IntegrationTypes.GoogleWorkspaceGateway) private readonly gateway: GoogleWorkspaceGateway,
    @inject(IntegrationTypes.ExternalOperationRepository) @optional() private readonly externalOperations?: ExternalOperationRepository,
  ) {}

  ensureEnabled(): void {
    if (this.config.getOptionalBoolean('integrations.google.enabled') !== true)
      throw new AppError(404, 'Google integration is unavailable.', { code: 'google_disabled' });
  }

  async startOAuth(userId: string, capabilities: GoogleCapability[], redirectUri: string, providerAccountId?: string) {
    this.ensureEnabled();
    this.validateReturnUri(redirectUri);
    if (!capabilities.length)
      throw new AppError(400, 'Choose at least one Google capability.', { code: 'google_capabilities_required' });

    const existing = providerAccountId ? await this.accountCredential(userId, providerAccountId) : undefined;
    const policy = providerAccountId ? await this.repository.getAccount(userId, providerAccountId) : undefined;
    if (policy?.revocationPending)
      throw new AppError(
        409,
        'Finish disconnecting this Google account before reconnecting.',
        { code: 'google_revocation_pending' }
      );

    const txnId = randomBytes(24).toString('base64url');
    const state = `google:${randomBytes(32).toString('base64url')}`;
    const verifier = randomBytes(48).toString('base64url');
    const expiresAt = Date.now() + 10 * 60_000;

    await this.repository.createTransaction({ txnId, userId, status: 'pending', expiresAt });
    await this.states.createTempState(userId, state, {
      codeVerifier: verifier,
      redirectUri,
      expiresAt,
      txnId,
      type: 'oauth',
      continuation: {
        provider: 'google',
        capabilities,
        providerAccountId,
        policyVersion: policy?.version,
        credentialVersion: existing?.credentialVersion ?? 0
      }
    });

    const scopes = ['openid', 'email', 'profile', ...googleScopesForCapabilities(capabilities)];

    return {
      txnId,
      url: this.gateway.authorizationUrl(state, verifier, scopes, existing?.providerAccountUsername)
    };
  }

  async callback(stateKey: string, code?: string, providerError?: string): Promise<string> {
    this.ensureEnabled();
    if (!stateKey.startsWith('google:'))
      throw new AppError(400, 'Invalid Google authorization state.', { code: 'google_invalid_state' });

    const candidate = await this.states.getTempState(stateKey);
    if (candidate?.continuation?.provider !== 'google')
      throw new AppError(400, 'Invalid Google authorization state.', { code: 'google_invalid_state' });

    const state = await this.states.consumeTempState(stateKey);
    if (!state?.txnId || !state.codeVerifier || !state.redirectUri)
      throw new AppError(400, 'Google authorization expired or already completed.', { code: 'google_invalid_state' });

    let status = 'failed';

    try {
      if (providerError || !code) throw new AppError(400, 'Google consent was not completed.', { code: 'consent_denied' });

      const accountId = await this.completeAuthorization(state, code);
      await this.repository.finishTransaction(state.userId, state.txnId, 'connected', accountId);

      status = 'connected';
    } catch (error) {
      const errorCode = error instanceof AppError ? error.code : 'google_connection_failed';

      await this.repository.finishTransaction(state.userId, state.txnId, 'failed', undefined, errorCode);
    }

    const redirect = new URL(state.redirectUri);
    redirect.searchParams.set('integrationTxnId', state.txnId);
    redirect.searchParams.set('integrationProvider', 'google');
    redirect.searchParams.set('integrationStatus', status);

    return redirect.toString();
  }

  private async completeAuthorization(state: OAuthTempState, code: string): Promise<string> {
    const credentials = await this.gateway.exchangeCode(code, state.codeVerifier!);
    const identity = await this.gateway.identity(credentials.accessToken!);

    const targetId = state.continuation?.providerAccountId;
    if (targetId && targetId !== identity.sub)
      throw new AppError(409, 'Reconnect selected a different Google account.', { code: 'google_account_mismatch' });

    const existing = (await this.tokens.getTokens(state.userId, 'google', identity.sub)).find(token => token.authType === 'oauth');
    const policy = await this.repository.getAccount(state.userId, identity.sub);
    // Existing accounts must use the reconnect flow that snapshots their authority before consent.
    if (!targetId && policy) {
      throw new AppError(
        409,
        'Google account is already connected. Reconnect the selected account.',
        { code: 'google_account_changed' }
      );
    }
    if (policy?.revocationPending)
      throw new AppError(
        409,
        'Finish disconnecting this Google account before reconnecting.',
        { code: 'google_revocation_pending' }
      );

    if (targetId && (!policy || policy.version !== state.continuation?.policyVersion
      || (existing?.credentialVersion ?? 0) !== state.continuation?.credentialVersion)) {
      throw new AppError(409, 'Google account changed during authorization. Connect again.', { code: 'google_account_changed' });
    }

    const requested = googleEnabledCapabilities(state.continuation?.capabilities);
    const enabled = googleEnabledCapabilities([...(policy?.enabledCapabilities ?? []), ...requested]);
    const actual = {
      ...credentials,
      scopes: credentials.scopes ?? [],
      refreshToken: credentials.refreshToken ?? existing?.refreshToken
    };

    await this.persistAuthorizedCredential(state.userId, identity, actual, existing);
    const saved = await this.repository.saveAccount(state.userId, identity.sub, enabled, policy?.version);
    if (!saved)
      throw new AppError(409, 'Google account settings changed. Connect again.', { code: 'google_account_changed' });

    for (const service of ['gmail', 'drive', 'calendar', 'contacts'] as const) {
      if (enabled.some(capability => capability.startsWith(`${service}.`) && googleGrantedCapabilities(actual.scopes).includes(capability))) {
        await this.repository.setDefault(state.userId, service, identity.sub, true);
      }
    }

    return identity.sub;
  }

  private async persistAuthorizedCredential(
    userId: string,
    identity: { sub: string; email: string; name?: string },
    actual: OAuthTokens,
    existing?: OAuthToken,
  ): Promise<void> {
    if (existing) {
      // The existing refresh lease/CAS prevents an in-flight refresh overwriting reconnect credentials.
      const updated = await this.tokens.refreshCredential(existing, async () => actual);
      if (updated.accessToken !== actual.accessToken)
        throw new AppError(409, 'Google credentials changed. Connect again.', { code: 'google_account_changed' });

      const metadataUpdated = await this.tokens.updateCredentialMetadata(updated, {
        email: identity.email,
        displayName: identity.name,
        reconnectRequired: !actual.refreshToken
      });
      if (!metadataUpdated)
        throw new AppError(409, 'Google credentials changed. Connect again.', { code: 'google_account_changed' });
    } else {
      const created = await this.tokens.storeTokensIfAbsent(userId, 'google', identity.sub, identity.email, actual);
      if (!created.created)
        throw new AppError(409, 'Google account was connected concurrently. Connect again.', { code: 'google_account_changed' });

      const metadataUpdated = await this.tokens.updateCredentialMetadata(created.credential, {
        email: identity.email,
        displayName: identity.name,
        reconnectRequired: !actual.refreshToken
      });
      if (!metadataUpdated)
        throw new AppError(409, 'Google credentials changed. Connect again.', { code: 'google_account_changed' });
    }
  }

  async transaction(userId: string, txnId: string) {
    const transaction = await this.repository.getTransaction(userId, txnId);
    if (!transaction) throw new AppError(404, 'Google authorization not found.', { code: 'not_found' });

    return {
      txnId,
      provider: 'google' as const,
      status: transaction.status,
      ...(transaction.providerAccountId ? { providerAccountId: transaction.providerAccountId } : {}),
      ...(transaction.error ? { error: transaction.error } : {})
    };
  }

  async listAccounts(userId: string): Promise<{ accounts: GoogleAccountDto[]; defaults: Partial<Record<GoogleService, string>> }> {
    const [credentials, policies, defaults] = await Promise.all([this.tokens.getTokens(userId, 'google'), this.repository.listAccounts(userId), this.repository.defaults(userId)]);

    const accounts = policies.flatMap(policy => {
      const credential = credentials.find(token => token.providerAccountId === policy.providerAccountId && token.authType === 'oauth');
      if (!credential) return [];

      const grantedCapabilities = googleGrantedCapabilities(credential.scopes);
      const missingCapabilities = policy.enabledCapabilities.filter(capability => !grantedCapabilities.includes(capability));
      const reconnectRequired = credential.metadata?.reconnectRequired === true || !credential.refreshToken || policy.revocationPending === true;

      return [{
        provider: 'google' as const,
        providerAccountId: policy.providerAccountId,
        providerAccountUsername: credential.providerAccountUsername,
        email: safeMetadataString(credential.metadata?.email) ?? credential.providerAccountUsername,
        displayName: safeMetadataString(credential.metadata?.displayName),
        grantedCapabilities,
        enabledCapabilities: policy.enabledCapabilities,
        missingCapabilities,
        reconnectRequired,
        revocationPending: policy.revocationPending === true,
        status: reconnectRequired ? 'reconnect_required' as const : 'connected' as const,
        isDefaultFor: (['gmail', 'drive', 'calendar', 'contacts'] as const).filter(service => defaults[service] === policy.providerAccountId)
      }];
    });

    if (this.externalOperations) {
      await Promise.all(accounts.map(async account => {
        Object.assign(
          account,
          { preferredCalendarId: await this.externalOperations!.preferredCalendar(userId, 'google', account.providerAccountId) }
        );
      }));
    }

    return { accounts, defaults };
  }

  async availableCapabilities(userId: string): Promise<GoogleCapability[]> {
    if (this.config.getOptionalBoolean('integrations.google.enabled') !== true) return [];

    const [credentials, policies] = await Promise.all([this.tokens.getTokens(userId, 'google'), this.repository.listAccounts(userId)]);

    return googleEnabledCapabilities(policies.flatMap(policy => {
      const credential = credentials.find(token => token.providerAccountId === policy.providerAccountId && token.authType === 'oauth');
      if (!credential || credential.metadata?.reconnectRequired === true || !credential.refreshToken || policy.revocationPending)
        return [];

      return policy.enabledCapabilities.filter(capability => googleGrantedCapabilities(credential.scopes).includes(capability));
    }));
  }

  async setCapabilities(userId: string, accountId: string, capabilities: GoogleCapability[], capabilityVersion?: 2) {
    this.ensureEnabled();

    const policy = await this.repository.getAccount(userId, accountId);
    await this.accountCredential(userId, accountId);
    if (policy?.revocationPending)
      throw new AppError(409, 'Finish disconnecting this Google account first.', { code: 'google_revocation_pending' });

    capabilities = preserveDeskPermissions(capabilities, policy?.enabledCapabilities, capabilityVersion);
    if (!policy || !await this.repository.saveAccount(userId, accountId, capabilities, policy.version)) {
      throw new AppError(409, 'Google account changed. Retry the settings change.', { code: 'google_account_changed' });
    }

    return { account: (await this.listAccounts(userId)).accounts.find(account => account.providerAccountId === accountId)! };
  }

  async setDefault(userId: string, service: GoogleService, accountId: string): Promise<void> {
    this.ensureEnabled();

    const { accounts } = await this.listAccounts(userId);

    const account = accounts.find(candidate => candidate.providerAccountId === accountId);

    if (!account || account.reconnectRequired || !account.enabledCapabilities.some(capability => capability.startsWith(`${service}.`) && account.grantedCapabilities.includes(capability))) {
      throw new AppError(400, 'Enable this Google service before selecting its default.', { code: 'google_capability_disabled' });
    }

    await this.repository.setDefault(userId, service, accountId);
  }

  async disconnect(userId: string, accountId: string): Promise<void> {
    const credential = await this.accountCredential(userId, accountId);
    const policy = await this.repository.getAccount(userId, accountId);
    // Suspend local authority first; keep a visible retryable policy until provider revocation succeeds.
    if (policy && !await this.repository.beginDisconnect(userId, accountId, policy.version)) {
      throw new AppError(409, 'Google account changed. Retry disconnecting.', { code: 'google_account_changed' });
    }

    if (credential.refreshToken || credential.accessToken)
      await this.gateway.revoke(credential.refreshToken ?? credential.accessToken!);

    await this.repository.removeAccount(userId, accountId);
    await this.tokens.deleteCredential(userId, credential.id);
  }

  async disconnectAll(userId: string): Promise<void> {
    const credentials = await this.tokens.getTokens(userId, 'google');

    for (const credential of credentials.filter(token => token.authType === 'oauth')) {
      await this.disconnect(userId, credential.providerAccountId);
    }
  }

  async authorizedCredential(
    userId: string,
    capability: GoogleCapability,
    requestedAccountId?: string
  ): Promise<OAuthToken> {
    this.ensureEnabled();
    const service = capability.split('.')[0] as GoogleService;

    const accountId = requestedAccountId ?? (await this.repository.defaults(userId))[service];
    if (!accountId) throw new AppError(409, 'Choose a default Google account.', { code: 'google_account_required' });

    const policy = await this.repository.getAccount(userId, accountId);
    let credential = await this.accountCredential(userId, accountId);
    if (!policy?.enabledCapabilities.includes(capability) || policy.revocationPending)
      throw new AppError(403, 'Google capability is disabled.', { code: 'google_capability_disabled' });

    if (credential.metadata?.reconnectRequired === true || !googleGrantedCapabilities(credential.scopes).includes(capability)) {
      throw new AppError(403, 'Reconnect Google to grant this capability.', { code: 'google_reconnect_required' });
    }

    if (!credential.expiresAt || credential.expiresAt.getTime() <= Date.now() + 60_000) {
      if (!credential.refreshToken)
        throw new AppError(403, 'Reconnect Google to continue.', { code: 'google_reconnect_required' });

      credential = await this.refreshCredential(credential);
    }

    if (!credential.accessToken || credential.metadata?.reconnectRequired === true || !googleGrantedCapabilities(credential.scopes).includes(capability)) {
      throw new AppError(403, 'Reconnect Google to continue.', { code: 'google_reconnect_required' });
    }

    const currentPolicy = await this.repository.getAccount(userId, accountId);

    if (!currentPolicy || currentPolicy.revocationPending || !currentPolicy.enabledCapabilities.includes(capability)) {
      throw new AppError(403, 'Google capability is disabled.', { code: 'google_capability_disabled' });
    }

    return credential;
  }

  async withAuthorization<T>(credential: OAuthToken, operation: (accessToken: string) => Promise<T>): Promise<T> {
    try {
      return await operation(credential.accessToken!);
    } catch (error) {
      if (error instanceof ConfirmationAuthorizationError || (error instanceof ExternalProviderRejection && error.statusCode === 401)) {
        await this.tokens.markReconnectRequired(credential, 'provider_rejected_authorization');
      }

      throw error;
    }
  }

  private async refreshCredential(credential: OAuthToken): Promise<OAuthToken> {
    try {
      return await this.tokens.refreshCredential(credential, token => this.gateway.refresh(token.refreshToken!));
    } catch (error) {
      if (error instanceof OAuthRefreshRejectedError) {
        throw new AppError(403, 'Reconnect Google to continue.', { code: 'google_reconnect_required' });
      }

      throw error;
    }
  }

  async accountCredential(userId: string, accountId: string): Promise<OAuthToken> {
    const credential = (await this.tokens.getTokens(userId, 'google', accountId)).find(token => token.authType === 'oauth');
    if (!credential) throw new AppError(404, 'Google account not found.', { code: 'not_found' });

    return credential;
  }

  private validateReturnUri(value: string): void {
    let target: URL;

    try {
      target = new URL(value);
    } catch {
      throw new AppError(400, 'Invalid redirect URI.', { code: 'invalid_redirect_uri' });
    }

    const android = (this.config.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? [])
      .map(uri => uri.replace('/oauth/native/android/callback', '/integrations/native/android/callback'));
    const native = this.config.getOptionalStringArray('integrations.google.returnUris') ?? [];
    const exactNative = [...native, ...android].includes(value);
    const validWeb = this.config.getStringArray('frontendAllowedUrls').some(uri => {
      try {
        const candidate = new URL(uri);
        if (!['http:', 'https:'].includes(candidate.protocol)) return candidate.href === target.href;

        return candidate.protocol === target.protocol && candidate.host === target.host && candidate.pathname === target.pathname;
      } catch {
        return false;
      }
    });
    if ((!exactNative && !validWeb) || target.username || target.password)
      throw new AppError(400, 'Invalid redirect URI.', { code: 'invalid_redirect_uri' });
  }
}

function safeMetadataString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.slice(0, 320) : undefined;
}
