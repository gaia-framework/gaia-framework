import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleIdentityButtonProps } from '@gaia-framework/auth-ui';
import { ApiClientError } from '../../services/AuthService';
import type { UserIdentitySummary } from '../../services/UserService';
import AdminGoogleIdentityCard from './AdminGoogleIdentityCard';

const mocks = vi.hoisted(() => ({
  getCapabilities: vi.fn(), createIdentityLinkToken: vi.fn(), createGoogleChallenge: vi.fn(), completeGoogle: vi.fn(),
  unlinkIdentity: vi.fn(), stepUp: vi.fn(), passkeySupported: vi.fn(), onRefresh: vi.fn(), onReauthenticate: vi.fn(), onBusyChange: vi.fn(),
  googleProps: null as GoogleIdentityButtonProps | null,
}));
const authService = { getCapabilities: mocks.getCapabilities, createIdentityLinkToken: mocks.createIdentityLinkToken, createGoogleChallenge: mocks.createGoogleChallenge, completeGoogle: mocks.completeGoogle };
const userService = { unlinkIdentity: mocks.unlinkIdentity };
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ authService, userService }) }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ accessToken: 'test-session', currentUser: { authenticators: [{ type: 'webauthn' }] } }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../lib/auth/passkeys', () => ({ isPasskeySupported: mocks.passkeySupported, verifyWithPasskey: vi.fn() }));
vi.mock('../../services/AuthService', async importOriginal => ({ ...await importOriginal<typeof import('../../services/AuthService')>(), completePasskeyStepUpFlow: mocks.stepUp }));
vi.mock('@gaia-framework/auth-ui', () => ({ GoogleIdentityButton: (props: GoogleIdentityButtonProps) => {
  mocks.googleProps = props;
  return <button disabled={props.disabled}>Google account chooser</button>;
} }));

const identity: UserIdentitySummary = { id: 'google-identity-1', provider: 'google', providerUserId: 'google-subject', email: 'admin@example.com', providerDisplayName: 'Test administrator', createdAt: '2026-09-06T00:00:00Z', updatedAt: '2026-09-06T00:00:00Z', verifiedAt: '2026-09-06T00:00:00Z' };
const challenge = { challengeToken: 'test-challenge', nonce: 'test-nonce', expiresAt: '2026-09-06T23:59:00Z' };
const renderCard = (identities: UserIdentitySummary[] = []) => render(<AdminGoogleIdentityCard identities={identities} disabled={false} onBusyChange={mocks.onBusyChange} onRefresh={mocks.onRefresh} onReauthenticate={mocks.onReauthenticate} />);
const startLink = async () => {
  const button = await screen.findByRole('button', { name: 'Link Google' });
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => { fireEvent.click(button); });
  await screen.findByRole('button', { name: 'Google account chooser' });
  return mocks.googleProps!;
};

describe('Admin Google identity linking', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.googleProps = null;
    mocks.getCapabilities.mockResolvedValue({ methods: { google: { enabled: true, clientId: 'test-google-client' } } });
    mocks.createIdentityLinkToken.mockResolvedValue({ flow: 'native_credential', linkToken: 'test-link-token' });
    mocks.createGoogleChallenge.mockResolvedValue(challenge);
    mocks.completeGoogle.mockResolvedValue({ linked: true, provider: 'google' });
    mocks.stepUp.mockResolvedValue({ verificationToken: 'verified-passkey-token' });
    mocks.passkeySupported.mockReturnValue(true);
  });

  it('uses the authenticated linking purpose, nonce and token, then refreshes the same account', async () => {
    renderCard();
    const widget = await startLink();
    expect(mocks.createIdentityLinkToken).toHaveBeenCalledWith('google', { accessToken: 'test-session', redirectUri: expect.stringMatching(/\/security$/), passkeyVerificationToken: undefined });
    expect(widget.clientId).toBe('test-google-client');
    await act(async () => { await widget.createChallenge(); });
    expect(mocks.createGoogleChallenge).toHaveBeenCalledWith('identity_link', { accessToken: 'test-session', authorizationToken: 'test-link-token' });
    await act(async () => { await widget.complete('test-google-credential', challenge); });
    expect(mocks.completeGoogle).toHaveBeenCalledWith({ purpose: 'identity_link', challengeToken: 'test-challenge', nonce: 'test-nonce', credential: 'test-google-credential', authorizationToken: 'test-link-token', accessToken: 'test-session' });
    expect(mocks.onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Google linked successfully.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Google account chooser' })).not.toBeInTheDocument();
  });

  it('ignores a cancelled popup response even after another attempt starts', async () => {
    renderCard();
    const oldWidget = await startLink();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel linking' }));
    const nextWidget = await startLink();
    expect(nextWidget.challengeScope).not.toBe(oldWidget.challengeScope);
    await act(async () => { await oldWidget.complete('cancelled-credential', challenge); oldWidget.onError?.(new Error('late error')); });
    expect(mocks.completeGoogle).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Google account chooser' })).toBeInTheDocument();
    await act(async () => { await nextWidget.complete('current-credential', challenge); });
    expect(mocks.completeGoogle).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['identity_link_conflict', /already linked to another GAIA account/],
    ['google_account_not_allowed', /not allowed for this GAIA deployment/],
    ['google_hosted_domain_not_allowed', /allowed Google Workspace domain/],
    ['google_challenge_replayed', /no longer valid/],
  ])('displays %s and resets the chooser for a fresh attempt', async (code, message) => {
    renderCard();
    const widget = await startLink();
    act(() => widget.onError?.(new ApiClientError('Service rejection', { code, status: 400 })));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'Link Google' })).toBeEnabled();
    expect(mocks.onRefresh).not.toHaveBeenCalled();
  });

  it('keeps linking blocked until passkey assurance succeeds and passes the verification token', async () => {
    mocks.createIdentityLinkToken.mockRejectedValueOnce(new ApiClientError('Recent sign-in required', { code: 'assurance_required', status: 403 }));
    renderCard();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Link Google' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Link Google' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify with passkey' }));
    await screen.findByRole('button', { name: 'Google account chooser' });
    expect(mocks.stepUp).toHaveBeenCalledWith(authService, 'identity_linking', { accessToken: 'test-session', verifyWithPasskeyImpl: expect.any(Function) });
    expect(mocks.createIdentityLinkToken).toHaveBeenLastCalledWith('google', expect.objectContaining({ passkeyVerificationToken: 'verified-passkey-token' }));
  });

  it('offers reauthentication when passkey verification is unavailable', async () => {
    mocks.createIdentityLinkToken.mockRejectedValue(new ApiClientError('Recent sign-in required', { code: 'assurance_required' }));
    mocks.passkeySupported.mockReturnValue(false);
    renderCard();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Link Google' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Link Google' }));
    const signInAgain = await screen.findByRole('button', { name: 'Sign in again' });
    expect(screen.queryByRole('button', { name: 'Verify with passkey' })).not.toBeInTheDocument();
    expect(mocks.stepUp).not.toHaveBeenCalled();
    fireEvent.click(signInAgain);
    expect(mocks.onReauthenticate).toHaveBeenCalledOnce();
  });

  it('offers only reauthentication for unlink assurance in unsupported browsers', async () => {
    mocks.passkeySupported.mockReturnValue(false);
    mocks.unlinkIdentity.mockRejectedValue(new ApiClientError('Recent sign-in required', { code: 'assurance_required' }));
    renderCard([identity]);
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Unlink' }));
    const signInAgain = await dialog.findByRole('button', { name: 'Sign in again' });
    expect(dialog.queryByRole('button', { name: 'Verify with passkey' })).not.toBeInTheDocument();
    fireEvent.click(signInAgain);
    expect(mocks.onReauthenticate).toHaveBeenCalledOnce();
    expect(mocks.stepUp).not.toHaveBeenCalled();
    expect(mocks.unlinkIdentity).toHaveBeenCalledOnce();
    expect(mocks.onRefresh).not.toHaveBeenCalled();
  });

  it('retains linked identities when Google is disabled and confirms unlink with the same assurance token', async () => {
    mocks.getCapabilities.mockResolvedValue({ methods: { google: { enabled: false } } });
    mocks.unlinkIdentity.mockRejectedValueOnce(new ApiClientError('Recent sign-in required', { code: 'assurance_required' })).mockResolvedValueOnce(undefined);
    renderCard([identity]);
    expect(screen.getByText('admin@example.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add another Google' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(mocks.unlinkIdentity).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Unlink' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify with passkey' }));
    await waitFor(() => expect(mocks.unlinkIdentity).toHaveBeenLastCalledWith('google-identity-1', 'test-session', 'verified-passkey-token'));
    expect(mocks.onRefresh).toHaveBeenCalledOnce();
  });

  it('fails closed when provider availability cannot be loaded', async () => {
    mocks.getCapabilities.mockRejectedValue(new Error('offline'));
    renderCard();
    expect(await screen.findByRole('alert')).toHaveTextContent('availability could not be loaded');
    expect(screen.getByRole('button', { name: 'Link Google' })).toBeDisabled();
    expect(mocks.createIdentityLinkToken).not.toHaveBeenCalled();
  });

  it('prevents duplicate authorization requests and keeps other provider actions busy until cancellation', async () => {
    let resolve!: (value: { flow: string; linkToken: string }) => void;
    mocks.createIdentityLinkToken.mockReturnValue(new Promise(value => { resolve = value; }));
    renderCard();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Link Google' })).toBeEnabled());
    const start = screen.getByRole('button', { name: 'Link Google' });
    fireEvent.click(start);
    fireEvent.click(start);
    expect(mocks.createIdentityLinkToken).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Connecting…' })).toBeDisabled();
    expect(mocks.onBusyChange).toHaveBeenLastCalledWith(true);
    mocks.onBusyChange.mockClear();
    await act(async () => resolve({ flow: 'native_credential', linkToken: 'test-link-token' }));
    expect(mocks.onBusyChange).not.toHaveBeenCalledWith(false);
    expect(mocks.onBusyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel linking' }));
    expect(mocks.onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('clears the parent busy state when an active chooser unmounts', async () => {
    const view = renderCard();
    await startLink();
    expect(mocks.onBusyChange).toHaveBeenLastCalledWith(true);
    mocks.onBusyChange.mockClear();
    view.unmount();
    expect(mocks.onBusyChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('rejects an unexpected authorization flow without loading Google or following its redirect', async () => {
    mocks.createIdentityLinkToken.mockResolvedValue({ flow: 'provider_redirect', authorizationUrl: 'https://example.com/unexpected' });
    renderCard();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Link Google' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Link Google' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Google could not be linked');
    expect(mocks.googleProps).toBeNull();
    expect(mocks.completeGoogle).not.toHaveBeenCalled();
  });
});
