import { inject, injectable } from "inversify";
import { OAuthTokenRepository } from "../../../domain/ports/repositories/OAuthTokenRepository.js";
import { OAuthTokenDao } from "../dao/OAuthTokenDao.js";
import { OAuthToken, type OAuthRefreshUpdate } from "../../../../../shared/domain/models/OAuthToken.js";
import { IntegrationTypes } from "../../di/types.js";

@injectable()
export class OAuthTokenRepositoryImpl implements OAuthTokenRepository {
  constructor(@inject(IntegrationTypes.OAuthTokenDao) private readonly dao: OAuthTokenDao) { }

  getTokens(userId: string, provider: string, providerAccountId?: string): Promise<OAuthToken[]> {
    return this.dao.getTokens(userId, provider, providerAccountId);
  }

  storeTokens(token: Omit<OAuthToken, 'id' | 'createdAt' | 'updatedAt'>, replaceGrant?: boolean): Promise<OAuthToken> {
    return this.dao.storeTokens(token, replaceGrant);
  }

  storeTokensIfAbsent(token: Omit<OAuthToken, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.dao.storeTokensIfAbsent(token);
  }

  findAllByUser(userId: string, provider?: string): Promise<OAuthToken[]> {
    return this.dao.findAllByUser(userId, provider);
  }

  findById(id: string): Promise<OAuthToken | null> {
    return this.dao.findById(id);
  }

  claimRefresh(id: string, expectedVersion: number, leaseToken: string, leaseExpiresAt: Date, now: Date): Promise<OAuthToken | null> {
    return this.dao.claimRefresh(id, expectedVersion, leaseToken, leaseExpiresAt, now);
  }

  renewRefresh(id: string, expectedVersion: number, leaseToken: string, leaseExpiresAt: Date, now: Date): Promise<boolean> {
    return this.dao.renewRefresh(id, expectedVersion, leaseToken, leaseExpiresAt, now);
  }

  completeRefresh(id: string, expectedVersion: number, leaseToken: string, tokens: OAuthRefreshUpdate, now: Date): Promise<OAuthToken | null> {
    return this.dao.completeRefresh(id, expectedVersion, leaseToken, tokens, now);
  }

  rejectRefresh(id: string, expectedVersion: number, leaseToken: string, metadata: Record<string, any>, now: Date): Promise<OAuthToken | null> {
    return this.dao.rejectRefresh(id, expectedVersion, leaseToken, metadata, now);
  }

  markReconnectRequired(id: string, expectedVersion: number, metadata: Record<string, any>, now: Date): Promise<OAuthToken | null> {
    return this.dao.markReconnectRequired(id, expectedVersion, metadata, now);
  }

  updateMetadata(id: string, expectedVersion: number, metadata: Record<string, any>, now: Date): Promise<OAuthToken | null> {
    return this.dao.updateMetadata(id, expectedVersion, metadata, now);
  }

  releaseRefresh(id: string, leaseToken: string): Promise<void> {
    return this.dao.releaseRefresh(id, leaseToken);
  }

  deleteTokens(userId: string, provider: string, providerAccountId: string): Promise<void> {
    return this.dao.deleteTokens(userId, provider, providerAccountId);
  }

  deleteCredential(userId: string, credentialId: string): Promise<void> {
    return this.dao.deleteCredential(userId, credentialId);
  }

  deleteTokensByProviderAccountId(provider: string, providerAccountId: string): Promise<void> {
    return this.dao.deleteTokensByProviderAccountId(provider, providerAccountId);
  }

  async deleteTokensByProviderAccountIdOrUsername(
    provider: string,
    providerAccountId?: string,
    providerAccountUsername?: string,
    authType?: string
  ): Promise<void> {
    return this.dao.deleteTokensByProviderAccountIdOrUsername(
      provider,
      providerAccountId,
      providerAccountUsername,
      authType
    );
  }

  async setPrimaryAccount(userId: string, provider: string, providerAccountId: string): Promise<void> {
    return this.dao.setPrimaryAccount(userId, provider, providerAccountId);
  }

  async updateMetadataByProviderAccountId(
    provider: string,
    providerAccountId: string,
    metadata: Record<string, any>
  ): Promise<void> {
    return this.dao.updateMetadataByProviderAccountId(provider, providerAccountId, metadata);
  }

  async updateProviderAccountUsername(
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string
  ): Promise<void> {
    return this.dao.updateProviderAccountUsername(provider, providerAccountId, providerAccountUsername);
  }
}
