import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import LoginPage from './LoginPage';
import { ApiClientError } from '../../services/AuthService';
import userEvent from '@testing-library/user-event';

const {
  loginWithCredentialsMock,
  startPasskeyLoginMock,
  completePasskeyLoginMock,
  completeExternalIdentityClaimMock,
  verifyWithPasskeyMock,
  getMeMock,
  navigateMock,
  toastErrorMock,
  microsoftLoginRedirectMock,
  getCapabilitiesMock,
  createGoogleChallengeMock,
  completeGoogleMock,
} = vi.hoisted(() => ({
  loginWithCredentialsMock: vi.fn(),
  startPasskeyLoginMock: vi.fn(),
  completePasskeyLoginMock: vi.fn(),
  completeExternalIdentityClaimMock: vi.fn(),
  verifyWithPasskeyMock: vi.fn(),
  getMeMock: vi.fn(),
  navigateMock: vi.fn(),
  toastErrorMock: vi.fn(),
  microsoftLoginRedirectMock: vi.fn(),
  getCapabilitiesMock: vi.fn(),
  createGoogleChallengeMock: vi.fn(),
  completeGoogleMock: vi.fn(),
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

vi.mock('../../hooks', () => ({
  useAuth: () => ({
    setRole: vi.fn(),
    setAuthProvider: vi.fn(),
    setAccessToken: vi.fn(),
    setUseCookies: vi.fn(),
    setLoggedIn: vi.fn(),
    setCurrentUser: vi.fn(),
    login: vi.fn(),
  }),
}));

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({
    theme: 'dark',
  }),
}));

vi.mock('../AccountAccess/nativeAccountAccessReturn', () => ({
  MSENTRA_LINK_TOKEN_STORAGE_KEY: 'gaia.identity_link.msentra',
  NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY: 'gaia.account_access.native_return',
  isValidNativeAccountAccessReturn: (value: string) => value === 'https://chat.example.test/account-access/native/android/callback',
}));

vi.mock('../../config/config', () => ({
  config: {
    gaiaAuthEmailEnabled: true,
    gaiaAuthPasskeyEnabled: true,
    gaiaAuthEntraEnabled: true,
    gaiaAuthAppleEnabled: false,
    gaiaAuthEntraSsoLogoutEnabled: false,
    scopes: [],
    applePostLoginRedirectUri: 'http://localhost:3000',
  },
}));

vi.mock('../../services/AuthService', async () => {
  const actual = await vi.importActual<typeof import('../../services/AuthService')>('../../services/AuthService');
  return {
    ...actual,
    AuthService: class {
      loginWithCredentials = loginWithCredentialsMock;
      startPasskeyLogin = startPasskeyLoginMock;
      completePasskeyLogin = completePasskeyLoginMock;
      createGoogleChallenge = createGoogleChallengeMock;
      completeGoogle = completeGoogleMock;
      completeExternalIdentityClaim = completeExternalIdentityClaimMock;
      getCapabilities = getCapabilitiesMock;
    },
  };
});

vi.mock('../../services/UserService', () => ({
  UserService: class {
    getMe = getMeMock;
    registerUser = vi.fn();
  },
}));

vi.mock('../../lib/auth/msalClient', () => ({
  ensureMsalInitialized: vi.fn(),
  resolveMicrosoftAuthority: (authority?: string) => authority ?? 'https://login.microsoftonline.com/organizations',
  msalClient: {
    loginRedirect: microsoftLoginRedirectMock,
  },
}));

vi.mock('../../lib/auth/passkeys', () => ({
  isPasskeySupported: () => true,
  verifyWithPasskey: verifyWithPasskeyMock,
}));

vi.mock('react-toastify', () => ({
  toast: {
    error: toastErrorMock,
    success: vi.fn(),
  },
}));

vi.mock('../../components/Modals/SignUpModal', () => ({ default: () => null }));
vi.mock('../../components/Modals/ForgotPasswordModal', () => ({ default: () => null }));

const loginCapabilities = {
  methods: {
    email: { enabled: true },
    passkey: { enabled: true },
    microsoft: { enabled: true },
    apple: { enabled: false },
    google: { enabled: false },
  },
  features: {
    accountEmailChange: { enabled: true },
    registrationEmailConfirmation: { enabled: true },
    passwordRecovery: { enabled: true },
  },
};

function setupGoogleLogin(clientId: string) {
  const initialize = vi.fn();
  const renderButton = vi.fn();
  vi.stubGlobal('google', { accounts: { id: { initialize, renderButton } } });
  vi.stubGlobal('__gaiaGoogleIdentityRuntime__', undefined);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });

  let attempt = 0;
  createGoogleChallengeMock.mockImplementation(async () => {
    attempt += 1;
    return {
      challengeToken: `challenge-${attempt}`,
      nonce: `nonce-${attempt}`,
      expiresAt: '2099-01-01T00:00:00Z',
    };
  });

  getCapabilitiesMock.mockResolvedValue({
    ...loginCapabilities,
    methods: {
      ...loginCapabilities.methods,
      google: {
        enabled: true,
        clientId,
        redirectUri: 'https://api.gaiaframework.com/v1/auth/google/redirect',
        stateCookieDomain: 'gaiaframework.com',
      },
    },
  });

  return { initialize, renderButton };
}

describe('LoginPage', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    getCapabilitiesMock.mockResolvedValue(loginCapabilities);
  });

  it('shows account recovery entry points and pending-deletion recovery CTA after local login denial', async () => {
    loginWithCredentialsMock.mockRejectedValue(new ApiClientError(
      'This account is scheduled for deletion. Use the recovery link sent to your email to restore access.',
      { status: 403, code: 'account_pending_deletion' }
    ));

    const user = userEvent.setup();
    const { getByText, getByRole, getByLabelText } = render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );

    expect(await waitFor(() => getByText('Need account recovery email?'))).toBeInTheDocument();

    fireEvent.click(getByRole('button', { name: 'Sign In with Email' }));
    await user.type(getByLabelText('Email'), 'user@example.com');
    await user.type(getByLabelText('Password'), 'secret{Enter}');

    expect(loginWithCredentialsMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());
    expect(getByText('Open Account Recovery')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await user.click(await waitFor(() => getByRole('button', { name: 'Open Account Recovery' })));
    expect(navigateMock).toHaveBeenCalledWith('/recover-account?email=user%40example.com');
  });

  it('reveals the chooser once its methods are known and shows a capabilities error if lookup fails', async () => {
    let failLookup!: (error: Error) => void;
    getCapabilitiesMock.mockImplementationOnce(() => new Promise((_resolve, reject) => { failLookup = reject; }));
    const view = render(<MemoryRouter><LoginPage /></MemoryRouter>);
    expect(view.getByRole('status')).toHaveTextContent('Loading sign-in methods');
    expect(view.queryByRole('heading', { name: 'Welcome back' })).toBeNull();
    await act(async () => { failLookup(new Error('offline')); });
    expect(view.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    expect(view.getByRole('alert')).toHaveTextContent('Sign-in methods are temporarily unavailable');
    expect(view.queryByRole('status')).toBeNull();
  });

  it.each([true, false])('prioritizes one sign-in method when passkey support is %s', async (enabled) => {
    getCapabilitiesMock.mockResolvedValueOnce({
      ...loginCapabilities,
      methods: { ...loginCapabilities.methods, passkey: { enabled } },
    });

    const view = render(<MemoryRouter><LoginPage /></MemoryRouter>);
    const primary = await view.findByRole('button', { name: enabled ? 'Sign In with Passkey' : 'Sign In with Email' });
    expect(view.getAllByRole('button').filter(button => button.classList.contains('btn-primary'))).toEqual([primary]);
  });

  it('restores the passkey action after a failed attempt', async () => {
    startPasskeyLoginMock.mockRejectedValueOnce(new Error('Request cancelled'));
    const view = render(<MemoryRouter><LoginPage /></MemoryRouter>);
    const passkey = await view.findByRole('button', { name: 'Sign In with Passkey' });
    fireEvent.click(passkey);
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());
    expect(passkey).toBeEnabled();
    expect(passkey).toHaveTextContent('Sign In with Passkey');
  });

  it('keeps successful passkey sign-in pending through navigation and restores it on browser Back', async () => {
    startPasskeyLoginMock.mockResolvedValue({
      challengeToken: 'challenge-token',
      expiresAt: '2099-03-30T12:10:00.000Z',
      options: {},
    });
    verifyWithPasskeyMock.mockResolvedValue({ id: 'credential-1' });
    completePasskeyLoginMock.mockResolvedValue({
      session: { id: 'session-1', clientId: 'gaia-web', current: true },
      csrfToken: 'csrf-token',
    });
    getMeMock.mockResolvedValue({ role: 'user' });

    const { getByRole } = render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );

    fireEvent.click(await waitFor(() => getByRole('button', { name: 'Sign In with Passkey' })));

    await waitFor(() => expect(startPasskeyLoginMock).toHaveBeenCalled());
    await waitFor(() => expect(completePasskeyLoginMock).toHaveBeenCalledWith('challenge-token', { id: 'credential-1' }));
    await waitFor(() => expect(getMeMock).toHaveBeenCalledWith());
    const pending = getByRole('button', { name: 'Signing In...' });
    expect(pending).toBeDisabled();
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    expect(getByRole('button', { name: 'Sign In with Passkey' })).toBeEnabled();
  });

  it('silently clears a stale external-claim token after successful sign-in', async () => {
    sessionStorage.setItem('gaia.external_identity_claim.token', 'stale-token');
    sessionStorage.setItem('gaia.external_identity_claim.provider', 'discord');
    startPasskeyLoginMock.mockResolvedValue({
      challengeToken: 'challenge-token',
      expiresAt: '2099-03-30T12:10:00.000Z',
      options: {},
    });
    verifyWithPasskeyMock.mockResolvedValue({ id: 'credential-1' });
    completePasskeyLoginMock.mockResolvedValue({
      session: { id: 'session-1', clientId: 'gaia-web', current: true },
      csrfToken: 'csrf-token',
    });
    completeExternalIdentityClaimMock.mockRejectedValue(new Error('Invalid or expired external identity claim token'));
    getMeMock.mockResolvedValue({ role: 'user' });

    const { getByRole } = render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );

    fireEvent.click(await waitFor(() => getByRole('button', { name: 'Sign In with Passkey' })));

    await waitFor(() => expect(completeExternalIdentityClaimMock).toHaveBeenCalledWith('stale-token'));
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('gaia.external_identity_claim.token')).toBeNull();
  });

  it('opens email sign-in when a native OAuth client requests that method', async () => {
    const { findByRole } = render(
      <MemoryRouter initialEntries={['/login?native_oauth=1&login_method=email&redirect=%2Fapi%2Fv1%2Foauth%2Fauthorize']}>
        <LoginPage />
      </MemoryRouter>
    );

    expect(await findByRole('heading', { name: 'Sign in to GAIA' })).toBeInTheDocument();
    expect(await findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows the account chooser for a fresh native authorization', async () => {
    const { getByRole, getByText } = render(
      <MemoryRouter initialEntries={['/login?native_oauth=1&prompt=login&redirect=%2Fapi%2Fv1%2Foauth%2Fauthorize']}>
        <LoginPage />
      </MemoryRouter>
    );

    expect(await waitFor(() => getByRole('heading', { name: 'Choose an account' }))).toBeInTheDocument();
    expect(getByText('Sign in with the GAIA account you want to use with this app.')).toBeInTheDocument();
    expect(getByRole('button', { name: 'Sign In with Email' })).toBeInTheDocument();
    expect(getByRole('button', { name: 'Continue with Microsoft' })).toBeInTheDocument();
  });

  it('starts Microsoft sign-in once when a native OAuth client requests that method', async () => {
    const { getByText, queryByRole } = render(
      <MemoryRouter initialEntries={['/login?native_oauth=1&login_method=msentra&redirect=%2Fapi%2Fv1%2Foauth%2Fauthorize']}>
        <LoginPage />
      </MemoryRouter>
    );

    expect(getByText('Opening Microsoft sign-in...')).toBeInTheDocument();
    expect(queryByRole('button', { name: 'Continue with Microsoft' })).not.toBeInTheDocument();
    await waitFor(() => expect(microsoftLoginRedirectMock).toHaveBeenCalledTimes(1));
    expect(microsoftLoginRedirectMock).toHaveBeenCalledWith({
      scopes: [],
      prompt: 'select_account',
      authority: 'https://login.microsoftonline.com/organizations',
    });
  });

  it('persists the exact Android Account Access return before Microsoft redirect', async () => {
    const returnUri = 'https://chat.example.test/account-access/native/android/callback';
    render(
      <MemoryRouter initialEntries={[`/login?native_oauth=1&login_method=msentra&linkToken=link-token&return_uri=${encodeURIComponent(returnUri)}`]}>
        <LoginPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(microsoftLoginRedirectMock).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem('gaia.identity_link.msentra')).toBe('link-token');
    expect(sessionStorage.getItem('gaia.account_access.native_return')).toBe(returnUri);
  });

  it('forces a fresh Microsoft interaction for operation reauthentication', async () => {
    const { getByRole } = render(
      <MemoryRouter initialEntries={['/login?redirect=%2Fcli%2Fauthorize-operation%3Frequest%3Drequest-1&reauth=1']}>
        <LoginPage />
      </MemoryRouter>
    );

    fireEvent.click(await waitFor(() => getByRole('button', { name: 'Continue with Microsoft' })));

    await waitFor(() => expect(microsoftLoginRedirectMock).toHaveBeenCalledWith({
      scopes: [],
      prompt: 'login',
      authority: 'https://login.microsoftonline.com/organizations',
    }));
  });

  it('shares the native Google redirect state across both button themes', async () => {
    const { initialize, renderButton } = setupGoogleLogin('native-client');
    render(
      <MemoryRouter initialEntries={['/login?native_oauth=1&prompt=login&redirect=%2Fapi%2Fv1%2Foauth%2Fauthorize']}>
        <LoginPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(renderButton).toHaveBeenCalledTimes(2));
    expect(initialize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ux_mode: 'redirect',
      login_uri: 'https://api.gaiaframework.com/v1/auth/google/redirect',
      state_cookie_domain: 'gaiaframework.com',
    }));
    for (const theme of ['outline', 'filled_black']) {
      expect(renderButton).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({
        theme,
        state: 'challenge-1.nonce-1',
        click_listener: expect.any(Function),
      }));
    }
  });

  it('allows a fresh Google popup after canceling two-factor verification', async () => {
    const { initialize, renderButton } = setupGoogleLogin('popup-client');
    completeGoogleMock.mockResolvedValue({
      requiresTotp: true,
      primaryAuthMethod: 'federated',
      challengeToken: 'second-factor',
      expiresAt: '2099-01-01T00:00:00Z',
    });

    const view = render(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(renderButton).toHaveBeenCalledTimes(2));
    expect(initialize.mock.calls[0][0].ux_mode).toBe('popup');
    await act(async () => {
      initialize.mock.calls[0][0].callback({ credential: 'first' });
    });
    await userEvent.click(await view.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(initialize).toHaveBeenCalledTimes(2));
    await act(async () => {
      initialize.mock.calls[1][0].callback({ credential: 'second' });
    });
    expect(completeGoogleMock).toHaveBeenLastCalledWith(expect.objectContaining({
      credential: 'second',
      challengeToken: 'challenge-2',
      nonce: 'nonce-2',
    }));
  });
});
