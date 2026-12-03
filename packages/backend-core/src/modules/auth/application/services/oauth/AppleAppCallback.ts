export const appleLoginReturn = 'com.gaiaframework.gaia:/oauth/callback';

// A discovered iOS browser action is bound to one transaction and a registered callback.
export function appleHttpsLoginForAccountReturn(value?: string): string | undefined {
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  const state = url.searchParams.get('client_state') ?? '';
  if (url.protocol !== 'https:' || url.port || !/^[A-Za-z0-9_-]{43}$/.test(state)
    || value !== url.origin + '/account-access/native/ios/callback?client_state=' + state) return undefined;

  return url.origin + '/oauth/native/ios/callback';
}

export function isAppleAccountAccessReturn(value?: string): boolean {
  return /^com\.gaiaframework\.gaia:\/account-access\/callback\?client_state=[A-Za-z0-9_-]{43}$/.test(value ?? '')
    || appleHttpsLoginForAccountReturn(value) !== undefined;
}
