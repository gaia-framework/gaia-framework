import { IntegrationAuthType } from "./OAuthToken.js";

export interface OAuthTempState {
  state: string;
  userId: string;
  challenge?: string;
  codeVerifier?: string;
  redirectUri?: string;
  expiresAt: number;
  ip?: string;
  userAgent?: string;
  txnId?: string;
  createdAt: Date;
  type?: IntegrationAuthType;
  continuation?: Record<string, unknown>;
}
