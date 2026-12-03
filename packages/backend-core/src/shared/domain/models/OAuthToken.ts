export type IntegrationAuthType = 'oauth' | 'app_oauth' | 'app_installation';

export interface IntegrationCredential {
  id: string;
  authType: IntegrationAuthType;
  userId: string;
  provider: string;
  providerAccountId: string;
  providerAccountUsername: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: Date;
  scopes?: string[];
  createdAt: Date;
  updatedAt: Date;
  isPrimary?: boolean;
  metadata?: Record<string, any>;
  credentialVersion?: number;
  refreshLeaseToken?: string | null;
  refreshLeaseExpiresAt?: Date | null;
}

export type OAuthToken = IntegrationCredential;

/** An omitted field keeps its stored value. A null expiry clears the previous access token's deadline. */
export type OAuthRefreshUpdate = Partial<Pick<OAuthToken, "accessToken" | "refreshToken" | "scopes" | "metadata">> & {
  expiresAt?: Date | null;
};
