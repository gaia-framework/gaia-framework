import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AuthCallbackPage from './AuthCallbackPage';

const { auth, getMe, logout, errorToast } = vi.hoisted(() => ({
  auth: {
    login: vi.fn(),
    setAccessToken: vi.fn(),
    setUseCookies: vi.fn(),
    setLoggedIn: vi.fn(),
    setRole: vi.fn(),
    setAuthProvider: vi.fn(),
    setCurrentUser: vi.fn(),
  },
  getMe: vi.fn(),
  logout: vi.fn(),
  errorToast: vi.fn(),
}));

vi.mock('../../hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('../../services/UserService', () => ({ UserService: class { getMe = getMe; } }));
vi.mock('../../services/AuthService', () => ({
  ApiClientError: class extends Error {},
  AuthService: class {
    loginWithMsal = vi.fn().mockResolvedValue({});
    logout = logout;
  },
}));
vi.mock('../../lib/auth/msalClient', () => ({
  ensureMsalInitialized: vi.fn(),
  msalClient: { handleRedirectPromise: vi.fn().mockResolvedValue({ accessToken: 'test-token' }) },
  presentMicrosoftAuthenticationError: () => ({ code: 'provider_error', message: 'Microsoft sign-in failed.' }),
}));
vi.mock('react-toastify', () => ({ toast: { error: errorToast } }));

function renderCallback() {
  return render(
    <MemoryRouter initialEntries={['/auth/callback']}>
      <Routes>
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/login" element={<h1>Sign in</h1>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('GAIA Admin Microsoft callback', () => {
  beforeEach(() => vi.clearAllMocks());

  it('signs out a regular user and tells them how to request admin access', async () => {
    getMe.mockResolvedValue({ role: 'user' });
    renderCallback();

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(logout).toHaveBeenCalledOnce();
    expect(auth.setLoggedIn).toHaveBeenCalledWith(false);
    expect(errorToast).toHaveBeenCalledOnce();
    expect(errorToast).toHaveBeenCalledWith('Microsoft sign-in succeeded. Ask a GAIA administrator to grant this account admin access.');
    expect(auth.login).not.toHaveBeenCalled();
  });

  it.each(['admin', 'owner'])('continues into the dashboard for a signed-in %s', async role => {
    getMe.mockResolvedValue({ role });
    renderCallback();

    await waitFor(() => expect(auth.login).toHaveBeenCalledOnce());
    expect(auth.setRole).toHaveBeenCalledWith(role);
    expect(auth.setLoggedIn).toHaveBeenCalledWith(true);
    expect(logout).not.toHaveBeenCalled();
    expect(errorToast).not.toHaveBeenCalled();
  });
});
