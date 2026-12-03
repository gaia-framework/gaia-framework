export const ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY = 'gaia.admin.post_login_redirect';
export const ADMIN_CREDENTIAL_RETURN_ROUTE = '/api-keys';
export const ADMIN_SECURITY_RETURN_ROUTE = '/security';

export const normalizeAdminPostLoginRedirect = (redirect: string | null | undefined): string | null => {
  if (!redirect?.startsWith('/') || redirect.startsWith('//') || redirect.includes('\\')) {
    return null;
  }

  return redirect;
};

export const createAdminCredentialReauthenticationUrl = (
  returnRoute = ADMIN_CREDENTIAL_RETURN_ROUTE,
): string => `/login?redirect=${encodeURIComponent(returnRoute)}&reauth=1`;

export const getMicrosoftLoginPrompt = (
  searchParams: Pick<URLSearchParams, 'get'>,
): 'login' | 'select_account' =>
  searchParams.get('reauth') === '1' ? 'login' : 'select_account';
