import { isAppleAccountAccessReturn } from './AppleAppCallback.js';

// Authorization of the destination is performed separately against the initiating client.
export function desktopOrAndroidReturn(value?: string): 'gaia-winui' | 'gaia-android' | undefined {
  if (!value) return;
  let url: URL;
  try { url = new URL(value); } catch { return; }
  if (url.username || url.password || url.hash || url.searchParams.size !== 2
    || url.searchParams.get('native_mode') !== 'self_hosted'
    || !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('client_state') ?? '')) return;

  if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port
    && url.pathname === '/account-access/callback') return 'gaia-winui';
  if (url.protocol === 'https:' && url.pathname === '/account-access/native/android/callback') return 'gaia-android';
}

export function requiresHostedSession(value?: string): boolean {
  return isAppleAccountAccessReturn(value) || desktopOrAndroidReturn(value) !== undefined;
}
