import { PublicClientApplication } from '@azure/msal-browser';
import {
  presentMicrosoftAuthenticationError,
  resolveMicrosoftAuthority as resolveMicrosoftAuthorityPolicy,
} from '@gaia-framework/browser-sdk';
import { config } from "../../config/config";

export { presentMicrosoftAuthenticationError };

const defaultRedirectUri = `${window.location.origin}/auth/callback`;
const redirectUri = config.redirectUri || defaultRedirectUri;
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
  initPromise ??= msalClient.initialize().catch(error => {
    initPromise = null;
    throw error;
  });
  return initPromise;
}

export function resolveMicrosoftAuthority(backendAuthority?: string): string {
  return resolveMicrosoftAuthorityPolicy(backendAuthority, config.authority);
}
