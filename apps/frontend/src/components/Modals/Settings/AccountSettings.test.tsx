import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import AccountSettings from './AccountSettings';
import {
  SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY,
} from '../../../constants/selfServiceVerification';
import { POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY } from '../../../constants/postLogout';

const {
  logoutMock,
  requestAccountDeletionMock,
  getMeMock,
  startSelfServiceVerificationMock,
  startPasskeyStepUpMock,
  completePasskeyStepUpMock,
  startTotpStepUpMock,
  completeTotpStepUpMock,
  verifyWithPasskeyMock,
  ensureMsalInitializedMock,
  loginRedirectMock,
  accessTokenMock,
  getCapabilitiesMock,
} = vi.hoisted(() => ({
  logoutMock: vi.fn(),
  requestAccountDeletionMock: vi.fn().mockResolvedValue({
    message: 'Account deletion scheduled successfully',
    scheduledFor: '2026-04-06T00:00:00.000Z',
  }),
  getMeMock: vi.fn().mockResolvedValue({ identities: [{ provider: 'email' }] }),
  startSelfServiceVerificationMock: vi.fn(),
  startPasskeyStepUpMock: vi.fn(),
  completePasskeyStepUpMock: vi.fn(),
  startTotpStepUpMock: vi.fn(),
  completeTotpStepUpMock: vi.fn(),
  verifyWithPasskeyMock: vi.fn(),
  ensureMsalInitializedMock: vi.fn().mockResolvedValue(undefined),
  loginRedirectMock: vi.fn().mockResolvedValue(undefined),
  accessTokenMock: { value: 'token' },
  getCapabilitiesMock: vi.fn(),
}));

vi.mock('../../../config/config', () => ({
  config: {
    gaiaAuthTotpEnabled: true,
    scopes: [],
  },
}));

vi.mock('../../../hooks/useAuth', () => ({
  useAuth: () => ({ accessToken: accessTokenMock.value, logout: logoutMock }),
}));

vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({
    authService: {
      getCapabilities: getCapabilitiesMock,
      startSelfServiceVerification: startSelfServiceVerificationMock,
      startPasskeyStepUp: startPasskeyStepUpMock,
      completePasskeyStepUp: completePasskeyStepUpMock,
      startTotpStepUp: startTotpStepUpMock,
      completeTotpStepUp: completeTotpStepUpMock,
    },
    userService: {
      getMe: getMeMock,
      requestAccountDeletion: requestAccountDeletionMock,
      resolveDuplicateAccount: vi.fn().mockResolvedValue({ summary: { conversations: 0, integrations: 0, apiKeys: 0, workspaces: 0 } }),
    },
  }),
}));

vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

vi.mock('../../../lib/auth/passkeys', () => ({
  isPasskeySupported: () => true,
  verifyWithPasskey: verifyWithPasskeyMock,
}));

vi.mock('../../../lib/auth/msalClient', () => ({
  resolveMicrosoftAuthority: (authority?: string) => authority ?? 'https://login.microsoftonline.com/organizations',
  ensureMsalInitialized: ensureMsalInitializedMock,
  msalClient: {
    loginRedirect: loginRedirectMock,
  },
}));

describe('AccountSettings', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    accessTokenMock.value = 'token';
    getMeMock.mockResolvedValue({ identities: [{ provider: 'email' }] });
    getCapabilitiesMock.mockResolvedValue({
      methods: {
        email: { enabled: true },
        passkey: { enabled: true },
        microsoft: { enabled: true },
        apple: { enabled: true },
        google: { enabled: false },
      },
      features: {
        accountEmailChange: { enabled: true },
        registrationEmailConfirmation: { enabled: true },
        passwordRecovery: { enabled: true },
      },
    });
    verifyWithPasskeyMock.mockResolvedValue({ id: 'credential-1' });
  });

  it('submits the recoverable deletion flow after confirmation text is entered', async () => {
    const { getByText, getByLabelText, getByRole } = render(<AccountSettings />);

    await waitFor(() => expect(getByText(/Schedule deletion of this account with time to recover it/i)).toBeInTheDocument());

    fireEvent.click(getByRole('button', { name: 'Schedule Account Deletion' }));
    fireEvent.change(getByLabelText(/Type DELETE MY ACCOUNT/i), { target: { value: 'DELETE MY ACCOUNT' } });
    fireEvent.change(getByLabelText(/Current password/i), { target: { value: 'secret' } });
    fireEvent.click(getByRole('button', { name: 'Schedule Deletion' }));

    await waitFor(() => expect(requestAccountDeletionMock).toHaveBeenCalled());
    await waitFor(() => expect(logoutMock).toHaveBeenCalled());
    expect(sessionStorage.getItem(POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY)).toContain('Sign-out completed');
  });

  it('keeps federated-only deletion disabled until fresh verification exists', async () => {
    getMeMock.mockResolvedValue({ identities: [{ provider: 'msentra', providerUserId: 'oid-1' }] });

    const { getByRole, getByText } = render(<AccountSettings />);

    await waitFor(() => expect(getByText(/Fresh verification from one of your linked Microsoft, Apple, or Google sign-in methods is required/i)).toBeInTheDocument());

    fireEvent.click(getByRole('button', { name: 'Schedule Account Deletion' }));

    const destructiveButton = getByRole('button', { name: 'Schedule Deletion' }) as HTMLButtonElement;
    expect(destructiveButton.disabled).toBe(true);
  });

  it('starts Microsoft federated verification and stores the challenge state', async () => {
    getMeMock.mockResolvedValue({ identities: [{ provider: 'msentra', providerUserId: 'oid-1' }] });
    startSelfServiceVerificationMock.mockResolvedValue({
      provider: 'msentra',
      challengeToken: 'challenge-token',
      expiresAt: '2026-03-30T12:10:00.000Z',
    });

    const { getAllByRole, getByText } = render(<AccountSettings />);

    await waitFor(() => expect(getByText(/Fresh verification from one of your linked Microsoft, Apple, or Google sign-in methods is required/i)).toBeInTheDocument());

    fireEvent.click(getAllByRole('button', { name: 'Verify with Microsoft' })[0]);

    await waitFor(() => expect(startSelfServiceVerificationMock).toHaveBeenCalled());
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY)).toBe('true');
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY)).toBe('challenge-token');
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY)).toBe('/');
    expect(ensureMsalInitializedMock).toHaveBeenCalled();
    expect(loginRedirectMock).toHaveBeenCalledWith({
      scopes: expect.any(Array),
      prompt: 'login',
      authority: 'https://login.microsoftonline.com/organizations',
    });
  });

  it('starts federated verification even when the session is cookie-backed and accessToken is empty', async () => {
    accessTokenMock.value = '';
    getMeMock.mockResolvedValue({ identities: [{ provider: 'msentra', providerUserId: 'oid-1' }] });
    startSelfServiceVerificationMock.mockResolvedValue({
      provider: 'msentra',
      challengeToken: 'challenge-token',
      expiresAt: '2026-03-30T12:10:00.000Z',
    });

    const { getAllByRole, getByText } = render(<AccountSettings />);

    await waitFor(() => expect(getByText(/Fresh verification from one of your linked Microsoft, Apple, or Google sign-in methods is required/i)).toBeInTheDocument());

    fireEvent.click(getAllByRole('button', { name: 'Verify with Microsoft' })[0]);

    await waitFor(() => expect(startSelfServiceVerificationMock).toHaveBeenCalledWith('msentra', {
      accessToken: undefined,
      redirectUri: expect.any(String),
    }));
  });

  it('starts passkey verification even when the session is cookie-backed and accessToken is empty', async () => {
    accessTokenMock.value = '';
    getMeMock.mockResolvedValue({
      identities: [{ provider: 'email' }],
      authenticators: [{ id: 'auth-1', type: 'webauthn' }],
    });
    startPasskeyStepUpMock.mockResolvedValue({
      action: 'account_deletion',
      challengeToken: 'challenge-token',
      expiresAt: '2099-03-30T12:10:00.000Z',
      options: {},
    });
    completePasskeyStepUpMock.mockResolvedValue({
      action: 'account_deletion',
      verificationToken: 'passkey-token',
      expiresAt: '2099-03-30T12:10:00.000Z',
      authenticatorId: 'auth-1',
    });

    const { getAllByRole, getByText } = render(<AccountSettings />);

    await waitFor(() => expect(getByText(/Use a passkey as a short-lived approval token/i)).toBeInTheDocument());

    fireEvent.click(getAllByRole('button', { name: 'Verify with passkey' })[0]);

    await waitFor(() => expect(startPasskeyStepUpMock).toHaveBeenCalledWith('account_deletion', undefined));
    await waitFor(() => expect(completePasskeyStepUpMock).toHaveBeenCalledWith(
      'account_deletion',
      'challenge-token',
      { id: 'credential-1' },
      undefined,
    ));
  });

  it('clears an abandoned Microsoft verification attempt when the page is shown again', async () => {
    getMeMock.mockResolvedValue({ identities: [{ provider: 'msentra', providerUserId: 'oid-1' }] });
    startSelfServiceVerificationMock.mockResolvedValue({
      provider: 'msentra',
      challengeToken: 'challenge-token',
      expiresAt: '2026-03-30T12:10:00.000Z',
    });
    loginRedirectMock.mockImplementation(() => new Promise(() => undefined));

    const { container, getAllByRole, getByText } = render(<AccountSettings />);

    await waitFor(() => expect(getByText(/Fresh verification from one of your linked Microsoft, Apple, or Google sign-in methods is required/i)).toBeInTheDocument());

    fireEvent.click(getAllByRole('button', { name: 'Verify with Microsoft' })[0]);

    await waitFor(() => expect(startSelfServiceVerificationMock).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('.spinner-border')).not.toBeNull());

    await act(async () => {
      const pageShowEvent = new Event('pageshow');
      Object.defineProperty(pageShowEvent, 'persisted', { value: true });
      window.dispatchEvent(pageShowEvent);
    });

    await waitFor(() => expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY)).toBeNull());
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY)).toBeNull();
    await waitFor(() => expect(container.querySelector('.spinner-border')).toBeNull());
  });

  it('submits the verification token with federated deletion once verification is present', async () => {
    getMeMock.mockResolvedValue({ identities: [{ provider: 'msentra', providerUserId: 'oid-1' }] });
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY, 'verification-token');
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY, 'msentra');
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY, 'oid-1');
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY, '2099-03-30T12:10:00.000Z');

    const { getByRole, getByLabelText } = render(<AccountSettings />);

    await waitFor(() => expect(getByRole('button', { name: 'Schedule Account Deletion' })).toBeInTheDocument());

    fireEvent.click(getByRole('button', { name: 'Schedule Account Deletion' }));
    fireEvent.change(getByLabelText(/Type DELETE MY ACCOUNT/i), { target: { value: 'DELETE MY ACCOUNT' } });
    fireEvent.click(getByRole('button', { name: 'Schedule Deletion' }));

    await waitFor(() => expect(requestAccountDeletionMock).toHaveBeenCalledWith({
      confirmationText: 'DELETE MY ACCOUNT',
      currentPassword: undefined,
      verificationToken: 'verification-token',
    }, 'token'));
  });

  it('keeps a stale federated verification token invalid when the verified Microsoft account is no longer linked', async () => {
    getMeMock.mockResolvedValue({ identities: [{ provider: 'msentra', providerUserId: 'oid-2' }] });
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY, 'verification-token');
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY, 'msentra');
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY, 'oid-1');
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY, '2099-03-30T12:10:00.000Z');

    const { getByRole } = render(<AccountSettings />);

    await waitFor(() => expect(getByRole('button', { name: 'Schedule Account Deletion' })).toBeInTheDocument());

    fireEvent.click(getByRole('button', { name: 'Schedule Account Deletion' }));

    const destructiveButton = getByRole('button', { name: 'Schedule Deletion' }) as HTMLButtonElement;
    expect(destructiveButton.disabled).toBe(true);
  });

  it('does not reuse a duplicate-resolution passkey token for account deletion', async () => {
    getMeMock.mockResolvedValue({
      identities: [{ provider: 'email' }],
      authenticators: [{ id: 'auth-1', type: 'webauthn' }],
    });
    startPasskeyStepUpMock.mockResolvedValue({
      action: 'duplicate_resolution',
      challengeToken: 'challenge-token',
      expiresAt: '2099-03-30T12:10:00.000Z',
      options: {},
    });
    completePasskeyStepUpMock.mockResolvedValue({
      action: 'duplicate_resolution',
      verificationToken: 'duplicate-passkey-token',
      expiresAt: '2099-03-30T12:10:00.000Z',
      authenticatorId: 'auth-1',
    });

    const { getAllByRole, getByRole, getByLabelText, getByText, queryByText } = render(<AccountSettings />);

    await waitFor(() => expect(getByRole('button', { name: 'Resolve Duplicate Account' })).toBeInTheDocument());

    fireEvent.click(getByRole('button', { name: 'Resolve Duplicate Account' }));
    await waitFor(() => expect(getByText(/Fresh passkey verification/i)).toBeInTheDocument());

    fireEvent.click(getAllByRole('button', { name: 'Verify with passkey' }).slice(-1)[0]);

    await waitFor(() => expect(startPasskeyStepUpMock).toHaveBeenCalledWith('duplicate_resolution', 'token'));
    await waitFor(() => expect(completePasskeyStepUpMock).toHaveBeenCalledWith(
      'duplicate_resolution',
      'challenge-token',
      { id: 'credential-1' },
      'token',
    ));

    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryByText(/Confirm Duplicate Account Resolution/i)).not.toBeInTheDocument());
    fireEvent.click(getByRole('button', { name: 'Schedule Account Deletion' }));
    fireEvent.change(getByLabelText(/Type DELETE MY ACCOUNT/i), { target: { value: 'DELETE MY ACCOUNT' } });
    fireEvent.change(getByLabelText(/Current password/i), { target: { value: 'secret' } });
    fireEvent.click(getByRole('button', { name: 'Schedule Deletion' }));

    await waitFor(() => expect(requestAccountDeletionMock).toHaveBeenCalledWith({
      confirmationText: 'DELETE MY ACCOUNT',
      currentPassword: 'secret',
      verificationToken: undefined,
      passkeyVerificationToken: undefined,
    }, 'token'));
  });

  it('submits the authenticator-app verification token with account deletion', async () => {
    getMeMock.mockResolvedValue({
      identities: [{ provider: 'email' }],
      authenticators: [{ id: 'auth-1', type: 'totp' }],
    });
    startTotpStepUpMock.mockResolvedValue({
      action: 'account_deletion',
      challengeToken: 'totp-challenge-token',
      expiresAt: '2099-03-30T12:10:00.000Z',
      backupCodesRemaining: 4,
    });
    completeTotpStepUpMock.mockResolvedValue({
      action: 'account_deletion',
      verificationToken: 'totp-verification-token',
      expiresAt: '2099-03-30T12:20:00.000Z',
      authenticatorId: 'auth-1',
      method: 'totp',
    });

    const { getAllByRole, getByLabelText, getByRole, getByText } = render(<AccountSettings />);

    await waitFor(() => expect(getByText(/Authenticator App Step-Up/i)).toBeInTheDocument());

    fireEvent.click(getAllByRole('button', { name: 'Verify with authenticator app' })[0]);
    await waitFor(() => expect(startTotpStepUpMock).toHaveBeenCalledWith('account_deletion', 'token'));

    fireEvent.change(getByLabelText(/Code/i), { target: { value: '123456' } });
    fireEvent.click(getByRole('button', { name: 'Verify' }));

    await waitFor(() => expect(completeTotpStepUpMock).toHaveBeenCalledWith(
      'account_deletion',
      'totp-challenge-token',
      '123456',
      'token',
    ));

    fireEvent.click(getByRole('button', { name: 'Schedule Account Deletion' }));
    fireEvent.change(getByLabelText(/Type DELETE MY ACCOUNT/i), { target: { value: 'DELETE MY ACCOUNT' } });
    fireEvent.change(getByLabelText(/Current password/i), { target: { value: 'secret' } });
    fireEvent.click(getByRole('button', { name: 'Schedule Deletion' }));

    await waitFor(() => expect(requestAccountDeletionMock).toHaveBeenCalledWith({
      confirmationText: 'DELETE MY ACCOUNT',
      currentPassword: 'secret',
      verificationToken: undefined,
      passkeyVerificationToken: undefined,
      totpVerificationToken: 'totp-verification-token',
    }, 'token'));
  });
});
