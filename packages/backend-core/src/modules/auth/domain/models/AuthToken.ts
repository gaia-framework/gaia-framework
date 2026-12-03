export type AuthTokenType = "password_reset" | "email_confirmation" | "identity_link" | "identity_claim" | "identity_unlink" | "account_recovery" | "account_access_recovery" | "self_service_verification" | "self_service_verification_challenge" | "passkey_enrollment_challenge" | "passkey_step_up_challenge" | "passkey_step_up_verification" | "passkey_login_challenge" | "totp_enrollment_challenge" | "totp_login_challenge" | "totp_step_up_challenge" | "totp_step_up_verification" | "cli_operation_authorization";

export interface AuthTokenMetadata {
  provider?: string;
  providerUserId?: string;
  redirectUri?: string;
  initiatedByUserId?: string;
  sourceSessionId?: string;
  sourceClientId?: string;
  returnTargetKind?: 'native_client' | 'redirect_uri';
  externalProviderUserId?: string;
  externalUsername?: string;
  scheduledDeletionAt?: string;
  recoveryRequestId?: string;
  requestedAction?: string;
  webauthnChallenge?: string;
  authenticatorId?: string;
  credentialId?: string;
  passkeyNickname?: string;
  totpSecretEncrypted?: string;
  totpAccountName?: string;
  primaryAuthMethod?: string;
  authenticationProvider?: 'email' | 'passkey' | 'google' | 'msentra' | 'apple';
  authenticationAccountType?: 'organization' | 'personal';
  authenticationTenantId?: string;
  backupCodeHash?: string;
  clientId?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  scopes?: string[];
  tokenPurpose?: 'oauth_code' | 'operation_request' | 'operation_code' | 'operation_verification';
  operationRequestId?: string;
  assuranceLevel?: string;
  authMethods?: string[];
  authenticatedAt?: string;
  state?: string;
}

export interface AuthToken {
  id: string;
  userId: string | null;
  tokenHash: Buffer;
  type: AuthTokenType;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
  requestedIp?: string | null;
  requestedUserAgent?: string | null;
  consumedIp?: string | null;
  consumedUserAgent?: string | null;
  metadata?: AuthTokenMetadata | null;
  createdAt: Date;
}
