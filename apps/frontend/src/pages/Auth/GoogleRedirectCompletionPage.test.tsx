import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import GoogleRedirectCompletionPage from './GoogleRedirectCompletionPage';

const {
  consumeResult,
  getMe,
  login,
  setRole,
  setCurrentUser,
  setAuthProvider,
  setAccessToken,
  setUseCookies,
  setLoggedIn,
  replaceLocation,
  storeError,
  consumeReturn,
  clearReturn,
} = vi.hoisted(() => ({
  consumeResult: vi.fn(),
  getMe: vi.fn(),
  login: vi.fn(),
  setRole: vi.fn(),
  setCurrentUser: vi.fn(),
  setAuthProvider: vi.fn(),
  setAccessToken: vi.fn(),
  setUseCookies: vi.fn(),
  setLoggedIn: vi.fn(),
  replaceLocation: vi.fn(),
  storeError: vi.fn(),
  consumeReturn: vi.fn(() => '/login?native_oauth=1&prompt=login'),
  clearReturn: vi.fn(),
}));

vi.mock('../../services/AuthService', () => ({
  AuthService: class { consumeGoogleRedirectResult = consumeResult; },
}));

vi.mock('../../services/UserService', () => ({
  UserService: class { getMe = getMe; },
}));

vi.mock('../../hooks', () => ({
  useAuth: () => ({
    login,
    setRole,
    setCurrentUser,
    setAuthProvider,
    setAccessToken,
    setUseCookies,
    setLoggedIn,
  }),
}));

vi.mock('../../utils/googleRedirectFlow', () => ({
  TOTP_CHALLENGE_STORAGE_KEY: 'gaia.auth.totp.challenge',
  clearGoogleRedirectReturn: clearReturn,
  consumeGoogleRedirectReturn: consumeReturn,
  replaceGoogleRedirectLocation: replaceLocation,
  storeGoogleRedirectError: storeError,
}));

describe('GoogleRedirectCompletionPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
  });

  it('restores the cookie session and continues the original native authorization', async () => {
    consumeResult.mockResolvedValue({ kind: 'success' });
    getMe.mockResolvedValue({ id: 'user-1', role: 'owner' });
    login.mockResolvedValue(undefined);

    render(<GoogleRedirectCompletionPage />);

    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(setCurrentUser).toHaveBeenCalledWith({ id: 'user-1', role: 'owner' });
    expect(setRole).toHaveBeenCalledWith('owner');
    expect(setAuthProvider).toHaveBeenCalledWith('google');
    expect(setUseCookies).toHaveBeenCalledWith(true);
    expect(setLoggedIn).toHaveBeenCalledWith(true);
    expect(clearReturn).toHaveBeenCalledTimes(1);
    expect(replaceLocation).not.toHaveBeenCalled();
  });

  it('hands a federated TOTP challenge back to the existing login modal', async () => {
    const challenge = {
      requiresTotp: true,
      challengeToken: 'c'.repeat(43),
      expiresAt: '2099-01-01T00:00:00.000Z',
      primaryAuthMethod: 'federated',
    };
    consumeResult.mockResolvedValue({ kind: 'totp', challenge });

    render(<GoogleRedirectCompletionPage />);

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledWith('/login'));
    expect(JSON.parse(sessionStorage.getItem('gaia.auth.totp.challenge') ?? '{}')).toEqual(challenge);
    expect(clearReturn).toHaveBeenCalledTimes(1);
    expect(login).not.toHaveBeenCalled();
  });

  it('returns to the original hosted login with a sanitized failure message', async () => {
    consumeResult.mockResolvedValue({
      kind: 'error',
      code: 'access_denied',
      message: 'This account is not allowed to access GAIA.',
    });

    render(<GoogleRedirectCompletionPage />);

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledWith('/login?native_oauth=1&prompt=login'));
    expect(storeError).toHaveBeenCalledWith('This account is not allowed to access GAIA.');
    expect(login).not.toHaveBeenCalled();
  });
});
