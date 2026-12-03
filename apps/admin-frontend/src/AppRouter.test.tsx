import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import AppRouter from './AppRouter';
import { config } from './config/config';
import logger from './utils/logger';

const { auth, msal } = vi.hoisted(() => ({ msal: { getActiveAccount: vi.fn(), getAllAccounts: vi.fn(), logoutRedirect: vi.fn(), clearCache: vi.fn() }, auth: { isLoggedIn: false, authResolved: true, role: '', authProvider: null, clearAuthState: vi.fn() } }));
vi.mock('./hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('./services/AuthService', () => ({ AuthService: class { logout = vi.fn(); }, consumePostLoginRedirect: () => null }));
vi.mock('./lib/auth/msalClient', () => ({ ensureMsalInitialized: vi.fn(), msalClient: msal }));
vi.mock('./pages/AdminDashboardPage/AdminShell', () => ({ default: ({ activeSection, onLogout }: { activeSection: string; onLogout: () => Promise<void> }) => <><h1>Admin section: {activeSection}</h1><button onClick={() => void onLogout()}>Sign out</button></> }));
vi.mock('./pages/LoginPage/LoginPage', () => ({ default: () => <h1>Sign in</h1> }));

function CurrentRoute() { return <output aria-label="Current route">{useLocation().pathname}{useLocation().search}</output>; }

describe('Admin route protection', () => {
  it('keeps the Microsoft account fallback and handles a cache failure after the redirect returns', async () => {
    const previous = config.gaiaAuthEntraSsoLogoutEnabled;
    const account = { homeAccountId: 'selected' };
    const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    Object.assign(auth, { isLoggedIn: true, authResolved: true, role: 'owner', authProvider: 'msal' });
    config.gaiaAuthEntraSsoLogoutEnabled = true;
    msal.getAllAccounts.mockReturnValue([account, { homeAccountId: 'other' }]);
    msal.clearCache.mockRejectedValueOnce(new Error('storage unavailable'));
    try {
      render(<MemoryRouter initialEntries={['/account']}><AppRouter /></MemoryRouter>);
      fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
      await waitFor(() => expect(warning).toHaveBeenCalledOnce());
      expect(msal.logoutRedirect).toHaveBeenCalledWith({ account, postLogoutRedirectUri: config.logoutRedirectUri });
      expect(auth.clearAuthState).toHaveBeenCalledOnce();
    } finally {
      warning.mockRestore();
      config.gaiaAuthEntraSsoLogoutEnabled = previous;
      auth.authProvider = null;
    }
  });

  it.each(['admin', 'owner'])('allows the account page for a signed-in %s', async role => {
    Object.assign(auth, { isLoggedIn: true, authResolved: true, role });
    render(<MemoryRouter initialEntries={['/account']}><AppRouter /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Admin section: account' })).toBeInTheDocument();
  });

  it.each([false, true])('requires administrator access and preserves the return route (signed in: %s)', async isLoggedIn => {
    Object.assign(auth, { isLoggedIn, authResolved: true, role: isLoggedIn ? 'user' : '' });
    render(<MemoryRouter initialEntries={['/account']}><AppRouter /><CurrentRoute /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText('Current route')).toHaveTextContent('/login?redirect=%2Faccount');
    expect(screen.queryByRole('heading', { name: 'Admin section: account' })).not.toBeInTheDocument();
  });
  it.each([['admin', true], ['owner', true], ['user', false], ['', false]])('protects system status for role %s', async (role, allowed) => {
    Object.assign(auth, { isLoggedIn: !!role, authResolved: true, role });
    render(<MemoryRouter initialEntries={['/system-status']}><AppRouter /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: allowed ? 'Admin section: systemStatus' : 'Sign in' })).toBeInTheDocument();
  });

});
