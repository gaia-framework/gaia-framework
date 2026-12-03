import { env } from './env';

const loginCallbackPath = '/oauth/native/android/callback';

export function isSelfHostedAndroidOrigin(origin: string): boolean {
  const configured = env.ANDROID_SELF_HOSTED_REDIRECT_URIS;
  if (configured?.trim()) {
    const loginCallback = origin + loginCallbackPath;
    return configured.split(',').some(uri => uri.trim() === loginCallback);
  }

  const host = env.ANDROID_SELF_HOSTED_CALLBACK_HOST || 'connect.gaiaframework.com';
  return origin === `https://${host}`;
}
