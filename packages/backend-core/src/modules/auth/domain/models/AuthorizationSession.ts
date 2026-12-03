import type { AssuranceLevel, AssuranceMethod } from "../../../../core/domain/models/Assurance.js";

export const AUTHENTICATION_PROVIDERS = ['email', 'passkey', 'google', 'msentra', 'apple'] as const;
export type AuthenticationProvider = typeof AUTHENTICATION_PROVIDERS[number];
export type MicrosoftAuthenticationAccountType = 'organization' | 'personal';

const MICROSOFT_TENANT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function hasValidAuthenticationProvenance(input: {
  authenticationProvider?: AuthenticationProvider;
  authenticationAccountType?: MicrosoftAuthenticationAccountType;
  authenticationTenantId?: string;
}): boolean {
  if (input.authenticationProvider !== 'msentra') {
    return input.authenticationAccountType === undefined && input.authenticationTenantId === undefined;
  }
  return (
    (input.authenticationAccountType === 'organization' || input.authenticationAccountType === 'personal')
    && typeof input.authenticationTenantId === 'string'
    && MICROSOFT_TENANT_ID_PATTERN.test(input.authenticationTenantId)
  );
}

export interface AuthorizationSession {
  id: string;
  userId: string;
  clientId: string;
  scopes: string[];
  assuranceLevel: AssuranceLevel;
  authenticationMethods: AssuranceMethod[];
  authenticationProvider?: AuthenticationProvider;
  authenticationAccountType?: MicrosoftAuthenticationAccountType;
  authenticationTenantId?: string;
  authenticatedAt: Date;
  authSessionVersion: number;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  lastRefreshedAt: Date;
  lastUsedAt: Date;
  revokedAt?: Date;
  revocationReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthorizationSessionSummary {
  id: string;
  clientId: string;
  clientLabel: string;
  scopes: string[];
  assuranceLevel: AssuranceLevel;
  authenticationProvider?: AuthenticationProvider;
  authenticationAccountType?: MicrosoftAuthenticationAccountType;
  authenticationTenantId?: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  current: boolean;
}

export interface AuthorizationTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
  session: AuthorizationSessionSummary;
}
