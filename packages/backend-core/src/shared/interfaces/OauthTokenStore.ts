import { OAuthTempState } from "../domain/models/OAuthTempState.js";
import { IntegrationAuthType, OAuthToken, type OAuthRefreshUpdate } from "../domain/models/OAuthToken.js";

export class OAuthRefreshInProgressError extends Error {
  constructor() {
    super("OAuth credential refresh is already in progress");
    this.name = "OAuthRefreshInProgressError";
  }
}

export class OAuthRefreshRejectedError extends Error {
  constructor(
    public readonly reason: string,
    public readonly credential?: OAuthToken,
    public readonly notificationOwner = false,
  ) {
    super("OAuth provider rejected the refresh credential");
    this.name = "OAuthRefreshRejectedError";
  }
}

export interface OAuthTokenStore {
  getTokens(userId: string, provider: string, providerAccountId?: string): Promise<OAuthToken[]>;
  storeTokens(userId: string, provider: string, providerAccountId: string, providerAccountUsername: string, tokens: OAuthTokens & { metadata?: Record<string, unknown> }, replaceGrant?: boolean): Promise<OAuthToken>;
  storeTokensIfAbsent(
    userId: string,
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string,
    tokens: OAuthTokens,
  ): Promise<{ credential: OAuthToken; created: boolean }>;
  findAllByUser(userId: string, provider?: string): Promise<OAuthToken[]>;
  refreshCredential(
    credential: OAuthToken,
    refresh: (credential: OAuthToken) => Promise<OAuthRefreshUpdate>,
  ): Promise<OAuthToken>;
  markReconnectRequired(credential: OAuthToken, reason: string): Promise<OAuthToken | null>;
  updateCredentialMetadata(
    credential: OAuthToken,
    metadata: Record<string, any>,
  ): Promise<OAuthToken | null>;
  deleteTokens(userId: string, provider: string, providerAccountId: string): Promise<void>;
  deleteCredential(userId: string, credentialId: string): Promise<void>;
  deleteTokensByProviderAccountId(provider: string, providerAccountId: string): Promise<void>;
  deleteTokensByProviderAccountIdOrUsername(
    provider: string,
    providerAccountId?: string,
    providerAccountUsername?: string,
    authType?: string
  ): Promise<void>;
  setPrimaryAccount(userId: string, provider: string, providerAccountId: string): Promise<void>;
  updateMetadataByProviderAccountId(
    provider: string,
    providerAccountId: string,
    metadata: Record<string, any>
  ): Promise<void>;
  updateProviderAccountUsername(provider: string, providerAccountId: string, providerAccountUsername: string): Promise<void>;
}

export interface OAuthTempStateStore {
  createTempState(
    userId: string,
    state: string,
    opts: OAuthTokenTempStateOptions
  ): Promise<void>;
  getTempState(state: string): Promise<OAuthTempState | null>;
  consumeTempState(state: string): Promise<OAuthTempState | null>;
  updateTempState(state: string, updates: Partial<OAuthTempState>): Promise<void>;
  deleteTempState(state: string): Promise<void>;
}

export interface OAuthTokens {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: Date;
  scopes?: string[];
}

export interface OAuthTokenTempStateOptions {
  codeVerifier?: string;
  redirectUri?: string;
  expiresAt: number;
  ip?: string;
  userAgent?: string;
  challenge?: string;
  txnId?: string;
  type?: IntegrationAuthType;
  continuation?: Record<string, unknown>;
}
