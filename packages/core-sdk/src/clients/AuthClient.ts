import type { Transport } from '../transport';

export class ApiClientError extends Error {
  status?: number;
  code?: string;
  details?: unknown;
  retryable?: boolean;

  constructor(message: string, options: { status?: number; code?: string; details?: unknown; retryable?: boolean } = {}) {
    super(message);
    this.name = 'ApiClientError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.retryable = options.retryable;
  }
}

export interface TurnstileChallengeDetails {
  provider: 'turnstile';
  siteKey: string;
  action: string;
  errorCodes?: string[];
}

export async function createApiClientError(response: Response, fallbackMessage: string): Promise<ApiClientError> {
  let errorMessage = fallbackMessage;
  let errorCode: string | undefined;
  let errorDetails: unknown;
  let errorRetryable: boolean | undefined;
  let parsedStructuredError = false;

  try {
    const errorBody = await response.json();

    parsedStructuredError = typeof errorBody === 'object' && errorBody !== null;

    if (typeof errorBody?.error === 'string') {
      errorMessage = errorBody.error;
    } else if (typeof errorBody?.message === 'string') {
      errorMessage = errorBody.message;
    }

    if (typeof errorBody?.code === 'string') {
      errorCode = errorBody.code;
    }

    if (errorBody?.details !== undefined) {
      errorDetails = errorBody.details;
      if (typeof errorBody.details?.retryable === 'boolean') {
        errorRetryable = errorBody.details.retryable;
      }
    }

    if (typeof errorBody?.retryable === 'boolean') {
      errorRetryable = errorBody.retryable;
    }
  } catch {
    // Ignore body parsing failures and use the fallback message.
  }

  if (!parsedStructuredError && [500, 502, 503, 504].includes(response.status)) {
    errorMessage = 'The backend service is temporarily unavailable. Please try again.';
    errorCode = 'backend_unavailable';
    errorRetryable = true;
  }

  return new ApiClientError(errorMessage, {
    status: response.status,
    code: errorCode,
    details: errorDetails,
    retryable: errorRetryable,
  });
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  userId?: string;
  expiresAt?: string;
  scope?: string;
  session?: AuthorizationSessionSummary;
}

export interface AuthorizationSessionSummary {
  id: string;
  clientId: string;
  clientLabel: string;
  scopes: string[];
  assuranceLevel: string;
  authenticationProvider?: 'email' | 'passkey' | 'google' | 'msentra' | 'apple';
  authenticationAccountType?: 'organization' | 'personal';
  authenticationTenantId?: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  current: boolean;
}

export interface BrowserSessionResponse {
  session: AuthorizationSessionSummary;
  expiresIn?: number;
  csrfToken: string;
}

/** Fields required on the wire by each OAuth grant. */
export type OAuthTokenGrant =
  | { grant_type: 'authorization_code'; client_id: string; redirect_uri: string; code: string; code_verifier: string }
  | { grant_type: 'refresh_token'; client_id: string; refresh_token: string };

/** Also accepts existing clients that build a grant across several steps. */
export interface OAuthTokenRequest {
  grant_type: OAuthTokenGrant['grant_type'];
  client_id: string;
  code?: string;
  redirect_uri?: string;
  code_verifier?: string;
  refresh_token?: string;
}

export interface TotpLoginChallengeResponse {
  requiresTotp: true;
  challengeToken: string;
  expiresAt: string;
  primaryAuthMethod: 'password' | 'federated';
  backupCodesRemaining?: number;
}

export type AuthLoginResponse = BrowserSessionResponse | TotpLoginChallengeResponse;

export interface MsEntraLinkResponse {
  linked: true;
  provider: 'msentra';
  outcome?: 'linked' | 'already_linked';
  returnUri?: string;
}

export interface AuthCapabilities {
  methods: {
    email: { enabled: boolean };
    passkey: { enabled: boolean };
    microsoft: {
      enabled: boolean;
      authority: string;
      organizationalAccounts: boolean;
      personalAccounts: boolean;
    };
    apple: { enabled: boolean };
    google: {
      enabled: boolean;
      clientId?: string;
      redirectUri?: string;
      stateCookieDomain?: string;
    };
  };
  features: {
    accountEmailChange: { enabled: boolean };
    registrationEmailConfirmation: { enabled: boolean };
    passwordRecovery: { enabled: boolean };
  };
}

export type GoogleAuthPurpose = 'login' | 'identity_link' | 'self_service_verification';

export interface GoogleAuthChallengeResponse {
  challengeToken: string;
  nonce: string;
  expiresAt: string;
}

export type GoogleRedirectResult =
  | { kind: 'success' }
  | { kind: 'totp'; challenge: TotpLoginChallengeResponse }
  | { kind: 'error'; code: string; message: string };

export type IdentityLinkTokenResponse =
  | { flow: 'native_credential'; provider: 'msentra' | 'apple' | 'google'; linkToken: string; expiresAt: string }
  | { flow: 'provider_redirect'; provider: 'apple' | 'discord' | 'slack' | 'telegram'; authorizationUrl: string; expiresAt: string }
  | { flow: 'hosted_provider'; provider: 'msentra' | 'google'; authorizationUrl: string; expiresAt: string };

export type HostedPasskeyAccountAccessAction =
  | 'passkey_enrollment'
  | 'identity_linking'
  | 'account_email_change'
  | 'totp_disable'
  | 'totp_recovery_codes_regeneration';

export interface HostedPasskeyAccountAccessStartResponse {
  action: HostedPasskeyAccountAccessAction;
  actionToken: string;
  authorizationUrl: string;
  expiresAt: string;
}

export interface HostedPasskeyAccountAccessCompletionResponse {
  action: HostedPasskeyAccountAccessAction;
  returnUri: string;
}

export interface ExternalIdentityClaimTokenResponse {
  provider: string;
  claimToken: string;
  expiresAt: string;
  claimUrl: string;
}

export interface ExternalIdentityUnlinkTokenResponse {
  provider: string;
  unlinkToken: string;
  expiresAt: string;
  unlinkUrl: string;
}

export interface CompleteCliOAuthAuthorizationRequest {
  native_mode?: 'self_hosted';
  client_id: string;
  response_type: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  scope?: string;
  /** The server requires state when the authorization request is submitted. */
  state?: string;
  login_method?: 'email' | 'msentra' | 'apple' | 'google';
  prompt?: 'login';
}

export interface CompleteCliOAuthAuthorizationResponse {
  redirectTo: string;
}

export interface StartSelfServiceVerificationResponse {
  provider: 'msentra' | 'apple' | 'google';
  challengeToken: string;
  expiresAt: string;
  authorizationUrl?: string;
}

export interface CompleteSelfServiceVerificationResponse {
  provider: 'msentra' | 'apple' | 'google';
  providerUserId: string;
  verificationToken: string;
  expiresAt: string;
}

export interface PasskeyAuthenticatorSummary {
  id: string;
  type: string;
  nickname?: string;
  vendorName?: string;
  authenticatorName?: string;
  providerIcon?: string;
  providerLogoLight?: string;
  providerLogoDark?: string;
  deviceType?: string;
  backedUp?: boolean;
  transports?: string[];
  createdAt: string;
  lastUsedAt?: string;
}

export interface StartPasskeyEnrollmentResponse {
  challengeToken: string;
  expiresAt: string;
  options: Record<string, unknown>;
}

export type AdminAssuranceAction =
  | 'account_email_change'
  | 'admin_credential_management'
  | 'admin_role_change'
  | 'admin_user_deletion'
  | 'admin_allowlist_write'
  | 'admin_account_access_recovery_approval';

export interface CliOperationAuthorization {
  action: AdminAssuranceAction;
  expiresAt: string;
}

export interface StartCliOperationAuthorizationRequest {
  /** @deprecated The server derives the client from the authenticated session. */
  client_id?: 'gaia-admin-cli';
  action: AdminAssuranceAction;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: 'S256';
  state: string;
}

export interface StartCliOperationAuthorizationResponse {
  requestId: string;
  authorizationUrl: string;
  expiresIn: number;
}

export interface ExchangeCliOperationAuthorizationRequest {
  grant_type: 'authorization_code';
  client_id: 'gaia-admin-cli';
  redirect_uri: string;
  code: string;
  code_verifier: string;
}

export type PasskeyStepUpAction =
  | 'account_deletion'
  | 'account_email_change'
  | 'duplicate_resolution'
  | 'identity_linking'
  | 'totp_disable'
  | 'totp_recovery_codes_regeneration'
  | 'admin_account_access_recovery_approval'
  | 'admin_role_change'
  | 'admin_credential_management'
  | 'admin_user_deletion'
  | 'admin_allowlist_write';

export type AssuranceAction =
  | PasskeyStepUpAction
  | 'api_key_creation'
  | 'password_change';

export type AssuranceLevel = 'baseline' | 'elevated' | 'phishing_resistant';

export type AssuranceChallengeReason =
  | 'missing_auth'
  | 'api_key_disallowed'
  | 'principal_disallowed'
  | 'totp_disallowed'
  | 'auth_too_old'
  | 'insufficient_level';

export interface AssuranceChallengeDetails {
  action: AssuranceAction;
  requiredLevel: AssuranceLevel;
  currentLevel: AssuranceLevel;
  reason: AssuranceChallengeReason;
  maxAgeMinutes: number;
}

export const isAssuranceChallengeDetails = (value: unknown): value is AssuranceChallengeDetails => {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const details = value as Partial<AssuranceChallengeDetails>;

  return typeof details.action === 'string'
    && (details.requiredLevel === 'elevated' || details.requiredLevel === 'phishing_resistant')
    && (details.currentLevel === 'baseline'
      || details.currentLevel === 'elevated'
      || details.currentLevel === 'phishing_resistant')
    && typeof details.reason === 'string'
    && typeof details.maxAgeMinutes === 'number';
};

export interface StartPasskeyStepUpResponse {
  action: PasskeyStepUpAction;
  challengeToken: string;
  expiresAt: string;
  options: Record<string, unknown>;
}

export interface StartPasskeyLoginResponse {
  challengeToken: string;
  expiresAt: string;
  options: Record<string, unknown>;
}

export interface CompletePasskeyStepUpResponse {
  action: PasskeyStepUpAction;
  verificationToken: string;
  expiresAt: string;
  authenticatorId: string;
}

export interface TotpStatusResponse {
  enabled: boolean;
  enrolled: boolean;
  authenticatorId?: string;
  createdAt?: string;
  verifiedAt?: string;
  backupCodesEnabled: boolean;
  backupCodesRemaining: number;
}

export interface StartTotpEnrollmentResponse {
  challengeToken: string;
  expiresAt: string;
  secret: string;
  issuer: string;
  accountName: string;
  otpauthUri: string;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
  digits: number;
  periodSeconds: number;
}

export interface CompleteTotpEnrollmentResponse {
  authenticatorId: string;
  createdAt: string;
  verifiedAt: string;
  recoveryCodes: string[];
}

export interface RegenerateTotpRecoveryCodesResponse {
  recoveryCodes: string[];
}

export type TotpStepUpAction =
  | 'account_deletion'
  | 'account_email_change'
  | 'duplicate_resolution';

export interface StartTotpStepUpResponse {
  action: TotpStepUpAction;
  challengeToken: string;
  expiresAt: string;
  backupCodesRemaining?: number;
}

export interface CompleteTotpStepUpResponse {
  action: TotpStepUpAction;
  verificationToken: string;
  expiresAt: string;
  authenticatorId: string;
  method: 'totp' | 'backup_code';
}

export class AuthClient {
  constructor(protected readonly transport: Transport) {}

  async getCapabilities(): Promise<AuthCapabilities> {
    const response = await this.transport.request('/auth/capabilities', { method: 'GET' });

    if (!response.ok) throw await createApiClientError(response, 'Failed to load authentication capabilities.');

    return await response.json();
  }

  async createGoogleChallenge(
    purpose: GoogleAuthPurpose,
    options: { authorizationToken?: string; accessToken?: string } = {},
  ): Promise<GoogleAuthChallengeResponse> {
    const response = await this.transport.request('/auth/google/challenges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purpose, authorizationToken: options.authorizationToken }),
    }, options.accessToken);

    if (!response.ok) throw await createApiClientError(response, 'Failed to start Google authentication.');

    return await response.json();
  }

  async completeGoogle(input: {
    purpose: GoogleAuthPurpose;
    challengeToken: string;
    nonce: string;
    credential: string;
    authorizationToken?: string;
    accessToken?: string;
  }): Promise<AuthLoginResponse | { linked: true; provider: 'google' } | CompleteSelfServiceVerificationResponse> {
    const response = await this.transport.request('/auth/google/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        purpose: input.purpose,
        challengeToken: input.challengeToken,
        nonce: input.nonce,
        credential: input.credential,
        authorizationToken: input.authorizationToken,
      }),
    }, input.accessToken);

    if (!response.ok) throw await createApiClientError(response, 'Google authentication failed.');

    return await response.json();
  }

  async consumeGoogleRedirectResult(): Promise<GoogleRedirectResult> {
    const response = await this.transport.request('/auth/google/redirect-result', { method: 'POST' });

    if (!response.ok) throw await createApiClientError(response, 'Google sign-in result is unavailable.');

    return await response.json();
  }

  async loginWithMsal(msalAccessToken: string): Promise<AuthLoginResponse> {
    const response = await this.transport.request('/auth/verify', {
      method: 'GET',
      headers: {},
    }, msalAccessToken);

    if (!response.ok) {
      throw await createApiClientError(response, 'Backend authentication failed');
    }

    return await response.json();
  }

  async loginWithCredentials(email: string, password: string): Promise<AuthLoginResponse> {
    const body = { email, password };

    const response = await this.transport.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Error during local authentication: ${response.status}`);
    }

    return await response.json();
  }

  async startPasskeyLogin(): Promise<StartPasskeyLoginResponse> {
    const response = await this.transport.request('/auth/passkeys/login/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Error starting passkey sign-in: ${response.status}`);
    }

    return await response.json();
  }

  async completePasskeyLogin(challengeToken: string, responsePayload: Record<string, unknown>): Promise<BrowserSessionResponse> {
    const response = await this.transport.request('/auth/passkeys/login/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeToken, response: responsePayload }),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Error completing passkey sign-in: ${response.status}`);
    }

    return await response.json();
  }

  async completeTotpLogin(challengeToken: string, code: string): Promise<BrowserSessionResponse> {
    const response = await this.transport.request('/auth/totp/login/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeToken, code }),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Error completing authenticator app sign-in: ${response.status}`);
    }

    return await response.json();
  }

  async getTotpStatus(accessToken?: string): Promise<TotpStatusResponse> {
    const response = await this.transport.request('/auth/totp/status', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error loading authenticator app status: ${response.status}`);
    }

    return await response.json();
  }

  async startTotpEnrollment(accessToken?: string): Promise<StartTotpEnrollmentResponse> {
    const response = await this.transport.request('/auth/totp/enrollment/start', {
      method: 'POST',
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error starting authenticator app enrollment: ${response.status}`);
    }

    return await response.json();
  }

  async completeTotpEnrollment(challengeToken: string, code: string, accessToken?: string): Promise<CompleteTotpEnrollmentResponse> {
    const response = await this.transport.request('/auth/totp/enrollment/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ challengeToken, code }),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error completing authenticator app enrollment: ${response.status}`);
    }

    return await response.json();
  }

  async disableTotp(accessToken?: string, passkeyVerificationToken?: string): Promise<void> {
    const response = await this.transport.request('/auth/totp', {
      method: 'DELETE',
      headers: {
        ...(passkeyVerificationToken ? { 'x-passkey-verification-token': passkeyVerificationToken } : {}),
      },
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error disabling authenticator app verification: ${response.status}`);
    }
  }

  async regenerateTotpRecoveryCodes(accessToken?: string, passkeyVerificationToken?: string): Promise<RegenerateTotpRecoveryCodesResponse> {
    const response = await this.transport.request('/auth/totp/recovery-codes/regenerate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(passkeyVerificationToken ? { passkeyVerificationToken } : {}),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error regenerating authenticator recovery codes: ${response.status}`);
    }

    return await response.json();
  }

  async startTotpStepUp(action: TotpStepUpAction, accessToken?: string): Promise<StartTotpStepUpResponse> {
    const response = await this.transport.request('/auth/totp/step-up/start', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action }),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error starting authenticator app verification: ${response.status}`);
    }

    return await response.json();
  }

  async completeTotpStepUp(action: TotpStepUpAction, challengeToken: string, code: string, accessToken?: string): Promise<CompleteTotpStepUpResponse> {
    const response = await this.transport.request('/auth/totp/step-up/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action, challengeToken, code }),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error completing authenticator app verification: ${response.status}`);
    }

    return await response.json();
  }

  async logout(): Promise<void> {
    const response = await this.transport.request('/auth/logout', {
      method: 'POST',
    });

    if (response.ok || response.status === 401 || response.status === 403) {
      return;
    }

    let errorMessage = 'Error during logout';

    try {
      const errorBody = await response.json();
      if (errorBody?.error) {
        errorMessage = `Error during logout: ${response.status} ${errorBody.error}`;
      }
    } catch {
      // Ignore body parsing failures and fall back to the generic logout error.
    }

    throw new Error(errorMessage);
  }

  async forgotPassword(email: string, turnstileToken?: string): Promise<void> {
    const response = await this.transport.request('/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, turnstileToken }),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Error sending password reset email: ${response.status}`);
    }
  }

  async resetPassword(token: string, newPassword: string): Promise<void> {
    const response = await this.transport.request('/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password: newPassword }),
    });

    if (!response.ok) {
      const errorMsg = await response.json();
      throw new Error(`Error resetting password: ${errorMsg.error}`);
    }
  }

  async startSelfServiceVerification(provider: 'msentra' | 'apple' | 'google', options: { accessToken?: string; redirectUri?: string } = {}): Promise<StartSelfServiceVerificationResponse> {
    const response = await this.transport.request('/auth/self-service-verification/start', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ provider, redirectUri: options.redirectUri }),
    }, options.accessToken);

    if (!response.ok) {
      const errorMsg = await response.json();
      throw new Error(`Error starting self-service verification: ${response.status} ${errorMsg.error}`);
    }

    return await response.json();
  }

  async completeMsalSelfServiceVerification(msalAccessToken: string, challengeToken: string): Promise<CompleteSelfServiceVerificationResponse> {
    const response = await this.transport.request('/auth/self-service-verification/msentra/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ challengeToken }),
    }, msalAccessToken);

    if (!response.ok) {
      const errorMsg = await response.json();
      throw new Error(`Error completing Microsoft verification: ${response.status} ${errorMsg.error}`);
    }

    return await response.json();
  }

  async startPasskeyEnrollment(options: { accessToken?: string; nickname?: string } = {}): Promise<StartPasskeyEnrollmentResponse> {
    const response = await this.transport.request('/auth/passkeys/enrollment/start', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ nickname: options.nickname }),
    }, options.accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error starting passkey enrollment: ${response.status}`);
    }

    return await response.json();
  }

  async completePasskeyEnrollment(challengeToken: string, responsePayload: Record<string, unknown>, accessToken?: string): Promise<PasskeyAuthenticatorSummary> {
    const response = await this.transport.request('/auth/passkeys/enrollment/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ challengeToken, response: responsePayload }),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error completing passkey enrollment: ${response.status}`);
    }

    return await response.json();
  }

  async startPasskeyStepUp(action: PasskeyStepUpAction, accessToken?: string): Promise<StartPasskeyStepUpResponse> {
    const response = await this.transport.request('/auth/passkeys/step-up/start', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action }),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error starting passkey verification: ${response.status}`);
    }

    return await response.json();
  }

  async completePasskeyStepUp(action: PasskeyStepUpAction, challengeToken: string, responsePayload: Record<string, unknown>, accessToken?: string): Promise<CompletePasskeyStepUpResponse> {
    const response = await this.transport.request('/auth/passkeys/step-up/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action, challengeToken, response: responsePayload }),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error completing passkey verification: ${response.status}`);
    }

    return await response.json();
  }

  async createIdentityLinkToken(provider: 'msentra' | 'apple' | 'google' | 'discord' | 'slack' | 'telegram', options: { accessToken?: string; redirectUri?: string; targetUserId?: string; passkeyVerificationToken?: string } = {}): Promise<IdentityLinkTokenResponse> {
    const response = await this.transport.request('/auth/link-tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        provider,
        redirectUri: options.redirectUri,
        targetUserId: options.targetUserId,
        passkeyVerificationToken: options.passkeyVerificationToken,
      }),
    }, options.accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error creating identity link token: ${response.status}`);
    }

    return await response.json();
  }

  async completeMsalLink(msalAccessToken: string, linkToken: string): Promise<MsEntraLinkResponse> {
    const response = await this.transport.request('/auth/link/msentra/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ linkToken }),
    }, msalAccessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error linking Microsoft account: ${response.status}`);
    }

    return await response.json();
  }

  async completeExternalIdentityClaim(claimToken: string, accessToken?: string): Promise<void> {
    const response = await this.transport.request('/auth/external-links/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ claimToken }),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error linking external account: ${response.status}`);
    }
  }

  async completeExternalIdentityUnlink(unlinkToken: string, options: { accessToken?: string; passkeyVerificationToken?: string } = {}): Promise<void> {
    const response = await this.transport.request('/auth/external-unlinks/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        unlinkToken,
        passkeyVerificationToken: options.passkeyVerificationToken,
      }),
    }, options.accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error unlinking external account: ${response.status}`);
    }
  }

  async completeCliOAuthAuthorization(
    request: CompleteCliOAuthAuthorizationRequest,
    accessToken?: string,
  ): Promise<CompleteCliOAuthAuthorizationResponse> {
    const response = await this.transport.request('/oauth/authorize/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error completing CLI authorization: ${response.status}`);
    }

    return await response.json();
  }

  async exchangeOAuthToken(request: OAuthTokenRequest): Promise<TokenResponse> {
    const body = new URLSearchParams();

    for (const [key, value] of Object.entries(request)) {
      if (value !== undefined) body.set(key, value);
    }

    const response = await this.transport.request('/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!response.ok) throw await createApiClientError(response, 'OAuth token exchange failed');

    return await response.json();
  }

  async createHostedPasskeyAccountAccess(
    action: HostedPasskeyAccountAccessAction,
    redirectUri: string,
    accessToken?: string,
    nickname?: string,
  ): Promise<HostedPasskeyAccountAccessStartResponse> {
    const response = await this.transport.request('/auth/passkeys/account-access/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, redirectUri, nickname }),
    }, accessToken);

    if (!response.ok) {
      throw await createApiClientError(response, `Error creating hosted passkey Account Access: ${response.status}`);
    }

    return await response.json();
  }

  async startHostedPasskeyAccountAccess(actionToken: string, nickname?: string): Promise<StartPasskeyEnrollmentResponse | StartPasskeyStepUpResponse> {
    const response = await this.transport.request('/auth/passkeys/account-access/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actionToken, nickname }),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Error starting hosted passkey Account Access: ${response.status}`);
    }

    return await response.json();
  }

  async completeHostedPasskeyAccountAccess(actionToken: string, challengeToken: string, responsePayload: Record<string, unknown>): Promise<HostedPasskeyAccountAccessCompletionResponse> {
    const response = await this.transport.request('/auth/passkeys/account-access/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actionToken, challengeToken, response: responsePayload }),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Error completing hosted passkey Account Access: ${response.status}`);
    }

    return await response.json();
  }

  async completeGoogleHostedLink(input: { linkToken: string; nonce: string; credential: string }): Promise<{ linked: true; provider: 'google'; returnUri: string }> {
    const response = await this.transport.request('/auth/google/hosted-link/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Error completing hosted Google identity link: ${response.status}`);
    }

    return await response.json();
  }

  async completeGoogleNativeLink(credential: string, linkToken: string, accessToken?: string): Promise<{ linked: true; provider: 'google' }> {
    const response = await this.transport.request('/auth/google/native-link/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential, linkToken }),
    }, accessToken);

    if (!response.ok) throw await createApiClientError(response, `Error linking Google account: ${response.status}`);

    return await response.json();
  }

  async completeAppleNativeLink(input: { idToken: string; nonce: string; linkToken: string; name?: string; accessToken?: string }): Promise<{ linked: true; provider: 'apple' }> {
    const response = await this.transport.request('/auth/apple/native-link/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: input.idToken, nonce: input.nonce, linkToken: input.linkToken, name: input.name }),
    }, input.accessToken);

    if (!response.ok) throw await createApiClientError(response, `Error linking Apple account: ${response.status}`);

    return await response.json();
  }

  async revokeOAuthToken(token: string, clientId: string): Promise<void> {
    const body = new URLSearchParams({ token, client_id: clientId });
    const response = await this.transport.request('/oauth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!response.ok) throw await createApiClientError(response, 'OAuth token revocation failed');
  }

  async getCurrentSession(): Promise<BrowserSessionResponse> {
    const response = await this.transport.request('/auth/session', { method: 'GET' });

    if (!response.ok) throw await createApiClientError(response, 'No active session');

    return await response.json();
  }

  async listSessions(): Promise<{ sessions: AuthorizationSessionSummary[] }> {
    const response = await this.transport.request('/auth/sessions', { method: 'GET' });

    if (!response.ok) throw await createApiClientError(response, 'Failed to list sessions');

    return await response.json();
  }

  async revokeSession(sessionId: string): Promise<void> {
    const response = await this.transport.request(`/auth/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    if (!response.ok && response.status !== 204) throw await createApiClientError(response, 'Failed to revoke session');
  }

  async revokeOtherSessions(): Promise<{ revoked: number }> {
    const response = await this.transport.request('/auth/sessions/revoke-others', { method: 'POST' });

    if (!response.ok) throw await createApiClientError(response, 'Failed to revoke other sessions');

    return await response.json();
  }

  async revokeAllSessions(): Promise<{ revoked: number }> {
    const response = await this.transport.request('/auth/sessions/revoke-all', { method: 'POST' });

    if (!response.ok) throw await createApiClientError(response, 'Failed to revoke all sessions');

    return await response.json();
  }

  async startCliOperationAuthorization(
    request: StartCliOperationAuthorizationRequest,
    accessToken?: string,
  ): Promise<StartCliOperationAuthorizationResponse> {
    const { action, redirect_uri, code_challenge, code_challenge_method, state } = request;
    const response = await this.transport.request('/oauth/operation-authorizations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, redirect_uri, code_challenge, code_challenge_method, state }),
    }, accessToken);

    if (!response.ok) throw await createApiClientError(response, 'Failed to start operation authorization');

    return await response.json();
  }

  async getCliOperationAuthorization(requestId: string, accessToken?: string): Promise<CliOperationAuthorization> {
    const response = await this.transport.request(`/oauth/operation-authorizations/${encodeURIComponent(requestId)}`, {
      method: 'GET',
    }, accessToken);

    if (!response.ok) throw await createApiClientError(response, 'Failed to load operation authorization');

    return await response.json();
  }

  async completeCliOperationAuthorization(
    requestId: string,
    passkeyVerificationToken?: string,
    accessToken?: string,
  ): Promise<{ redirectTo: string }> {
    const response = await this.transport.request(`/oauth/operation-authorizations/${encodeURIComponent(requestId)}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passkeyVerificationToken }),
    }, accessToken);

    if (!response.ok) throw await createApiClientError(response, 'Failed to complete operation authorization');

    return await response.json();
  }

  async exchangeCliOperationAuthorization(
    request: ExchangeCliOperationAuthorizationRequest,
  ): Promise<{ verificationToken: string; action: AdminAssuranceAction; expiresIn: number }> {
    const response = await this.transport.request('/oauth/operation-authorizations/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });

    if (!response.ok) throw await createApiClientError(response, 'Failed to exchange operation authorization');

    return await response.json();
  }
}

export { AuthClient as AuthService };
