import { OAuthToken, type OAuthRefreshUpdate } from '../../../../../shared/domain/models/OAuthToken.js';

export interface OAuthTokenRepository {
  getTokens(userId: string, provider: string, providerAccountId?: string): Promise<OAuthToken[]>;
  storeTokens(token: Omit<OAuthToken, 'id' | 'createdAt' | 'updatedAt'>, replaceGrant?: boolean): Promise<OAuthToken>;
  storeTokensIfAbsent(token: Omit<OAuthToken, 'id' | 'createdAt' | 'updatedAt'>): Promise<{
    credential: OAuthToken;
    created: boolean;
  }>;
  findAllByUser(userId: string, provider?: string): Promise<OAuthToken[]>;
  findById(id: string): Promise<OAuthToken | null>;
  claimRefresh(id: string, expectedVersion: number, leaseToken: string, leaseExpiresAt: Date, now: Date): Promise<OAuthToken | null>;
  renewRefresh(id: string, expectedVersion: number, leaseToken: string, leaseExpiresAt: Date, now: Date): Promise<boolean>;
  completeRefresh(id: string, expectedVersion: number, leaseToken: string, tokens: OAuthRefreshUpdate, now: Date): Promise<OAuthToken | null>;
  rejectRefresh(id: string, expectedVersion: number, leaseToken: string, metadata: Record<string, any>, now: Date): Promise<OAuthToken | null>;
  markReconnectRequired(id: string, expectedVersion: number, metadata: Record<string, any>, now: Date): Promise<OAuthToken | null>;
  updateMetadata(id: string, expectedVersion: number, metadata: Record<string, any>, now: Date): Promise<OAuthToken | null>;
  releaseRefresh(id: string, leaseToken: string): Promise<void>;
  deleteTokens(userId: string, provider: string, providerAccountId: string): Promise<void>;
  deleteCredential(userId: string, credentialId: string): Promise<void>;
  setPrimaryAccount(userId: string, provider: string, providerAccountId: string): Promise<void>;
  deleteTokensByProviderAccountId(provider: string, providerAccountId: string): Promise<void>;
  deleteTokensByProviderAccountIdOrUsername(
    provider: string,
    providerAccountId?: string,
    providerAccountUsername?: string,
    authType?: string
  ): Promise<void>;
  updateMetadataByProviderAccountId(
    provider: string,
    providerAccountId: string,
    metadata: Record<string, any>
  ): Promise<void>;
  updateProviderAccountUsername(
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string
  ): Promise<void>;
}
