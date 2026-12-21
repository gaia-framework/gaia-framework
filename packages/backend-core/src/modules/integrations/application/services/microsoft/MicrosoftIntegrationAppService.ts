import { preserveDeskPermissions } from '../../../domain/models/DeskPermissions.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { IntegrationTypes } from '../../../infrastructure/di/types.js';
import type { OAuthTempStateStore } from '../../../../../shared/interfaces/OauthTokenStore.js';
import type { OAuthTempState } from '../../../../../shared/domain/models/OAuthTempState.js';
import type {
  MicrosoftAccountDto,
  MicrosoftCapability,
  MicrosoftService,
} from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import type { MicrosoftAccount, MicrosoftCacheLease } from '../../../domain/models/MicrosoftIntegration.js';
import type { MicrosoftIntegrationRepository } from '../../../domain/ports/repositories/MicrosoftIntegrationRepository.js';
import type { MicrosoftIdentityGateway } from '../../ports/providers/MicrosoftIdentityGateway.js';
import {
  MICROSOFT_SCOPE_BY_CAPABILITY,
  microsoftCapabilities,
  microsoftGrantedCapabilities,
} from '../../../domain/models/MicrosoftCapabilities.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

const SERVICES = ['outlook', 'onedrive', 'calendar', 'contacts'] as const;
const LEASE_MS = 30_000;
const CACHE_WAIT_MS = 30_000;
const CACHE_POLL_MS = 250;

@injectable()
export class MicrosoftIntegrationAppService {
  constructor(
    @inject(SharedTypes.ConfigService) private readonly config: ConfigService,
    @inject(SharedTypes.OAuthTempStateStore) private readonly states: OAuthTempStateStore,
    @inject(IntegrationTypes.MicrosoftIntegrationRepository)
    private readonly repository: MicrosoftIntegrationRepository,
    @inject(IntegrationTypes.MicrosoftIdentityGateway)
    private readonly identity: MicrosoftIdentityGateway,
  ) {}

  ensureEnabled(): void {
    if (this.config.getOptionalBoolean('integrations.microsoft.enabled') !== true)
      throw new AppError(404, 'Microsoft integration is unavailable.', {
        code: 'microsoft_disabled',
      });
  }

  async startOAuth(
    userId: string,
    capabilities: MicrosoftCapability[],
    redirectUri: string,
    providerAccountId?: string,
  ) {
    this.ensureEnabled();
    this.validateReturnUri(redirectUri);
    if (!capabilities.length || microsoftCapabilities(capabilities).length !== capabilities.length)
      throw invalid('Choose supported Microsoft capabilities.');

    const existing = providerAccountId ? await this.account(userId, providerAccountId) : undefined;

    const txnId = randomBytes(24).toString('base64url');
    const state = `microsoft:${randomBytes(32).toString('base64url')}`;
    const verifier = randomBytes(48).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + 600_000;
    const requested = microsoftCapabilities([
      ...(existing?.enabledCapabilities ?? []),
      ...capabilities,
    ]);

    await this.repository.createTransaction({ txnId, userId, status: 'pending', expiresAt });
    await this.states.createTempState(userId, state, {
      codeVerifier: verifier,
      redirectUri,
      expiresAt,
      txnId,
      type: 'oauth',
      continuation: {
        provider: 'microsoft',
        capabilities: requested,
        nonce,
        providerAccountId,
        policyVersion: existing?.version,
      },
    });

    return {
      txnId,
      url: await this.identity.authorizationUrl(
        state,
        verifier,
        nonce,
        scopes(requested),
        existing?.username,
      ),
    };
  }

  async callback(stateKey: string, code?: string, providerError?: string): Promise<string> {
    this.ensureEnabled();
    if (!stateKey.startsWith('microsoft:')) throw invalidState();

    const candidate = await this.states.getTempState(stateKey);
    if (candidate?.continuation?.provider !== 'microsoft') throw invalidState();

    const state = await this.states.consumeTempState(stateKey);
    if (!state?.txnId || !state.redirectUri || !state.codeVerifier || state.expiresAt <= Date.now())
      throw invalidState();

    let status = 'failed';

    try {
      if (!code || providerError)
        throw new AppError(400, 'Microsoft consent was not completed.', { code: 'consent_denied' });

      const accountId = await this.completeAuthorization(state, code);
      await this.repository.finishTransaction(state.userId, state.txnId, 'connected', accountId);

      status = 'connected';
    } catch (error) {
      await this.repository.finishTransaction(
        state.userId,
        state.txnId,
        'failed',
        undefined,
        error instanceof AppError ? error.code : 'microsoft_connection_failed',
      );
    }

    const redirect = new URL(state.redirectUri);
    redirect.searchParams.set('integrationTxnId', state.txnId);
    redirect.searchParams.set('integrationProvider', 'microsoft');
    redirect.searchParams.set('integrationStatus', status);

    return redirect.toString();
  }

  private async completeAuthorization(state: OAuthTempState, code: string): Promise<string> {
    const capabilities = microsoftCapabilities(state.continuation?.capabilities);
    const nonce = state.continuation?.nonce;
    if (typeof nonce !== 'string') throw invalidState();

    const result = await this.identity.exchangeCode(
      code,
      state.codeVerifier!,
      nonce,
      scopes(capabilities),
    );

    const providerAccountId = `${result.tenantId}:${result.localAccountId}`;
    const target = state.continuation?.providerAccountId;
    if (target && target !== providerAccountId)
      throw new AppError(409, 'Reconnect selected a different Microsoft account.', {
        code: 'microsoft_account_mismatch',
      });

    const existing = await this.repository.getAccount(state.userId, providerAccountId);
    if (
      (!target && existing) ||
      (target && (!existing || existing.version !== state.continuation?.policyVersion))
    )
      throw accountChanged();

    const saved = await this.repository.saveAuthorizedAccount(
      {
        userId: state.userId,
        providerAccountId,
        tenantId: result.tenantId,
        localAccountId: result.localAccountId,
        homeAccountId: result.homeAccountId,
        username: result.username,
        displayName: result.displayName,
        accountKind: result.accountKind,
        enabledCapabilities: capabilities,
        grantedScopes: result.scopes,
        preferredCalendarId: existing?.preferredCalendarId,
        reconnectRequired: false,
      },
      result.serializedCache,
      existing?.version,
    );
    if (!saved) throw accountChanged();

    for (const service of SERVICES) {
      if (
        capabilities.some(
          (capability) =>
            capability.startsWith(`${service}.`) &&
            microsoftGrantedCapabilities(result.scopes).includes(capability),
        )
      )
        await this.repository.setDefault(state.userId, service, providerAccountId, true);
    }

    return providerAccountId;
  }

  async transaction(userId: string, txnId: string) {
    const value = await this.repository.getTransaction(userId, txnId);
    if (!value)
      throw new AppError(404, 'Microsoft authorization not found.', { code: 'not_found' });

    return {
      txnId,
      provider: 'microsoft' as const,
      status: value.status,
      ...(value.providerAccountId ? { providerAccountId: value.providerAccountId } : {}),
      ...(value.error ? { error: value.error } : {}),
    };
  }

  async listAccounts(userId: string): Promise<{
    accounts: MicrosoftAccountDto[];
    defaults: Partial<Record<MicrosoftService, string>>;
  }> {
    const [rows, defaults] = await Promise.all([
      this.repository.listAccounts(userId),
      this.repository.defaults(userId),
    ]);

    return {
      defaults,
      accounts: rows.map((row) => {
        const grantedCapabilities = microsoftGrantedCapabilities(row.grantedScopes);

        return {
          provider: 'microsoft',
          providerAccountId: row.providerAccountId,
          providerAccountUsername: row.username,
          email: row.username,
          displayName: row.displayName,
          tenantId: row.tenantId,
          accountKind: row.accountKind,
          grantedCapabilities,
          enabledCapabilities: row.enabledCapabilities,
          missingCapabilities: row.enabledCapabilities.filter(
            (capability) => !grantedCapabilities.includes(capability),
          ),
          reconnectRequired: row.reconnectRequired,
          status: row.reconnectRequired ? 'reconnect_required' : 'connected',
          isDefaultFor: SERVICES.filter((service) => defaults[service] === row.providerAccountId),
          preferredCalendarId: row.preferredCalendarId,
        };
      }),
    };
  }

  async availableCapabilities(userId: string): Promise<MicrosoftCapability[]> {
    if (this.config.getOptionalBoolean('integrations.microsoft.enabled') !== true) return [];

    return microsoftCapabilities(
      (await this.repository.listAccounts(userId)).flatMap((row) =>
        row.reconnectRequired
          ? []
          : row.enabledCapabilities.filter((capability) =>
            microsoftGrantedCapabilities(row.grantedScopes).includes(capability),
          ),
      ),
    );
  }

  async setCapabilities(userId: string, accountId: string, capabilities: MicrosoftCapability[], capabilityVersion?: 2) {
    this.ensureEnabled();

    const value = await this.account(userId, accountId);
    capabilities = preserveDeskPermissions(capabilities, value.enabledCapabilities, capabilityVersion);
    if (!(await this.repository.setPolicy(userId, accountId, capabilities, value.version)))
      throw accountChanged();

    return {
      account: (await this.listAccounts(userId)).accounts.find(
        (row) => row.providerAccountId === accountId,
      )!,
    };
  }

  async setDefault(userId: string, service: MicrosoftService, accountId: string): Promise<void> {
    this.ensureEnabled();

    const value = await this.account(userId, accountId);
    if (
      value.reconnectRequired ||
      !value.enabledCapabilities.some(
        (capability) =>
          capability.startsWith(`${service}.`) &&
          microsoftGrantedCapabilities(value.grantedScopes).includes(capability),
      )
    )
      throw disabled();

    await this.repository.setDefault(userId, service, accountId);
  }

  async disconnect(userId: string, accountId: string): Promise<void> {
    await this.account(userId, accountId);
    // Microsoft has no app-scoped delegated-token revocation endpoint. Remove all local credential authority.
    await this.repository.removeAccount(userId, accountId);
  }

  async disconnectAll(userId: string): Promise<void> {
    for (const row of await this.repository.listAccounts(userId))
      await this.repository.removeAccount(userId, row.providerAccountId);
  }

  async account(userId: string, accountId: string): Promise<MicrosoftAccount> {
    const value = await this.repository.getAccount(userId, accountId);
    if (!value) throw new AppError(404, 'Microsoft account not found.', { code: 'not_found' });

    return value;
  }

  async authorizedAccount(
    userId: string,
    capability: MicrosoftCapability,
    requestedAccountId?: string,
    additionalCapabilities: readonly MicrosoftCapability[] = [],
  ): Promise<MicrosoftAccount> {
    this.ensureEnabled();
    const service = capability.split('.')[0] as MicrosoftService;

    const accountId = requestedAccountId ?? (await this.repository.defaults(userId))[service];
    if (!accountId)
      throw new AppError(409, 'Choose a default Microsoft account.', {
        code: 'microsoft_account_required',
      });

    const value = await this.account(userId, accountId);
    const required = [capability, ...additionalCapabilities];
    if (!required.every(item => value.enabledCapabilities.includes(item))) throw disabled();
    const granted = microsoftGrantedCapabilities(value.grantedScopes);
    if (value.reconnectRequired || !required.every(item => granted.includes(item))) throw reconnect();

    return value;
  }

  async withAccess<T>(
    userId: string,
    accountId: string | undefined,
    capability: MicrosoftCapability,
    action: (
      accessToken: string,
      account: MicrosoftAccount,
      assertAuthority: () => Promise<void>,
      markReconnect: () => Promise<void>,
    ) => Promise<T>,
    abortSignal?: AbortSignal,
    additionalCapabilities: readonly MicrosoftCapability[] = [],
  ): Promise<T> {
    abortSignal?.throwIfAborted();
    const required = [capability, ...additionalCapabilities];
    const authorize = (id?: string) => this.authorizedAccount(userId, capability, id, additionalCapabilities);
    const selected = await authorize(accountId);

    const owner = randomUUID();

    const lease = await this.waitForCacheLease(selected, capability, owner, abortSignal);

    let lost = false;
    let renewal = Promise.resolve();
    const renew = async () => {
      if (
        !(await this.repository.renewCacheLease(
          userId,
          selected.providerAccountId,
          owner,
          Date.now() + LEASE_MS,
        ))
      )
        lost = true;
    };
    const timer = setInterval(() => {
      renewal = renewal.then(renew).catch(() => {
        lost = true;
      });
    }, 5_000);
    timer.unref();

    try {
      abortSignal?.throwIfAborted();
      const acquired = await authorize(selected.providerAccountId);
      if (acquired.version !== selected.version) throw accountChanged();

      abortSignal?.throwIfAborted();
      const token = await this.identity.acquire(acquired, lease.serializedCache, [
        'User.Read',
        ...new Set(required.map(item => MICROSOFT_SCOPE_BY_CAPABILITY[item])),
      ]);
      await renewal;
      if (lost) throw accountChanged();
      const tokenGrants = microsoftGrantedCapabilities(token.scopes);
      if (!required.every(item => tokenGrants.includes(item))) throw reconnect();

      const grantedScopes = [...new Set([...acquired.grantedScopes, ...token.scopes])];
      if (
        !(await this.repository.persistCache(
          userId,
          selected.providerAccountId,
          lease,
          token.serializedCache,
          grantedScopes,
        ))
      )
        throw accountChanged();

      const current = await authorize(selected.providerAccountId);
      if (current.version !== selected.version || lost) throw accountChanged();

      abortSignal?.throwIfAborted();
      await renew();
      if (lost) throw accountChanged();

      abortSignal?.throwIfAborted();
      const assertAuthority = async () => {
        abortSignal?.throwIfAborted();
        await renewal;
        const policy = await authorize(selected.providerAccountId);
        if (lost || policy.version !== selected.version) throw accountChanged();

        await renew();
        if (lost) throw accountChanged();

        abortSignal?.throwIfAborted();
      };

      const markReconnect = () => this.repository.markReconnect(userId, selected.providerAccountId, owner);

      return await action(token.accessToken, current, assertAuthority, markReconnect);
    } catch (error) {
      if (error instanceof AppError && error.code === 'microsoft_reconnect_required')
        await this.repository.markReconnect(userId, selected.providerAccountId, owner);

      throw error;
    } finally {
      clearInterval(timer);

      await renewal;
      await this.repository.releaseCacheLease(userId, selected.providerAccountId, owner);
    }
  }

  private async waitForCacheLease(
    selected: MicrosoftAccount,
    capability: MicrosoftCapability,
    owner: string,
    abortSignal?: AbortSignal,
  ): Promise<MicrosoftCacheLease> {
    const deadline = Date.now() + CACHE_WAIT_MS;

    while (true) {
      abortSignal?.throwIfAborted();
      const current = await this.authorizedAccount(
        selected.userId,
        capability,
        selected.providerAccountId,
      );
      if (current.version !== selected.version) throw accountChanged();

      const lease = await this.repository.acquireCacheLease(
        selected.userId,
        selected.providerAccountId,
        owner,
        Date.now() + LEASE_MS,
      );
      if (lease) return lease;

      const remaining = deadline - Date.now();

      if (remaining <= 0) {
        throw new AppError(409, 'Microsoft account is busy. Retry this operation.', {
          code: 'microsoft_cache_busy',
        });
      }

      await waitForCache(Math.min(CACHE_POLL_MS, remaining), abortSignal);
    }
  }

  private validateReturnUri(value: string): void {
    let target: URL;

    try {
      target = new URL(value);
    } catch {
      throw invalid('Invalid redirect URI.');
    }

    const native = this.config.getOptionalStringArray('integrations.microsoft.returnUris') ?? [];
    const android = (
      this.config.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? []
    ).map((uri) =>
      uri.replace('/oauth/native/android/callback', '/integrations/native/android/callback'),
    );
    const allowed =
      [...native, ...android].includes(value) ||
      this.config.getStringArray('frontendAllowedUrls').some((uri) => {
        try {
          const candidate = new URL(uri);

          return (
            ['http:', 'https:'].includes(candidate.protocol) &&
            candidate.origin === target.origin &&
            candidate.pathname === target.pathname
          );
        } catch {
          return false;
        }
      });
    if (!allowed || target.username || target.password) throw invalid('Invalid redirect URI.');
  }
}

function waitForCache(milliseconds: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();

  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function scopes(capabilities: MicrosoftCapability[]): string[] {
  return [
    'openid',
    'profile',
    'email',
    'offline_access',
    'User.Read',
    ...new Set(capabilities.map((capability) => MICROSOFT_SCOPE_BY_CAPABILITY[capability])),
  ];
}

function invalid(message: string): AppError {
  return new AppError(400, message, { code: 'microsoft_invalid_arguments' });
}

function invalidState(): AppError {
  return new AppError(400, 'Microsoft authorization expired or already completed.', {
    code: 'microsoft_invalid_state',
  });
}

function accountChanged(): AppError {
  return new AppError(409, 'Microsoft account changed. Retry the operation.', {
    code: 'microsoft_account_changed',
  });
}

function disabled(): AppError {
  return new AppError(403, 'Microsoft capability is disabled.', {
    code: 'microsoft_capability_disabled',
  });
}

function reconnect(): AppError {
  return new AppError(403, 'Reconnect Microsoft to continue.', {
    code: 'microsoft_reconnect_required',
  });
}
