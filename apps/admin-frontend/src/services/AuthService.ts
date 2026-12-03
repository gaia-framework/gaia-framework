import {
  ApiClientError as SharedApiClientError,
  GaiaFrameworkClient,
  completePasskeyStepUpFlow,
  consumePostLoginRedirect,
  createApiClientError,
  getPasskeyLoginErrorMessage,
  persistCurrentRouteAsPostLoginRedirect,
  persistPostLoginRedirect,
} from '@gaia-framework/browser-sdk';
export const ApiClientError = SharedApiClientError;
export { completePasskeyStepUpFlow, consumePostLoginRedirect, createApiClientError, getPasskeyLoginErrorMessage, persistCurrentRouteAsPostLoginRedirect, persistPostLoginRedirect };
export type ApiClientError = InstanceType<typeof SharedApiClientError>;
export type {
  AuthClient,
  AuthCapabilities,
  AssuranceChallengeDetails,
  AuthLoginResponse,
  AuthorizationSessionSummary,
  BrowserSessionResponse,
  CompleteTotpEnrollmentResponse,
  CompleteTotpStepUpResponse,
  GoogleAuthChallengeResponse,
  PasskeyAuthenticatorSummary,
  RegenerateTotpRecoveryCodesResponse,
  StartPasskeyEnrollmentResponse,
  StartPasskeyLoginResponse,
  StartPasskeyStepUpResponse,
  StartTotpEnrollmentResponse,
  StartTotpStepUpResponse,
  TokenResponse,
  TotpLoginChallengeResponse,
  TotpStatusResponse,
  TurnstileChallengeDetails,
} from '@gaia-framework/browser-sdk';
import type { GaiaAuthOptions } from '@gaia-framework/browser-sdk';
import { config } from '../config/config';

const createClient = (clientOrAuth?: GaiaFrameworkClient | GaiaAuthOptions) => {
  if (clientOrAuth instanceof GaiaFrameworkClient) {
    return clientOrAuth;
  }

  return new GaiaFrameworkClient({
    endpoint: `${config.apiBaseUrl}${config.apiBasePath}`,
    auth: clientOrAuth ?? { session: { mode: 'cookies', clientId: 'gaia-admin-web' } },
  });
};

export class AuthService {
  private readonly client: GaiaFrameworkClient;

  constructor(clientOrAuth?: GaiaFrameworkClient | GaiaAuthOptions) {
    this.client = createClient(clientOrAuth);
  }

  loginWithMsal(...args: Parameters<GaiaFrameworkClient['auth']['loginWithMsal']>) {
    return this.client.auth.loginWithMsal(...args);
  }

  loginWithCredentials(...args: Parameters<GaiaFrameworkClient['auth']['loginWithCredentials']>) {
    return this.client.auth.loginWithCredentials(...args);
  }

  getCapabilities(...args: Parameters<GaiaFrameworkClient['auth']['getCapabilities']>) {
    return this.client.auth.getCapabilities(...args);
  }

  createGoogleChallenge(...args: Parameters<GaiaFrameworkClient['auth']['createGoogleChallenge']>) {
    return this.client.auth.createGoogleChallenge(...args);
  }

  completeGoogle(...args: Parameters<GaiaFrameworkClient['auth']['completeGoogle']>) {
    return this.client.auth.completeGoogle(...args);
  }

  getCurrentSession(...args: Parameters<GaiaFrameworkClient['auth']['getCurrentSession']>) {
    return this.client.auth.getCurrentSession(...args);
  }

  listSessions(...args: Parameters<GaiaFrameworkClient['auth']['listSessions']>) {
    return this.client.auth.listSessions(...args);
  }

  revokeSession(...args: Parameters<GaiaFrameworkClient['auth']['revokeSession']>) {
    return this.client.auth.revokeSession(...args);
  }

  revokeOtherSessions(...args: Parameters<GaiaFrameworkClient['auth']['revokeOtherSessions']>) {
    return this.client.auth.revokeOtherSessions(...args);
  }

  revokeAllSessions(...args: Parameters<GaiaFrameworkClient['auth']['revokeAllSessions']>) {
    return this.client.auth.revokeAllSessions(...args);
  }

  startPasskeyLogin(...args: Parameters<GaiaFrameworkClient['auth']['startPasskeyLogin']>) {
    return this.client.auth.startPasskeyLogin(...args);
  }

  completePasskeyLogin(...args: Parameters<GaiaFrameworkClient['auth']['completePasskeyLogin']>) {
    return this.client.auth.completePasskeyLogin(...args);
  }

  completeTotpLogin(...args: Parameters<GaiaFrameworkClient['auth']['completeTotpLogin']>) {
    return this.client.auth.completeTotpLogin(...args);
  }

  getTotpStatus(...args: Parameters<GaiaFrameworkClient['auth']['getTotpStatus']>) {
    return this.client.auth.getTotpStatus(...args);
  }

  startTotpEnrollment(...args: Parameters<GaiaFrameworkClient['auth']['startTotpEnrollment']>) {
    return this.client.auth.startTotpEnrollment(...args);
  }

  completeTotpEnrollment(...args: Parameters<GaiaFrameworkClient['auth']['completeTotpEnrollment']>) {
    return this.client.auth.completeTotpEnrollment(...args);
  }

  disableTotp(...args: Parameters<GaiaFrameworkClient['auth']['disableTotp']>) {
    return this.client.auth.disableTotp(...args);
  }

  regenerateTotpRecoveryCodes(...args: Parameters<GaiaFrameworkClient['auth']['regenerateTotpRecoveryCodes']>) {
    return this.client.auth.regenerateTotpRecoveryCodes(...args);
  }

  startTotpStepUp(...args: Parameters<GaiaFrameworkClient['auth']['startTotpStepUp']>) {
    return this.client.auth.startTotpStepUp(...args);
  }

  completeTotpStepUp(...args: Parameters<GaiaFrameworkClient['auth']['completeTotpStepUp']>) {
    return this.client.auth.completeTotpStepUp(...args);
  }

  logout(...args: Parameters<GaiaFrameworkClient['auth']['logout']>) {
    return this.client.auth.logout(...args);
  }

  forgotPassword(...args: Parameters<GaiaFrameworkClient['auth']['forgotPassword']>) {
    return this.client.auth.forgotPassword(...args);
  }

  resetPassword(...args: Parameters<GaiaFrameworkClient['auth']['resetPassword']>) {
    return this.client.auth.resetPassword(...args);
  }

  startPasskeyEnrollment(...args: Parameters<GaiaFrameworkClient['auth']['startPasskeyEnrollment']>) {
    return this.client.auth.startPasskeyEnrollment(...args);
  }

  completePasskeyEnrollment(...args: Parameters<GaiaFrameworkClient['auth']['completePasskeyEnrollment']>) {
    return this.client.auth.completePasskeyEnrollment(...args);
  }

  startPasskeyStepUp(...args: Parameters<GaiaFrameworkClient['auth']['startPasskeyStepUp']>) {
    return this.client.auth.startPasskeyStepUp(...args);
  }

  completePasskeyStepUp(...args: Parameters<GaiaFrameworkClient['auth']['completePasskeyStepUp']>) {
    return this.client.auth.completePasskeyStepUp(...args);
  }

  getCliOperationAuthorization(...args: Parameters<GaiaFrameworkClient['auth']['getCliOperationAuthorization']>) {
    return this.client.auth.getCliOperationAuthorization(...args);
  }

  completeCliOperationAuthorization(...args: Parameters<GaiaFrameworkClient['auth']['completeCliOperationAuthorization']>) {
    return this.client.auth.completeCliOperationAuthorization(...args);
  }

  createIdentityLinkToken(...args: Parameters<GaiaFrameworkClient['auth']['createIdentityLinkToken']>) {
    return this.client.auth.createIdentityLinkToken(...args);
  }

  completeMsalLink(...args: Parameters<GaiaFrameworkClient['auth']['completeMsalLink']>) {
    return this.client.auth.completeMsalLink(...args);
  }

  completeExternalIdentityClaim(...args: Parameters<GaiaFrameworkClient['auth']['completeExternalIdentityClaim']>) {
    return this.client.auth.completeExternalIdentityClaim(...args);
  }
}
