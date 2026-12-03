export const GOOGLE_REDIRECT_RETURN_STORAGE_KEY = 'gaia.auth.google.redirect_return';
export const GOOGLE_REDIRECT_ERROR_STORAGE_KEY = 'gaia.auth.google.redirect_error';
export const TOTP_CHALLENGE_STORAGE_KEY = 'gaia.auth.totp.challenge';

export const persistGoogleRedirectReturn = (): void => {
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (window.location.pathname === '/login' && current.length <= 8192) {
    sessionStorage.setItem(GOOGLE_REDIRECT_RETURN_STORAGE_KEY, current);
  }
};

export const consumeGoogleRedirectReturn = (): string => {
  const value = sessionStorage.getItem(GOOGLE_REDIRECT_RETURN_STORAGE_KEY);
  sessionStorage.removeItem(GOOGLE_REDIRECT_RETURN_STORAGE_KEY);
  return value?.startsWith('/login?') && value.length <= 8192 ? value : '/login';
};

export const clearGoogleRedirectReturn = (): void => {
  sessionStorage.removeItem(GOOGLE_REDIRECT_RETURN_STORAGE_KEY);
};

export const replaceGoogleRedirectLocation = (target: string): void => {
  window.location.replace(target);
};

export const storeGoogleRedirectError = (message: string): void => {
  sessionStorage.setItem(
    GOOGLE_REDIRECT_ERROR_STORAGE_KEY,
    message.slice(0, 512) || 'Google authentication could not be completed. Please try again.',
  );
};

export const consumeGoogleRedirectError = (): string | null => {
  const value = sessionStorage.getItem(GOOGLE_REDIRECT_ERROR_STORAGE_KEY);
  sessionStorage.removeItem(GOOGLE_REDIRECT_ERROR_STORAGE_KEY);
  return value;
};
