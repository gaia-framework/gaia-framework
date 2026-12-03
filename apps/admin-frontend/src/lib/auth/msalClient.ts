import { PublicClientApplication } from '@azure/msal-browser';
import {
  presentMicrosoftAuthenticationError as presentMicrosoftAuthenticationErrorPolicy,
  resolveMicrosoftAuthority as resolveMicrosoftAuthorityPolicy,
} from '@gaia-framework/browser-sdk';
import { config } from "../../config/config";

class MicrosoftConfigurationError extends Error {
  constructor() {
    super('Admin Microsoft sign-in configuration does not match the backend. Check VITE_AUTHORITY against the backend Microsoft authority, or leave it empty to use the backend setting.');
    this.name = 'MicrosoftConfigurationError';
  }
}

export function presentMicrosoftAuthenticationError(error: unknown) {
  return error instanceof MicrosoftConfigurationError
    ? { code: 'msentra_configuration_error', message: error.message }
    : presentMicrosoftAuthenticationErrorPolicy(error);
}

const redirectUri = config.redirectUri;
const fallbackAuthority = config.authority || 'https://login.microsoftonline.com/organizations';

export const msalClient = new PublicClientApplication({
  auth: {
    clientId: config.clientId,
    authority: fallbackAuthority,
    redirectUri: redirectUri,
  },
  cache: {
    cacheLocation: "sessionStorage",
  }
});

let initPromise: Promise<void> | null = null;

export function ensureMsalInitialized(): Promise<void> {
  initPromise ??= msalClient.initialize();
  return initPromise;
}

export function resolveMicrosoftAuthority(backendAuthority?: string): string {
  try {
    return resolveMicrosoftAuthorityPolicy(backendAuthority, config.authority);
  } catch {
    throw new MicrosoftConfigurationError();
  }
}
