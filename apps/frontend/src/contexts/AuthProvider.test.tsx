import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthProvider';
import {
  SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY,
} from '../constants/selfServiceVerification';
import { POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY } from '../constants/postLogout';
import { IDENTITY_LINK_RESULT_STORAGE_KEY } from '../constants/identityLinkResult';
import { useAuth } from '../hooks';
import { config } from '../config/config';

const CurrentUserProbe = () => {
  const { currentUser } = useAuth();

  return (
    <div>
      <span>{currentUser?.name ?? 'no-name'}</span>
      <span>{currentUser?.email ?? 'no-email'}</span>
    </div>
  );
};

const {
  navigateMock,
  completeExternalIdentityClaimMock,
  getCurrentSessionMock,
  getMeMock,
  toastSuccessMock,
  toastErrorMock,
  loggerErrorMock,
  loggerInfoMock,
  loggerWarnMock,
  msal,
} = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  completeExternalIdentityClaimMock: vi.fn(),
  getCurrentSessionMock: vi.fn(),
  getMeMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  loggerErrorMock: vi.fn(),
  loggerInfoMock: vi.fn(),
  loggerWarnMock: vi.fn(),
  msal: { getActiveAccount: vi.fn(), getAllAccounts: vi.fn(), logoutRedirect: vi.fn(), clearCache: vi.fn() },
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

vi.mock('../services/AuthService', () => ({
  AuthService: class {
    logout = vi.fn();
    completeExternalIdentityClaim = completeExternalIdentityClaimMock;
    getCurrentSession = getCurrentSessionMock;
  },
}));

vi.mock('../services/UserService', () => ({
  UserService: class {
    getMe = getMeMock;
  },
}));

vi.mock('../lib/auth/msalClient', () => ({
  resolveMicrosoftAuthority: (authority?: string) => authority ?? 'https://login.microsoftonline.com/organizations',
  ensureMsalInitialized: vi.fn(),
  msalClient: msal,
}));

vi.mock('react-toastify', () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
  },
}));

vi.mock('../utils/logger', () => ({
  default: {
    error: loggerErrorMock,
    info: loggerInfoMock,
    warn: loggerWarnMock,
  },
}));

describe('AuthProvider', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    getMeMock.mockResolvedValue(null);
    getCurrentSessionMock.mockRejectedValue(new Error('No active session'));
    window.history.replaceState({}, document.title, '/');
  });

  it('handles a cache failure after an account-specific Microsoft logout returns', async () => {
    const account = { homeAccountId: 'second-account' };
    msal.getActiveAccount.mockReturnValue(account);
    msal.clearCache.mockRejectedValueOnce(new Error('storage unavailable'));
    const previous = config.gaiaAuthEntraSsoLogoutEnabled;
    config.gaiaAuthEntraSsoLogoutEnabled = true;
    function SignOutProbe() {
      const { authProvider, setAuthProvider, logout } = useAuth();
      return <button onClick={() => authProvider === 'msal' ? void logout() : setAuthProvider('msal')}>{authProvider ?? 'select'}</button>;
    }
    try {
      render(<MemoryRouter><AuthProvider><SignOutProbe /></AuthProvider></MemoryRouter>);
      fireEvent.click(screen.getByRole('button', { name: 'select' }));
      fireEvent.click(screen.getByRole('button', { name: 'msal' }));
      await waitFor(() => expect(loggerWarnMock).toHaveBeenCalledOnce());
      expect(msal.logoutRedirect).toHaveBeenCalledWith({ account, postLogoutRedirectUri: config.logoutRedirectUri });
      expect(msal.getAllAccounts).not.toHaveBeenCalled();
      expect(msal.clearCache).toHaveBeenCalledOnce();
      expect(loggerErrorMock).not.toHaveBeenCalledWith('Logout cancelled');
    } finally {
      config.gaiaAuthEntraSsoLogoutEnabled = previous;
    }
  });

  it('stores Apple verification callback state from query params and clears the URL', async () => {
    window.history.replaceState(
      {},
      document.title,
      '/?selfServiceVerificationStatus=success&selfServiceVerificationProvider=apple&selfServiceVerificationProviderUserId=apple-user-1&selfServiceVerificationToken=apple-token&selfServiceVerificationExpiresAt=2099-03-30T12:10:00.000Z'
    );

    render(
      <MemoryRouter>
        <AuthProvider>
          <div>child</div>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY)).toBe('apple-token'));
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY)).toBe('apple');
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY)).toBe('apple-user-1');
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY)).toBe('2099-03-30T12:10:00.000Z');
    expect(window.location.search).toBe('');
    expect(toastSuccessMock).toHaveBeenCalled();
  });

  it('stores identity link callback errors for Account Access and clears the URL', async () => {
    window.history.replaceState(
      {},
      document.title,
      '/?linkStatus=error&linkProvider=apple&errorCode=identity_already_linked&error=apple%20identity%20is%20already%20linked%20to%20another%20user'
    );

    render(
      <MemoryRouter>
        <AuthProvider>
          <div>child</div>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY)).not.toBeNull());

    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toEqual({
      provider: 'apple',
      status: 'error',
      message: 'This Apple account is already linked to another GAIA account. Sign in with that account or unlink it there before linking it here.',
      errorCode: 'identity_already_linked',
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });

  it('leaves the exact Android Account Access result intact for the native handoff page', async () => {
    window.history.replaceState(
      {},
      document.title,
      '/account-access/native/android/callback?linkStatus=success&linkProvider=msentra'
    );

    render(
      <MemoryRouter>
        <AuthProvider>
          <div>child</div>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(getCurrentSessionMock).toHaveBeenCalled());
    expect(window.location.search).toBe('?linkStatus=success&linkProvider=msentra');
    expect(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY)).toBeNull();
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it('stores external unlink confirmation query params and clears the URL', async () => {
    window.history.replaceState(
      {},
      document.title,
      '/?unlinkToken=unlink-token&unlinkProvider=discord#settings/linked-accounts'
    );

    render(
      <MemoryRouter>
        <AuthProvider>
          <div>child</div>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(sessionStorage.getItem('gaia.external_identity_unlink.token')).toBe('unlink-token'));
    expect(sessionStorage.getItem('gaia.external_identity_unlink.provider')).toBe('discord');
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#settings/linked-accounts');
  });

  it('stores identity link callback success for Account Access verification and clears the URL', async () => {
    window.history.replaceState(
      {},
      document.title,
      '/?linkStatus=success&linkProvider=apple'
    );

    render(
      <MemoryRouter>
        <AuthProvider>
          <div>child</div>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY)).not.toBeNull());

    expect(JSON.parse(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY) ?? '{}')).toEqual({
      provider: 'apple',
      status: 'success',
      message: 'Apple linked successfully.',
      errorCode: null,
    });
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });

  it('clears stale external claim tokens without showing an error toast', async () => {
    sessionStorage.setItem('gaia.external_identity_claim.token', 'stale-claim-token');
    sessionStorage.setItem('gaia.external_identity_claim.provider', 'discord');
    getMeMock.mockResolvedValue({ id: 'user-1', role: 'user' });
    getCurrentSessionMock.mockResolvedValue({
      session: { id: 'session-1', clientId: 'gaia-web', current: true },
      csrfToken: 'csrf-token',
    });
    completeExternalIdentityClaimMock.mockRejectedValue(new Error('Invalid or expired external identity claim token'));

    render(
      <MemoryRouter>
        <AuthProvider>
          <div>child</div>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(completeExternalIdentityClaimMock).toHaveBeenCalledWith('stale-claim-token'));

    expect(sessionStorage.getItem('gaia.external_identity_claim.token')).toBeNull();
    expect(sessionStorage.getItem('gaia.external_identity_claim.provider')).toBeNull();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('restores the canonical current user with the browser session', async () => {
    getMeMock.mockResolvedValue({
      id: 'user-1',
      role: 'user',
      name: 'Example User',
      email: 'contact@example.com',
    });
    getCurrentSessionMock.mockResolvedValue({
      session: { id: 'session-1', clientId: 'gaia-web', current: true },
      csrfToken: 'csrf-token',
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <CurrentUserProbe />
        </AuthProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText('Example User')).toBeInTheDocument();
    expect(screen.getByText('contact@example.com')).toBeInTheDocument();
  });

  it('treats a missing browser session as an expected signed-out state', async () => {
    getCurrentSessionMock.mockRejectedValue({ status: 401 });

    render(
      <MemoryRouter>
        <AuthProvider>
          <CurrentUserProbe />
        </AuthProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText('no-name')).toBeInTheDocument();
    await waitFor(() => expect(getCurrentSessionMock).toHaveBeenCalled());
    expect(loggerErrorMock).not.toHaveBeenCalled();
  });

  it('shows and clears a stored post-logout success message on load', async () => {
    sessionStorage.setItem(POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY, 'Account deletion scheduled. Sign-out completed. Check your email for the recovery link.');

    render(
      <MemoryRouter>
        <AuthProvider>
          <div>child</div>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledWith('Account deletion scheduled. Sign-out completed. Check your email for the recovery link.'));
    expect(sessionStorage.getItem(POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY)).toBeNull();
  });
});
