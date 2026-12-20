import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PasskeyAccountAccessPage from './PasskeyAccountAccessPage';

vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  complete: vi.fn(),
  createPasskey: vi.fn(),
  verifyWithPasskey: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock('./nativeAccountAccessReturn', async importOriginal => ({
  ...await importOriginal<typeof import('./nativeAccountAccessReturn')>(),
  replaceNativeAccountAccessLocation: mocks.navigate,
}));

vi.mock('../../services/AuthService', () => ({
  AuthService: class {
    startHostedPasskeyAccountAccess = mocks.start;
    completeHostedPasskeyAccountAccess = mocks.complete;
  },
}));

vi.mock('../../lib/auth/passkeys', () => ({
  createPasskey: mocks.createPasskey,
  verifyWithPasskey: mocks.verifyWithPasskey,
}));

describe('PasskeyAccountAccessPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/account-access/passkeys?action_token=one-time-action');
    mocks.complete.mockRejectedValue(new Error('completion stopped for test'));
  });

  it('strips the one-time action token and runs enrollment through WebAuthn creation', async () => {
    mocks.start.mockResolvedValue({
      challengeToken: 'challenge-token',
      expiresAt: '2099-01-01T00:00:00.000Z',
      options: { challenge: 'registration-challenge' },
    });
    mocks.createPasskey.mockResolvedValue({ id: 'credential-1' });

    render(<PasskeyAccountAccessPage />);
    expect(window.location.pathname).toBe('/account-access/passkeys');
    expect(window.location.search).toBe('');

    const action = screen.getByRole('button', { name: 'Continue with passkey' });
    expect(action).toHaveClass('btn-primary');
    expect(action.closest('.login-actions')).toHaveClass('gaia-themed-actions');
    expect(action.closest('.login-panel')).toHaveClass('login-page__content');
    fireEvent.click(action);

    await waitFor(() => expect(mocks.createPasskey).toHaveBeenCalledWith({ challenge: 'registration-challenge' }));
    expect(mocks.verifyWithPasskey).not.toHaveBeenCalled();
    expect(mocks.complete).toHaveBeenCalledWith(
      'one-time-action',
      'challenge-token',
      { id: 'credential-1' },
    );
  });

  it('uses WebAuthn verification for an identity-linking step-up action', async () => {
    mocks.start.mockResolvedValue({
      action: 'identity_linking',
      challengeToken: 'challenge-token',
      expiresAt: '2099-01-01T00:00:00.000Z',
      options: { challenge: 'authentication-challenge' },
    });
    mocks.verifyWithPasskey.mockResolvedValue({ id: 'credential-1' });

    render(<PasskeyAccountAccessPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue with passkey' }));

    await waitFor(() => expect(mocks.verifyWithPasskey).toHaveBeenCalledWith({ challenge: 'authentication-challenge' }));
    expect(mocks.createPasskey).not.toHaveBeenCalled();
  });

  it('offers the same completed return when the browser requires a gesture to reopen GAIA', async () => {
    const returnUri = 'com.gaiaframework.gaia:/account-access/callback?client_state=' + 's'.repeat(43);
    mocks.start.mockResolvedValue({ action: 'identity_linking', challengeToken: 'challenge', options: {} });
    mocks.verifyWithPasskey.mockResolvedValue({ id: 'credential-1' });
    mocks.complete.mockResolvedValue({ action: 'identity_linking', returnUri });

    render(<PasskeyAccountAccessPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue with passkey' }));

    const expected = returnUri + '&passkeyStatus=success&passkeyAction=identity_linking';
    expect(await screen.findByRole('link', { name: 'Return to GAIA' })).toHaveAttribute('href', expected);
    expect(mocks.navigate).toHaveBeenCalledWith(expected);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
