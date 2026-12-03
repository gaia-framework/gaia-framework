import type { HttpOperationExamples } from '../../../../../../../shared/http/openapi/contractExamples.js';

const at = '2026-10-23T12:00:00.000Z';
const expiresAt = '2026-10-23T12:05:00.000Z';
const challengeToken = 'synthetic-challenge-token-00000000000000000000';
const nonce = 'synthetic-nonce-000000000000000000000000000000';
const linkToken = 'synthetic-link-token-000000000000000000000000';
export const sessionExample = {
  id: 'session-example',
  clientId: 'gaia-web',
  clientLabel: 'GAIA Web',
  scopes: ['gaia:api'],
  assuranceLevel: 'baseline',
  authenticationProvider: 'email',
  createdAt: at,
  lastUsedAt: at,
  expiresAt: '2026-10-24T12:00:00.000Z',
  current: true,
};
export const browserSessionExample = { session: sessionExample, expiresIn: 900, csrfToken: 'synthetic-csrf-token' };
export const oauthTokenExample = {
  access_token: 'synthetic-access-token',
  token_type: 'Bearer',
  expires_in: 900,
  refresh_token: 'synthetic-refresh-token',
  scope: 'gaia:api',
  session: { ...sessionExample, clientId: 'gaia-cli', clientLabel: 'GAIA CLI' },
};
const authentication = {
  id: 'c3ludGhldGljLWNyZWRlbnRpYWw',
  rawId: 'c3ludGhldGljLWNyZWRlbnRpYWw',
  type: 'public-key',
  clientExtensionResults: {},
  response: {
    clientDataJSON: 'c3ludGhldGljLWNsaWVudC1kYXRh',
    authenticatorData: 'c3ludGhldGljLWF1dGhlbnRpY2F0b3ItZGF0YQ',
    signature: 'c3ludGhldGljLXNpZ25hdHVyZQ',
  },
};
const registration = {
  ...authentication,
  response: {
    clientDataJSON: authentication.response.clientDataJSON,
    attestationObject: 'c3ludGhldGljLWF0dGVzdGF0aW9u',
    transports: ['internal'],
  },
};
const challenge = {
  challengeToken,
  expiresAt,
  options: {
    challenge: 'c3ludGhldGljLWNoYWxsZW5nZQ',
    rpId: 'gaia.example',
    timeout: 60000,
    userVerification: 'required',
    allowCredentials: [{ id: authentication.id, type: 'public-key', transports: ['internal'] }],
  },
};
const enrollment = {
  challengeToken,
  expiresAt,
  options: {
    rp: { name: 'GAIA', id: 'gaia.example' },
    user: { id: 'dXNlci1leGFtcGxl', name: 'alex@example.com', displayName: 'Alex Example' },
    challenge: 'c3ludGhldGljLWNoYWxsZW5nZQ',
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    attestation: 'none',
  },
};
const verification = {
  verificationToken: 'synthetic-verification-token',
  expiresAt,
  authenticatorId: 'authenticator-example',
};
const proof = { passkeyVerificationToken: verification.verificationToken };
const code = { challengeToken, code: '123456' };
const linked = (provider: string) => ({ linked: true, provider, returnUri: 'https://gaia.example/account/access' });
const selfService = {
  provider: 'msentra',
  providerUserId: 'provider-user-example',
  verificationToken: verification.verificationToken,
  expiresAt,
};

/** Synthetic protocol shapes only: these tokens and WebAuthn bytes cannot authenticate. */
export const authExamples: Record<string, HttpOperationExamples> = {
  authGetCapabilities: {
    response: {
      methods: {
        email: { enabled: true },
        passkey: { enabled: true },
        microsoft: {
          enabled: false,
          authority: 'https://login.microsoftonline.com/common',
          organizationalAccounts: true,
          personalAccounts: false,
        },
        apple: { enabled: false },
        google: { enabled: true, clientId: 'synthetic-client.apps.googleusercontent.com' },
      },
      features: {
        accountEmailChange: { enabled: true },
        registrationEmailConfirmation: { enabled: true },
        passwordRecovery: { enabled: true },
      },
    },
  },
  authLoginWithEmail: {
    request: { email: 'alex@example.com', password: 'synthetic-example-password' },
    response: browserSessionExample,
  },
  authVerifyMicrosoftIdentity: { response: oauthTokenExample },
  authCompleteMicrosoftIdentityLink: { request: { linkToken }, response: linked('msentra') },
  authCompleteMicrosoftSelfServiceVerification: { request: { challengeToken }, response: selfService },
  authCreateGoogleChallenge: { request: { purpose: 'login' }, response: { challengeToken, nonce, expiresAt } },
  authCompleteGoogleChallenge: {
    request: { purpose: 'login', challengeToken, nonce, credential: 'synthetic-google-id-token' },
    response: browserSessionExample,
  },
  authCompleteGoogleRedirect: {
    request: {
      credential: 'synthetic-google-id-token',
      g_csrf_token: 'synthetic-double-submit-token',
      state: `${challengeToken}.${nonce}`,
    },
  },
  authConsumeGoogleRedirectResult: { response: { kind: 'success' } },
  authCompleteGoogleNativeLink: {
    request: { linkToken, credential: 'synthetic-google-id-token' },
    response: linked('google'),
  },
  authCompleteGoogleHostedLink: {
    request: { linkToken, nonce, credential: 'synthetic-google-id-token' },
    response: linked('google'),
  },
  authLoginWithApple: { request: { idToken: 'synthetic-apple-id-token' }, response: oauthTokenExample },
  authCompleteAppleNativeLink: {
    request: { linkToken, idToken: 'synthetic-apple-id-token', nonce },
    response: linked('apple'),
  },
  authHandleAppleCallback: {
    request: { code: 'synthetic-apple-code', state: 'synthetic-apple-state' },
    response: oauthTokenExample,
  },
  authStartPasskeyLogin: { request: {}, response: challenge },
  authCompletePasskeyLogin: { request: { challengeToken, response: authentication }, response: browserSessionExample },
  authCompleteTotpLogin: { request: code, response: browserSessionExample },
  authLogout: {
    request: { refresh_token: 'synthetic-refresh-token' },
    response: { message: 'Logged out successfully' },
  },
  authRefreshBrowserSession: { response: browserSessionExample },
  authIssueWebsocketRenewal: {
    request: { challenge: 'synthetic-socket-challenge' },
    response: { grant: 'synthetic-connection-bound-grant', expiresAt: 1792756860000 },
  },
  authGetCurrentSession: { response: browserSessionExample },
  authListSessions: { response: { sessions: [sessionExample] } },
  authRevokeOtherSessions: { response: { revoked: 2 } },
  authRevokeAllSessions: { response: { revoked: 3 } },
  authConfirmEmail: { response: 'Email confirmed successfully' },
  authRequestPasswordReset: {
    request: { email: 'alex@example.com' },
    response: { message: 'If the account exists, a password reset email has been sent.' },
  },
  authResetPassword: {
    request: { token: 'synthetic-email-reset-token', password: 'synthetic-new-password' },
    response: { message: 'Password reset successfully' },
  },
  authStartSelfServiceVerification: {
    request: { provider: 'google', redirectUri: 'https://gaia.example/account/access' },
    response: {
      provider: 'google',
      challengeToken,
      expiresAt,
      authorizationUrl: 'https://gaia.example/account/verify?token=synthetic',
    },
  },
  authGetTotpStatus: {
    response: {
      enabled: true,
      enrolled: true,
      authenticatorId: 'authenticator-example',
      createdAt: at,
      verifiedAt: at,
      backupCodesEnabled: true,
      backupCodesRemaining: 8,
    },
  },
  authStartTotpEnrollment: {
    response: {
      challengeToken,
      expiresAt,
      secret: 'JBSWY3DPEHPK3PXP',
      issuer: 'GAIA Example',
      accountName: 'alex@example.com',
      otpauthUri: 'otpauth://totp/GAIA%20Example:alex%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=GAIA%20Example',
      algorithm: 'SHA1',
      digits: 6,
      periodSeconds: 30,
    },
  },
  authCompleteTotpEnrollment: {
    request: code,
    response: {
      authenticatorId: 'authenticator-example',
      createdAt: at,
      verifiedAt: at,
      recoveryCodes: ['synthetic-recovery-code-01', 'synthetic-recovery-code-02'],
    },
  },
  authDisableTotp: {},
  authRegenerateTotpRecoveryCodes: {
    request: proof,
    response: { recoveryCodes: ['synthetic-recovery-code-03', 'synthetic-recovery-code-04'] },
  },
  authStartPasskeyEnrollment: { request: { nickname: 'Example laptop' }, response: enrollment },
  authCompletePasskeyEnrollment: {
    request: { challengeToken, response: registration },
    response: {
      id: 'authenticator-example',
      type: 'passkey',
      nickname: 'Example laptop',
      transports: ['internal'],
      backedUp: true,
      deviceType: 'multiDevice',
      createdAt: at,
    },
  },
  authCreateHostedPasskeyAccountAccess: {
    request: { action: 'passkey_enrollment', redirectUri: 'https://gaia.example/account/access' },
    response: {
      action: 'passkey_enrollment',
      actionToken: 'synthetic-action-token',
      authorizationUrl: 'https://gaia.example/account/passkeys?token=synthetic',
      expiresAt,
    },
  },
  authStartHostedPasskeyAccountAccess: {
    request: { actionToken: 'synthetic-action-token', nickname: 'Example laptop' },
    response: enrollment,
  },
  authCompleteHostedPasskeyAccountAccess: {
    request: { actionToken: 'synthetic-action-token', challengeToken, response: registration },
    response: { action: 'passkey_enrollment', returnUri: 'https://gaia.example/account/access' },
  },
  authStartTotpStepUp: {
    request: { action: 'account_deletion' },
    response: { action: 'account_deletion', challengeToken, expiresAt, backupCodesRemaining: 8 },
  },
  authCompleteTotpStepUp: {
    request: { ...code, action: 'account_deletion' },
    response: { ...verification, action: 'account_deletion', method: 'totp' },
  },
  authStartPasskeyStepUp: {
    request: { action: 'identity_linking' },
    response: { ...challenge, action: 'identity_linking' },
  },
  authCompletePasskeyStepUp: {
    request: { action: 'identity_linking', challengeToken, response: authentication },
    response: { ...verification, action: 'identity_linking' },
  },
  authCreateIdentityLinkToken: {
    request: { provider: 'google', redirectUri: 'https://gaia.example/account/access', ...proof },
    response: { flow: 'native_credential', provider: 'google', linkToken, expiresAt },
  },
  authExchangeExternalUserSession: {
    request: { provider: 'discord', providerUserId: '123456789012345678' },
    response: {
      linked: true,
      user: { id: 'user-example' },
      access_token: 'synthetic-delegated-access-token',
      token_type: 'bearer',
      expires_in: 900,
    },
  },
  authCreateExternalIdentityClaim: {
    request: { provider: 'discord', providerUserId: '123456789012345678' },
    response: {
      provider: 'discord',
      claimToken: 'synthetic-claim-token',
      expiresAt,
      claimUrl: 'https://gaia.example/account/claim?token=synthetic',
    },
  },
  authCompleteExternalIdentityClaim: {
    request: { claimToken: 'synthetic-claim-token' },
    response: { message: 'External identity linked successfully' },
  },
  authCreateExternalIdentityUnlink: {
    request: { provider: 'discord', providerUserId: '123456789012345678' },
    response: {
      provider: 'discord',
      unlinkToken: 'synthetic-unlink-token',
      expiresAt,
      unlinkUrl: 'https://gaia.example/account/unlink?token=synthetic',
    },
  },
  authCompleteExternalIdentityUnlink: {
    request: { unlinkToken: 'synthetic-unlink-token' },
    response: { message: 'External identity unlinked successfully' },
  },
};

const authorize = {
  client_id: 'gaia-cli',
  response_type: 'code',
  redirect_uri: 'http://127.0.0.1:45817/callback',
  code_challenge: 'synthetic-pkce-sha256-challenge',
  code_challenge_method: 'S256',
  scope: 'gaia:api',
  state: 'synthetic-oauth-state-0001',
};
const codeExchange = {
  grant_type: 'authorization_code',
  client_id: 'gaia-cli',
  redirect_uri: authorize.redirect_uri,
  code: 'synthetic-authorization-code',
  code_verifier: 'synthetic-pkce-verifier-000000000000000000000000',
};
export const oauthExamples: Record<string, HttpOperationExamples> = {
  oauthCompleteAuthorization: {
    request: authorize,
    response: { redirectTo: `${authorize.redirect_uri}?code=synthetic-authorization-code&state=${authorize.state}` },
  },
  oauthExchangeToken: { request: codeExchange, response: oauthTokenExample },
  oauthRevokeToken: {
    request: { token: 'synthetic-refresh-token', token_type_hint: 'refresh_token', client_id: 'gaia-cli' },
  },
  oauthStartOperationAuthorization: {
    request: {
      action: 'admin_role_change',
      redirect_uri: authorize.redirect_uri,
      code_challenge: authorize.code_challenge,
      code_challenge_method: 'S256',
      state: authorize.state,
    },
    response: {
      requestId: 'authorization-example',
      authorizationUrl: 'https://gaia.example/authorize/operation?id=authorization-example',
      expiresIn: 300,
    },
  },
  oauthGetOperationAuthorization: { response: { action: 'admin_role_change', expiresAt } },
  oauthCompleteOperationAuthorization: {
    request: proof,
    response: { redirectTo: `${authorize.redirect_uri}?code=synthetic-operation-code&state=${authorize.state}` },
  },
  oauthExchangeOperationAuthorization: {
    request: codeExchange,
    response: {
      verificationToken: 'synthetic-operation-verification-token',
      action: 'admin_role_change',
      expiresIn: 300,
    },
  },
};
