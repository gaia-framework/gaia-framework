import { env } from "./env";
import { buildAppUrl } from "./basePath";

export const config = {
  environment: env.ENVIRONMENT,
  apiBaseUrl: env.API_BASE_URL || 'http://localhost:3001',
  apiBasePath: env.API_BASE_PATH,
  clientId: env.CLIENT_ID || "",
  authority: env.AUTHORITY || "",
  redirectUri: env.REDIRECT_URI || buildAppUrl('/auth/callback'),
  logoutRedirectUri: env.LOGOUT_REDIRECT_URI || buildAppUrl('/auth/logout'),
  scopes: (env.SCOPES as string).split(','),
  gaiaAuthEmailEnabled: env.GAIA_AUTH_EMAIL_ENABLED,
  gaiaAuthPasskeyEnabled: env.GAIA_AUTH_PASSKEY_ENABLED,
  gaiaAuthTotpEnabled: env.GAIA_AUTH_TOTP_ENABLED,
  gaiaAuthEntraEnabled: env.GAIA_AUTH_ENTRA_ENABLED,
  gaiaAuthEntraSsoLogoutEnabled: env.GAIA_AUTH_ENTRA_SSO_LOGOUT_ENABLED,
  gaiaAuthAppleEnabled: env.GAIA_AUTH_APPLE_ENABLED,
  applePostLoginRedirectUri: env.APPLE_POST_LOGIN_REDIRECT_URI,
};