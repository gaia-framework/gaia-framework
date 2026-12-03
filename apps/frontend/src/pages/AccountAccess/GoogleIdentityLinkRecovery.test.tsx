import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApiClientError, AuthService } from '../../services/AuthService';
import GoogleIdentityLinkPage from './GoogleIdentityLinkPage';

vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('@gaia-framework/auth-ui', () => ({
  GoogleIdentityButton: ({ complete }: { complete: (credential: string) => Promise<void> }) => (
    <button onClick={() => void complete('first-credential')}>Select Google account</button>
  ),
}));

it('lets a person choose a different Google identity after a deployment policy denial', async () => {
  vi.spyOn(AuthService.prototype, 'getCapabilities').mockResolvedValue({
    methods: { google: { enabled: true, clientId: 'test-client' } },
  } as Awaited<ReturnType<AuthService['getCapabilities']>>);
  vi.spyOn(AuthService.prototype, 'completeGoogleHostedLink').mockRejectedValue(
    new ApiClientError('Account denied', { status: 403, code: 'google_account_not_allowed' }),
  );
  const query = new URLSearchParams({
    link_token: 'request',
    return_uri: 'com.gaiaframework.gaia:/account-access/callback?client_state=' + 'a'.repeat(43),
  });
  window.history.replaceState(null, '', '/account-access/google/link?' + query);
  try {
    render(<GoogleIdentityLinkPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Select Google account' }));
    expect(await screen.findByRole('heading', { name: 'Google account isn’t allowed' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Return to GAIA' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Choose another account' }));
    expect(screen.getByRole('button', { name: 'Select Google account' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Add Google sign-in' })).toBeVisible();
    expect(window.location.search).toBe('');
  } finally {
    vi.restoreAllMocks();
  }
});
