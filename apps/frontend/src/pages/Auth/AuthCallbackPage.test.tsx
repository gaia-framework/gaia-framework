import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import AuthCallbackPage from './AuthCallbackPage';
import {
  SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY,
} from '../../constants/selfServiceVerification';
import { IDENTITY_LINK_RESULT_STORAGE_KEY } from '../../constants/identityLinkResult';
import { ApiClientError } from '../../services/AuthService';

const {
  navigateMock,
  completeMsalSelfServiceVerificationMock,
  completeMsalLinkMock,
  loginWithMsalMock,
  handleRedirectPromiseMock,
  setActiveAccountMock,
  setRoleMock,
  setAuthProviderMock,
  setAccessTokenMock,
  setUseCookiesMock,
  setLoggedInMock,
  setCurrentUserMock,
  loginMock,
  getMeMock,
  toastSuccessMock,
  toastErrorMock,
  toastWarningMock,
  createNativeAccountAccessResultUrlMock,
  isValidNativeAccountAccessReturnMock,
  replaceNativeAccountAccessLocationMock,
} = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  completeMsalSelfServiceVerificationMock: vi.fn(),
  completeMsalLinkMock: vi.fn(),
  loginWithMsalMock: vi.fn(),
  handleRedirectPromiseMock: vi.fn(),
  setActiveAccountMock: vi.fn(),
  setRoleMock: vi.fn(),
  setAuthProviderMock: vi.fn(),
  setAccessTokenMock: vi.fn(),
  setUseCookiesMock: vi.fn(),
  setLoggedInMock: vi.fn(),
  setCurrentUserMock: vi.fn(),
  loginMock: vi.fn(),
  getMeMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastWarningMock: vi.fn(),
  createNativeAccountAccessResultUrlMock: vi.fn(),
  isValidNativeAccountAccessReturnMock: vi.fn(),
  replaceNativeAccountAccessLocationMock: vi.fn(),
}));

vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

vi.mock('../../hooks', () => ({
  useAuth: () => ({
    setRole: setRoleMock,
    setAuthProvider: setAuthProviderMock,
    setAccessToken: setAccessTokenMock,
    setUseCookies: setUseCookiesMock,
    setLoggedIn: setLoggedInMock,
    setCurrentUser: setCurrentUserMock,
    login: loginMock,
  }),
}));

vi.mock('../../services/AuthService', () => ({
  ApiClientError: class extends Error {
    code?: string;
    status?: number;

    constructor(message: string, options: { code?: string; status?: number } = {}) {
      super(message);
      this.name = 'ApiClientError';
      this.code = options.code;
      this.status = options.status;
    }
  },
  AuthService: class {
    completeMsalSelfServiceVerification = completeMsalSelfServiceVerificationMock;
    completeMsalLink = completeMsalLinkMock;
    loginWithMsal = loginWithMsalMock;
    completeExternalIdentityClaim = vi.fn();
  },
}));

vi.mock('../../services/UserService', () => ({
  UserService: class {
    getMe = getMeMock;
  },
}));

vi.mock('../../lib/auth/msalClient', () => ({
  resolveMicrosoftAuthority: (authority?: string) => authority ?? 'https://login.microsoftonline.com/organizations',
  presentMicrosoftAuthenticationError: (error: unknown) => (
    error && typeof error === 'object' && (error as { errorCode?: string }).errorCode === 'user_cancelled'
      ? { code: 'authentication_canceled', message: 'Microsoft sign-in was canceled.' }
      : {
        code: 'msentra_invalid_credential',
        message: 'Microsoft could not complete authentication. Try again or contact your GAIA administrator.',
      }
  ),
  ensureMsalInitialized: vi.fn(),
  msalClient: {
    handleRedirectPromise: handleRedirectPromiseMock,
    setActiveAccount: setActiveAccountMock,
    getActiveAccount: vi.fn(),
    acquireTokenSilent: vi.fn(),
  },
}));

vi.mock('react-toastify', () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
    warning: toastWarningMock,
  },
}));

vi.mock('../AccountAccess/nativeAccountAccessReturn', () => ({
  MICROSOFT_LINK_OUTCOME_STATE: 'gaia-microsoft-link-outcome-v1',
  MSENTRA_LINK_TOKEN_STORAGE_KEY: 'gaia.identity_link.msentra',
  NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY: 'gaia.account_access.native_return',
  createNativeAccountAccessResultUrl: createNativeAccountAccessResultUrlMock,
  isValidNativeAccountAccessReturn: isValidNativeAccountAccessReturnMock,
  replaceNativeAccountAccessLocation: replaceNativeAccountAccessLocationMock,
}));

describe('AuthCallbackPage', () => {
  it.beforeEach(() => {
    vi.resetAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    getMeMock.mockResolvedValue({ id: 'user-1', role: 'user', identities: [] });
    loginMock.mockResolvedValue(undefined);
    createNativeAccountAccessResultUrlMock.mockReturnValue(
      'https://app.example.test/account-access/native/android/callback?linkProvider=msentra&linkStatus=success',
    );
    isValidNativeAccountAccessReturnMock.mockReturnValue(false);
    handleRedirectPromiseMock.mockResolvedValue({
      accessToken: 'msal-access-token',
      account: { homeAccountId: 'acct-1', localAccountId: 'oid-1' },
    });
  });

  it('completes the Microsoft self-service verification callback and restores the return path', async () => {
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY, 'challenge-token');
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY, '/settings/account');
    completeMsalSelfServiceVerificationMock.mockResolvedValue({
      provider: 'msentra',
      providerUserId: 'oid-1',
      verificationToken: 'verification-token',
      expiresAt: '2099-03-30T12:10:00.000Z',
    });

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(completeMsalSelfServiceVerificationMock).toHaveBeenCalledWith('msal-access-token', 'challenge-token'));
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY)).toBe('verification-token');
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY)).toBe('msentra');
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY)).toBe('oid-1');
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY)).toBe('2099-03-30T12:10:00.000Z');
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY)).toBeNull();
    expect(navigateMock).toHaveBeenCalledWith('/settings/account', { replace: true });
  });

  it('completes Microsoft sign-in for an alternate linked Microsoft identity and resolves the same canonical GAIA user', async () => {
    handleRedirectPromiseMock.mockResolvedValue({
      accessToken: 'msal-access-token-2',
      account: { homeAccountId: 'acct-2' },
    });
    loginWithMsalMock.mockResolvedValue({
      session: { id: 'session-1', clientId: 'gaia-web', current: true },
      csrfToken: 'csrf-token',
    });
    getMeMock.mockResolvedValue({
      id: 'user-1',
      role: 'user',
      identities: [
        { provider: 'msentra', providerUserId: 'oid-1' },
        { provider: 'msentra', providerUserId: 'oid-2' },
      ],
    });

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(loginWithMsalMock).toHaveBeenCalledWith('msal-access-token-2'));
    await waitFor(() => expect(getMeMock).toHaveBeenCalledWith());
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(localStorage.getItem('userId')).toBeNull();
    expect(setRoleMock).toHaveBeenCalledWith('user');
    expect(setAuthProviderMock).toHaveBeenCalledWith('msal');
    expect(setUseCookiesMock).toHaveBeenCalledWith(true);
    expect(setAccessTokenMock).toHaveBeenCalledWith('');
    expect(setLoggedInMock).toHaveBeenCalledWith(true);
    expect(loginMock).toHaveBeenCalledWith();
  });

  it('treats a successful Microsoft identity link as terminal without replacing the current GAIA session', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    sessionStorage.setItem('gaia.post_login_redirect', '/#settings/linked-accounts');
    completeMsalLinkMock.mockResolvedValue({ linked: true, provider: 'msentra' });

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(completeMsalLinkMock).toHaveBeenCalledWith('msal-access-token', 'link-token'));
    await waitFor(() => expect(loginMock).toHaveBeenCalledWith());
    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toEqual({
      provider: 'msentra',
      status: 'success',
      message: 'Microsoft linked successfully.',
    });
    expect(sessionStorage.getItem('gaia.identity_link.msentra')).toBeNull();
    expect(getMeMock).not.toHaveBeenCalled();
    expect(loginWithMsalMock).not.toHaveBeenCalled();
    expect(setAuthProviderMock).not.toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it.each([
    ['gaia-microsoft-link-outcome-v1', 'linked', 'linked'],
    ['gaia-microsoft-link-outcome-v1', 'already_linked', 'already_linked'],
    [undefined, 'already_linked', undefined],
    ['gaia-microsoft-link-outcome-v1', undefined, undefined],
  ])('returns a compatible Android callback for state %s and outcome %s', async (state, outcome, expected) => {
    const returnUri = 'https://app.example.test/account-access/native/android/callback';
    const hostedReturn = returnUri + '?native_mode=self_hosted&client_state=' + 'a'.repeat(43);
    const legacyUrl = hostedReturn + '&linkProvider=msentra&linkStatus=success';
    createNativeAccountAccessResultUrlMock.mockReturnValue(legacyUrl);
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    isValidNativeAccountAccessReturnMock.mockReturnValue(true);
    handleRedirectPromiseMock.mockResolvedValue({ accessToken: 'test-access-token', state, account: { localAccountId: 'subject' } });
    completeMsalLinkMock.mockResolvedValue({ linked: true, provider: 'msentra', returnUri: hostedReturn, outcome });

    render(<MemoryRouter><AuthCallbackPage /></MemoryRouter>);
    await waitFor(() => expect(replaceNativeAccountAccessLocationMock).toHaveBeenCalledWith(
      expected ? legacyUrl + '&linkOutcome=' + expected : legacyUrl,
    ));
    expect(screen.getByText(outcome === 'already_linked' ? 'This Microsoft account is already linked.' : 'Microsoft linked successfully.')).toBeTruthy();
    expect(loginWithMsalMock).not.toHaveBeenCalled();
  });

  it.each([
    'com.gaiaframework.gaia:/account-access/callback?client_state=' + 'i'.repeat(43),
    'http://127.0.0.1:12345/account-access/callback?native_mode=self_hosted&client_state=' + 'w'.repeat(43),
  ])('preserves the existing Apple and Windows return URLs for %s', async returnUri => {
    const legacyUrl = returnUri + '&linkProvider=msentra&linkStatus=success';
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    isValidNativeAccountAccessReturnMock.mockReturnValue(true);
    createNativeAccountAccessResultUrlMock.mockReturnValue(legacyUrl);
    handleRedirectPromiseMock.mockResolvedValue({ accessToken: 'test-access-token', state: 'gaia-microsoft-link-outcome-v1' });
    completeMsalLinkMock.mockResolvedValue({ linked: true, provider: 'msentra', returnUri, outcome: 'already_linked' });

    render(<MemoryRouter><AuthCallbackPage /></MemoryRouter>);
    await waitFor(() => expect(replaceNativeAccountAccessLocationMock).toHaveBeenCalledWith(legacyUrl));
  });

  it('restores a normal web Account Access route instead of treating it as an Android callback', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    sessionStorage.setItem('gaia.post_login_redirect', '/#settings/linked-accounts');
    completeMsalLinkMock.mockResolvedValue({
      linked: true,
      provider: 'msentra',
      returnUri: 'https://app.example.test/#settings/linked-accounts',
    });

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(loginMock).toHaveBeenCalledWith());
    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toMatchObject({
      provider: 'msentra',
      status: 'success',
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalledWith('/', { replace: true });
  });

  it('reconciles an ambiguous Microsoft link acknowledgement against the canonical account', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    completeMsalLinkMock.mockRejectedValue(new TypeError('Failed to read the link response.'));
    getMeMock.mockResolvedValue({
      id: 'user-1',
      role: 'user',
      identities: [{ provider: 'msentra', providerUserId: 'oid-1' }],
    });

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(getMeMock).toHaveBeenCalledWith());
    await waitFor(() => expect(loginMock).toHaveBeenCalledWith());
    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toMatchObject({
      provider: 'msentra',
      status: 'success',
    });
    expect(sessionStorage.getItem('gaia.identity_link.msentra')).toBeNull();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('reports an unconfirmed Microsoft link without claiming authentication failed', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    completeMsalLinkMock.mockRejectedValue(new TypeError('Failed to read the link response.'));

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(loginMock).toHaveBeenCalledWith());
    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toEqual({
      provider: 'msentra',
      status: 'error',
      message: 'Microsoft returned to GAIA, but GAIA could not confirm whether the account was linked. Refresh Account Access before trying again.',
      errorCode: 'identity_link_confirmation_failed',
    });
    expect(toastErrorMock).not.toHaveBeenCalledWith(
      'Microsoft could not complete authentication. Try again or contact your GAIA administrator.',
    );
  });

  it('reconciles an ambiguous server failure when Microsoft was linked before the response failed', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    completeMsalLinkMock.mockRejectedValue(new ApiClientError(
      'Microsoft linking response was unavailable.',
      { code: 'internal_error', status: 503 },
    ));
    getMeMock.mockResolvedValue({
      id: 'user-1',
      role: 'user',
      identities: [{ provider: 'msentra', providerUserId: 'oid-1' }],
    });

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(loginMock).toHaveBeenCalledWith());
    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toMatchObject({
      provider: 'msentra',
      status: 'success',
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('does not reconcile an ambiguous link against a different existing Microsoft identity', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    completeMsalLinkMock.mockRejectedValue(new TypeError('Failed to read the link response.'));
    getMeMock.mockResolvedValue({
      id: 'user-1',
      role: 'user',
      identities: [{ provider: 'msentra', providerUserId: 'different-oid' }],
    });

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(loginMock).toHaveBeenCalledWith());
    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toMatchObject({
      provider: 'msentra',
      status: 'error',
      errorCode: 'identity_link_confirmation_failed',
    });
  });

  it('does not relabel post-link navigation failure as Microsoft authentication failure', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    completeMsalLinkMock.mockResolvedValue({ linked: true, provider: 'msentra' });
    loginMock.mockRejectedValue(new Error('Navigation state unavailable.'));

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/', { replace: true }));
    expect(toastWarningMock).toHaveBeenCalledWith(
      'Microsoft account linked, but GAIA could not reopen Account Access. Open Settings to review the linked account.',
    );
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('does not relabel native return navigation failure as Microsoft authentication failure', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    completeMsalLinkMock.mockResolvedValue({
      linked: true,
      provider: 'msentra',
      returnUri: 'https://app.example.test/account-access/native/android/callback',
    });
    isValidNativeAccountAccessReturnMock.mockReturnValue(true);
    createNativeAccountAccessResultUrlMock.mockImplementation(() => {
      throw new Error('Native return unavailable.');
    });

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/', { replace: true }));
    expect(toastWarningMock).toHaveBeenCalledWith(
      'Microsoft account linked, but GAIA could not return to the requesting app. Reopen GAIA there to review the linked account.',
    );
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toMatchObject({
      provider: 'msentra',
      status: 'success',
    });
  });

  it('returns a failed Microsoft link to the stored Account Access route without replacing the GAIA session', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    sessionStorage.setItem('gaia.post_login_redirect', '/#settings/linked-accounts');
    completeMsalLinkMock.mockRejectedValue(new ApiClientError(
      'This Microsoft account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.',
      { code: 'identity_link_conflict' },
    ));

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(completeMsalLinkMock).toHaveBeenCalledWith('msal-access-token', 'link-token'));
    await waitFor(() => expect(loginMock).toHaveBeenCalledWith());
    expect(sessionStorage.getItem('gaia.identity_link.msentra')).toBeNull();
    expect(getMeMock).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toEqual({
      provider: 'msentra',
      status: 'error',
      message: 'This Microsoft account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.',
      errorCode: 'identity_link_conflict',
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(loginWithMsalMock).not.toHaveBeenCalled();
    expect(setLoggedInMock).not.toHaveBeenCalledWith(false);
  });

  it('returns a failed Android Microsoft link through the exact native callback', async () => {
    const nativeReturn = 'https://app.example.test/account-access/native/android/callback';
    const nativeErrorReturn = `${nativeReturn}?linkProvider=msentra&linkStatus=error&error=not-allowed`;
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    sessionStorage.setItem('gaia.account_access.native_return', nativeReturn);
    isValidNativeAccountAccessReturnMock.mockImplementation(value => value === nativeReturn);
    createNativeAccountAccessResultUrlMock.mockReturnValue(nativeErrorReturn);
    completeMsalLinkMock.mockRejectedValue(new ApiClientError(
      'This Microsoft account is not permitted by this GAIA deployment. Ask an administrator to add it to the allowed-user list.',
      { code: 'identity_link_email_not_allowed' },
    ));

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(replaceNativeAccountAccessLocationMock).toHaveBeenCalledWith(nativeErrorReturn));
    expect(createNativeAccountAccessResultUrlMock).toHaveBeenCalledWith(
      nativeReturn,
      'msentra',
      'error',
      'This Microsoft account is not permitted by this GAIA deployment. Ask an administrator to add it to the allowed-user list.',
      'identity_link_email_not_allowed',
    );
    expect(sessionStorage.getItem('gaia.identity_link.msentra')).toBeNull();
    expect(sessionStorage.getItem('gaia.account_access.native_return')).toBeNull();
    expect(loginMock).not.toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('returns Microsoft provider cancellation to web Account Access without a callback-page toast', async () => {
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    sessionStorage.setItem('gaia.post_login_redirect', '/#settings/linked-accounts');
    handleRedirectPromiseMock.mockRejectedValue({ errorCode: 'user_cancelled' });

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(loginMock).toHaveBeenCalledWith());
    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toEqual({
      provider: 'msentra',
      status: 'error',
      message: 'Microsoft sign-in was canceled.',
      errorCode: 'identity_link_cancelled',
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('returns a Microsoft provider error through the exact native Account Access callback', async () => {
    const nativeReturn = 'https://app.example.test/account-access/native/android/callback';
    const nativeErrorReturn = `${nativeReturn}?linkProvider=msentra&linkStatus=error&error=provider-error`;
    sessionStorage.setItem('gaia.identity_link.msentra', 'link-token');
    sessionStorage.setItem('gaia.account_access.native_return', nativeReturn);
    handleRedirectPromiseMock.mockRejectedValue(new Error('provider unavailable'));
    isValidNativeAccountAccessReturnMock.mockImplementation(value => value === nativeReturn);
    createNativeAccountAccessResultUrlMock.mockReturnValue(nativeErrorReturn);

    render(
      <MemoryRouter>
        <AuthCallbackPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(replaceNativeAccountAccessLocationMock).toHaveBeenCalledWith(nativeErrorReturn));
    expect(createNativeAccountAccessResultUrlMock).toHaveBeenCalledWith(
      nativeReturn,
      'msentra',
      'error',
      'Microsoft could not complete authentication. Try again or contact your GAIA administrator.',
      'msentra_invalid_credential',
    );
    expect(loginMock).not.toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });
});
