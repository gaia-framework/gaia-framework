import { inject, injectable, optional } from "inversify";
import { OAuthTokenRepository } from "../../../domain/ports/repositories/OAuthTokenRepository.js";
import { IntegrationAuthType, OAuthToken, type OAuthRefreshUpdate } from "../../../../../shared/domain/models/OAuthToken.js";
import { IntegrationTypes } from "../../../infrastructure/di/types.js";
import { OAuthRefreshInProgressError, OAuthRefreshRejectedError, OAuthTokens, OAuthTokenStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { randomUUID } from "node:crypto";
import type { MetricsService } from "../../../../../core/domain/ports/metrics/MetricsService.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";

const REFRESH_LEASE_DURATION_MS = 15_000;
const REFRESH_LEASE_RENEW_INTERVAL_MS = 5_000;

@injectable()
export class OAuthTokenAppService implements OAuthTokenStore {
  @inject(CoreTypes.MetricsService) @optional()
  private readonly metricsService?: MetricsService;

  constructor(@inject(IntegrationTypes.OAuthTokenRepository) private readonly repo: OAuthTokenRepository) { }

  async getTokens(userId: string, provider: string, providerAccountId?: string): Promise<OAuthToken[]> {
    return this.repo.getTokens(userId, provider, providerAccountId);
  }

  async storeTokens(
    userId: string,
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string,
    tokens: OAuthTokens & { authType?: IntegrationAuthType, metadata?: Record<string, any> },
    replaceGrant?: boolean,
  ): Promise<OAuthToken> {
    return this.repo.storeTokens({
      userId,
      provider,
      providerAccountId,
      providerAccountUsername,
      ...tokens,
      authType: tokens.authType ?? 'oauth',
      metadata: tokens.metadata ?? {},
    }, replaceGrant);
  }

  async findAllByUser(userId: string, provider?: string): Promise<OAuthToken[]> {
    return this.repo.findAllByUser(userId, provider);
  }

  async refreshCredential(
    credential: OAuthToken,
    refresh: (credential: OAuthToken) => Promise<OAuthRefreshUpdate>,
  ): Promise<OAuthToken> {
    const expectedVersion = credential.credentialVersion ?? 0;
    const leaseToken = randomUUID();
    const now = new Date();
    const claimed = await this.repo.claimRefresh(
      credential.id,
      expectedVersion,
      leaseToken,
      new Date(now.getTime() + REFRESH_LEASE_DURATION_MS),
      now,
    );
    if (!claimed) {
      this.metricsService?.incrementCounter('oauth_refresh_claim_conflicts_total', 1, {
        provider: credential.provider,
      });
      return this.waitForRefreshWinner(credential.id, expectedVersion, credential.provider);
    }

    const claimedVersion = claimed.credentialVersion ?? expectedVersion;
    const renewal = this.startRefreshLeaseRenewal(
      credential.id,
      claimedVersion,
      leaseToken,
      credential.provider,
    );

    let refreshed: OAuthRefreshUpdate | undefined;
    let refreshError: unknown;
    try {
      refreshed = await refresh(claimed);
    } catch (error) {
      refreshError = error;
    }
    await renewal.stop();

    if (renewal.lostAuthority()) {
      throw new Error('OAuth refresh authority was lost while waiting for the provider');
    }

    try {
      if (refreshError !== undefined) throw refreshError;
      const completed = await this.repo.completeRefresh(
        credential.id,
        claimedVersion,
        leaseToken,
        refreshed ?? {},
        new Date(),
      );
      if (!completed) throw new Error('OAuth refresh authority was lost before credentials could be persisted');
      return completed;
    } catch (error) {
      if (error instanceof OAuthRefreshRejectedError) {
        const rejected = await this.repo.rejectRefresh(
          credential.id,
          claimedVersion,
          leaseToken,
          {
            ...claimed.metadata,
            reconnectRequired: true,
            reconnectRequiredReason: error.reason,
          },
          new Date(),
        );
        if (!rejected) throw new Error('OAuth refresh authority was lost before rejection could be persisted', { cause: error });
        throw new OAuthRefreshRejectedError(error.reason, rejected, true);
      }
      await this.repo.releaseRefresh(credential.id, leaseToken).catch(() => undefined);
      throw error;
    }
  }

  async markReconnectRequired(credential: OAuthToken, reason: string): Promise<OAuthToken | null> {
    return this.repo.markReconnectRequired(
      credential.id,
      credential.credentialVersion ?? 0,
      {
        ...credential.metadata,
        reconnectRequired: true,
        reconnectRequiredReason: reason,
      },
      new Date(),
    );
  }

  async storeTokensIfAbsent(
    userId: string,
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string,
    tokens: OAuthTokens & { authType?: IntegrationAuthType, metadata?: Record<string, any> },
  ): Promise<{ credential: OAuthToken; created: boolean }> {
    return this.repo.storeTokensIfAbsent({
      userId,
      provider,
      providerAccountId,
      providerAccountUsername,
      ...tokens,
      authType: tokens.authType ?? 'oauth',
      metadata: tokens.metadata ?? {},
    });
  }

  async updateCredentialMetadata(
    credential: OAuthToken,
    metadata: Record<string, any>,
  ): Promise<OAuthToken | null> {
    return this.repo.updateMetadata(
      credential.id,
      credential.credentialVersion ?? 0,
      metadata,
      new Date(),
    );
  }

  private async waitForRefreshWinner(id: string, expectedVersion: number, provider: string): Promise<OAuthToken> {
    this.metricsService?.incrementCounter('oauth_refresh_waits_total', 1, { provider });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const winner = await this.repo.findById(id);
      if (!winner) throw new Error('OAuth credential was removed during refresh');
      if ((winner.credentialVersion ?? 0) > expectedVersion && !winner.refreshLeaseToken) {
        if (winner.metadata?.reconnectRequired === true) {
          throw new OAuthRefreshRejectedError(
            String(winner.metadata.reconnectRequiredReason ?? 'refresh_failed'),
            winner,
          );
        }
        return winner;
      }
    }
    throw new OAuthRefreshInProgressError();
  }

  private startRefreshLeaseRenewal(
    id: string,
    expectedVersion: number,
    leaseToken: string,
    provider: string,
  ): { lostAuthority: () => boolean; stop: () => Promise<void> } {
    let stopped = false;
    let authorityLost = false;
    let pendingRenewal = Promise.resolve();
    const timer = setInterval(() => {
      pendingRenewal = pendingRenewal.then(async () => {
        if (stopped || authorityLost) return;
        const now = new Date();
        try {
          const renewed = await this.repo.renewRefresh(
            id,
            expectedVersion,
            leaseToken,
            new Date(now.getTime() + REFRESH_LEASE_DURATION_MS),
            now,
          );
          authorityLost = !renewed;
          this.metricsService?.incrementCounter('oauth_refresh_lease_renewals_total', 1, {
            provider,
            outcome: renewed ? 'renewed' : 'lost',
          });
        } catch {
          this.metricsService?.incrementCounter('oauth_refresh_lease_renewals_total', 1, {
            provider,
            outcome: 'unavailable',
          });
        }
      });
    }, REFRESH_LEASE_RENEW_INTERVAL_MS);
    timer.unref?.();

    return {
      lostAuthority: () => authorityLost,
      stop: async () => {
        stopped = true;
        clearInterval(timer);
        await pendingRenewal;
      },
    };
  }

  async deleteTokens(userId: string, provider: string, providerAccountId: string): Promise<void> {
    return this.repo.deleteTokens(userId, provider, providerAccountId);
  }

  async deleteCredential(userId: string, credentialId: string): Promise<void> {
    return this.repo.deleteCredential(userId, credentialId);
  }

  async deleteTokensByProviderAccountId(provider: string, providerAccountId: string): Promise<void> {
    return this.repo.deleteTokensByProviderAccountId(provider, providerAccountId);
  }

  async deleteTokensByProviderAccountIdOrUsername(
    provider: string,
    providerAccountId?: string,
    providerAccountUsername?: string,
    authType?: string
  ): Promise<void> {
    return this.repo.deleteTokensByProviderAccountIdOrUsername(
      provider,
      providerAccountId,
      providerAccountUsername,
      authType
    );
  }

  async setPrimaryAccount(userId: string, provider: string, providerAccountId: string): Promise<void> {
    return this.repo.setPrimaryAccount(userId, provider, providerAccountId);
  }

  async updateMetadataByProviderAccountId(
    provider: string,
    providerAccountId: string,
    metadata: Record<string, any>
  ): Promise<void> {
    return this.repo.updateMetadataByProviderAccountId(provider, providerAccountId, metadata);
  }

  async updateProviderAccountUsername(
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string
  ): Promise<void> {
    return this.repo.updateProviderAccountUsername(provider, providerAccountId, providerAccountUsername);
  }
}
