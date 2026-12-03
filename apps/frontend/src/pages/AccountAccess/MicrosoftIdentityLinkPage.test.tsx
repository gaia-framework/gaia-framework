import '@testing-library/jest-dom';
import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MicrosoftIdentityLinkPage from './MicrosoftIdentityLinkPage';
import {
  MSENTRA_LINK_TOKEN_STORAGE_KEY,
  NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY,
} from './nativeAccountAccessReturn';

const mocks = vi.hoisted(() => ({ capabilities: vi.fn(), redirect: vi.fn() }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../../services/AuthService', () => ({
  AuthService: class {
    getCapabilities = mocks.capabilities;
  },
}));
vi.mock('../../lib/auth/msalClient', () => ({
  ensureMsalInitialized: async () => {},
  msalClient: { loginRedirect: mocks.redirect },
  resolveMicrosoftAuthority: (authority: string) => authority,
  presentMicrosoftAuthenticationError: () => ({ message: 'Microsoft could not open.' }),
}));

const appleReturn = 'com.gaiaframework.gaia:/account-access/callback?client_state=' + 'a'.repeat(43);
const windowsReturn = 'http://127.0.0.1:56789/account-access/callback?native_mode=self_hosted&client_state=' + 'w'.repeat(43);
function openLink(returnUri: string, detailed = false) {
  const query = new URLSearchParams({ link_token: 'one-time-token', return_uri: returnUri });
  if (detailed) query.set('link_result', 'v1');
  window.history.replaceState(null, '', '/account-access/microsoft/link?' + query);
  return render(<StrictMode><MicrosoftIdentityLinkPage /></StrictMode>);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.capabilities.mockResolvedValue({ methods: { microsoft: { enabled: true, authority: 'common' } } });
});

afterEach(() => {
  sessionStorage.removeItem(MSENTRA_LINK_TOKEN_STORAGE_KEY);
  sessionStorage.removeItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY);
});

it.each([appleReturn, windowsReturn])('starts one Microsoft redirect automatically for %s', async returnUri => {
  openLink(returnUri);
  expect(window.location.search).toBe('');
  await waitFor(() => expect(mocks.redirect).toHaveBeenCalledWith(expect.objectContaining({
    prompt: 'select_account', redirectStartPage: new URL('/auth/callback', window.location.origin).href,
  })));
  expect(sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY)).toBe('one-time-token');
  expect(sessionStorage.getItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY)).toBe(returnUri);
  expect(mocks.redirect).toHaveBeenCalledTimes(1);
  expect(mocks.redirect.mock.calls[0][0]).not.toHaveProperty('state');
  expect(screen.queryByRole('button')).toBeNull();
});

it('passes the negotiated result version through the Microsoft redirect', async () => {
  openLink('https://connect.gaiaframework.com/account-access/native/android/callback?native_mode=self_hosted&client_state=' + 'a'.repeat(43), true);
  await waitFor(() => expect(mocks.redirect).toHaveBeenCalledWith(expect.objectContaining({
    state: 'gaia-microsoft-link-outcome-v1',
  })));
});

it('rejects an invalid return before starting or storing a handoff', () => {
  openLink(appleReturn + '&next=other');
  expect(screen.queryByRole('button')).toBeNull();
  expect(window.location.search).toBe('');
  expect(mocks.capabilities).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY)).toBeNull();
});

it('clears the pending transaction and permits retry when Microsoft cannot open', async () => {
  mocks.redirect.mockRejectedValueOnce(new Error('redirect failed'));
  openLink(appleReturn);
  expect(await screen.findByText('Microsoft could not open.')).toBeVisible();
  expect(sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY)).toBeNull();
  expect(sessionStorage.getItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY)).toBeNull();
  expect(mocks.redirect).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(mocks.redirect).toHaveBeenCalledTimes(2));
  expect(sessionStorage.getItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY)).toBe(appleReturn);
});

it('does not redirect when the server has disabled Microsoft sign-in', async () => {
  mocks.capabilities.mockResolvedValue({ methods: { microsoft: { enabled: false } } });
  openLink(windowsReturn);
  expect(await screen.findByText('Microsoft sign-in is unavailable on this server.')).toBeVisible();
  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY)).toBeNull();
});

it('does not start an account handoff after leaving the page', async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  mocks.capabilities.mockImplementation(async () => {
    await pending;
    return { methods: { microsoft: { enabled: true } } };
  });
  openLink(windowsReturn).unmount();
  finish();
  await pending;
  await Promise.resolve();
  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY)).toBeNull();
});
