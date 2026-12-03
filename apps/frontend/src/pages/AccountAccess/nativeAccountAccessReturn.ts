import { isSelfHostedAndroidOrigin } from '../../config/androidSelfHostedCallback';
import { env } from '../../config/env';

type AccountAccessProvider = 'google' | 'msentra';

// Only clients requesting the v1 result can accept linkOutcome in their strict callback parser.
export const MICROSOFT_LINK_OUTCOME_STATE = 'gaia-microsoft-link-outcome-v1';
export const MSENTRA_LINK_TOKEN_STORAGE_KEY = 'gaia.identity_link.msentra';
export const NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY = 'gaia.account_access.native_return';

export function replaceNativeAccountAccessLocation(value: string): void {
  try {
    window.location.replace(value);
  } catch {
    // The result is already confirmed. Browsers can require a tap on the visible return link.
  }
}

export function isValidNativeAccountAccessReturn(
  value: string,
  hostedOrigin = window.location.origin,
): boolean {
  try {
    if (/^com\.gaiaframework\.gaia:\/account-access\/callback\?client_state=[A-Za-z0-9_-]{43}$/.test(value))
      return true;
    const url = new URL(value);
    if (url.pathname === '/account-access/native/ios/callback') {
      const state = url.searchParams.get('client_state') ?? '';
      const registered = env.IOS_REDIRECT_URIS.split(',').map(uri => uri.trim());
      return url.protocol === 'https:' && !url.port && /^[A-Za-z0-9_-]{43}$/.test(state)
        && value === url.origin + '/account-access/native/ios/callback?client_state=' + state
        && (url.origin === hostedOrigin || registered.includes(url.origin + '/oauth/native/ios/callback'));
    }

    const mode = url.searchParams.get('native_mode');
    const generic = mode === 'self_hosted' && url.searchParams.size === 2
      && /^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('client_state') ?? '');
    if (generic) url.searchParams.delete('native_mode');
    if (isValidWinUiLoopbackReturn(url)) return true;
    if (generic) url.searchParams.delete('client_state');

    return url.protocol === 'https:'
      && (generic ? isSelfHostedAndroidOrigin(url.origin) : url.origin === hostedOrigin)
      && url.pathname === '/account-access/native/android/callback'
      && !url.username
      && !url.password
      && !url.port
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

export function createNativeAccountAccessResultUrl(
  returnUri: string,
  provider: AccountAccessProvider,
  status: 'success' | 'error',
  error?: string,
  code?: string | null,
  hostedOrigin = window.location.origin,
): string {
  if (!isValidNativeAccountAccessReturn(returnUri, hostedOrigin)) {
    throw new Error('The native Account Access return target is invalid.');
  }

  const target = new URL(returnUri);
  target.searchParams.set('linkProvider', provider);
  target.searchParams.set('linkStatus', status);
  if (error) target.searchParams.set('error', error.slice(0, 180));
  if (code) target.searchParams.set('errorCode', code.slice(0, 80));
  return target.toString();
}

function isValidWinUiLoopbackReturn(url: URL): boolean {
  const clientState = url.searchParams.get('client_state');
  return url.protocol === 'http:'
    && url.hostname === '127.0.0.1'
    && Boolean(url.port)
    && url.pathname === '/account-access/callback'
    && !url.username
    && !url.password
    && url.searchParams.size === 1
    && typeof clientState === 'string'
    && /^[A-Za-z0-9_-]{43}$/.test(clientState)
    && !url.hash;
}
