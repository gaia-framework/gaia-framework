import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../../../services/AuthService';
import LinkedAccountsSettings from './LinkedAccountsSettings';
import { IDENTITY_LINK_RESULT_STORAGE_KEY } from '../../../../constants/identityLinkResult';

const {
  getMeMock,
  accessTokenMock,
  getTotpStatusMock,
  listSessionsMock,
  revokeOtherSessionsMock,
  createIdentityLinkTokenMock,
  completeExternalIdentityUnlinkMock,
  unlinkIdentityMock,
  startPasskeyStepUpMock,
  completePasskeyStepUpMock,
  verifyWithPasskeyMock,
  redirectToMock,
  toastInfoMock,
  toastErrorMock,
  toastSuccessMock,
  loggerErrorMock,
  loggerWarnMock,
  googleIdentityErrorMock,
  getCapabilitiesMock,
  msalLoginRedirectMock,
} = vi.hoisted(() => ({
  getMeMock: vi.fn(),
  accessTokenMock: { value: 'token' },
  getTotpStatusMock: vi.fn(),
  listSessionsMock: vi.fn(),
  revokeOtherSessionsMock: vi.fn(),
  createIdentityLinkTokenMock: vi.fn(),
  completeExternalIdentityUnlinkMock: vi.fn(),
  unlinkIdentityMock: vi.fn(),
  startPasskeyStepUpMock: vi.fn(),
  completePasskeyStepUpMock: vi.fn(),
  verifyWithPasskeyMock: vi.fn(),
  redirectToMock: vi.fn(),
  toastInfoMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  loggerErrorMock: vi.fn(),
  loggerWarnMock: vi.fn(),
  googleIdentityErrorMock: { value: undefined as unknown },
  getCapabilitiesMock: vi.fn(),
  msalLoginRedirectMock: vi.fn(),
}));

vi.mock('react-toastify', () => ({
  toast: {
    info: toastInfoMock,
    error: toastErrorMock,
    success: toastSuccessMock,
  },
}));

vi.mock('@gaia-framework/auth-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gaia-framework/auth-ui')>();
  return {
    ...actual,
    GoogleIdentityButton: ({ onError }: { onError?: (error: unknown) => void }) => (
      <button type="button" onClick={() => onError?.(googleIdentityErrorMock.value)}>
        Complete Google link
      </button>
    ),
  };
});

vi.mock('../../../../hooks', () => ({
  useAuth: () => ({ accessToken: accessTokenMock.value }),
}));

vi.mock('../../../../hooks/useServices', () => {
  const services = {
    authService: {
      getCapabilities: getCapabilitiesMock,
      getTotpStatus: getTotpStatusMock,
      listSessions: listSessionsMock,
      revokeSession: vi.fn(),
      revokeOtherSessions: revokeOtherSessionsMock,
      revokeAllSessions: vi.fn(),
      createIdentityLinkToken: createIdentityLinkTokenMock,
      completeExternalIdentityUnlink: completeExternalIdentityUnlinkMock,
      startPasskeyEnrollment: vi.fn(),
      completePasskeyEnrollment: vi.fn(),
      startPasskeyStepUp: startPasskeyStepUpMock,
      completePasskeyStepUp: completePasskeyStepUpMock,
    },
    userService: {
      getMe: getMeMock,
      unlinkIdentity: unlinkIdentityMock,
      revokeAuthenticator: vi.fn(),
      updateAuthenticatorNickname: vi.fn(),
      addEmailSignInMethod: vi.fn(),
    },
  };
  return { useServices: () => services };
});

vi.mock('../../../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'light' }),
}));

vi.mock('../../../../lib/auth/passkeys', () => ({
  createPasskey: vi.fn(),
  isPasskeySupported: () => true,
  verifyWithPasskey: verifyWithPasskeyMock,
}));

vi.mock('../../../../lib/auth/msalClient', () => ({
  resolveMicrosoftAuthority: (authority?: string) => authority ?? 'https://login.microsoftonline.com/organizations',
  ensureMsalInitialized: vi.fn(),
  msalClient: {
    loginRedirect: msalLoginRedirectMock,
  },
}));

vi.mock('./navigation', () => ({
  redirectTo: redirectToMock,
}));

vi.mock('../../../../utils/logger', () => ({
  default: {
    error: loggerErrorMock,
    warn: loggerWarnMock,
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

describe('LinkedAccountsSettings', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
    createIdentityLinkTokenMock.mockReset();
    googleIdentityErrorMock.value = undefined;
    sessionStorage.clear();
    getTotpStatusMock.mockResolvedValue({
      enabled: false,
      enrolled: false,
      backupCodesEnabled: false,
      backupCodesRemaining: 0,
    });
    listSessionsMock.mockResolvedValue({ sessions: [] });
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
    getMeMock.mockResolvedValue({
      id: 'user-1',
      identities: [
        {
          id: 'email-1',
          provider: 'email',
          providerUserId: 'owner@example.com',
          email: 'owner@example.com',
          verifiedAt: '2026-03-30T12:10:00.000Z',
          createdAt: '2026-03-30T12:10:00.000Z',
          updatedAt: '2026-03-30T12:10:00.000Z',
        },
        {
          id: 'ms-1',
          provider: 'msentra',
          providerUserId: 'oid-1',
          providerDisplayName: 'Example Work',
          email: 'work@example.com',
          verifiedAt: '2026-03-30T12:10:00.000Z',
          createdAt: '2026-03-30T12:10:00.000Z',
          updatedAt: '2026-03-30T12:10:00.000Z',
        },
        {
          id: 'ms-2',
          provider: 'msentra',
          providerUserId: 'oid-2',
          providerDisplayName: 'Example Personal',
          email: 'personal@example.com',
          verifiedAt: '2026-03-31T12:10:00.000Z',
          createdAt: '2026-03-31T12:10:00.000Z',
          updatedAt: '2026-03-31T12:10:00.000Z',
        },
      ],
      authenticators: [
        {
          id: 'passkey-1',
          type: 'webauthn',
          nickname: 'Laptop',
          createdAt: '2026-03-30T12:10:00.000Z',
          updatedAt: '2026-03-30T12:10:00.000Z',
        },
      ],
    });
    createIdentityLinkTokenMock.mockResolvedValue({
      flow: 'provider_redirect',
      provider: 'discord',
      linkToken: 'link-token',
      expiresAt: '2026-03-30T12:10:00.000Z',
      authorizationUrl: 'https://example.com/discord',
    });
    completeExternalIdentityUnlinkMock.mockResolvedValue(undefined);
    unlinkIdentityMock.mockResolvedValue(undefined);
    startPasskeyStepUpMock.mockResolvedValue({
      action: 'identity_linking',
      challengeToken: 'challenge-token',
      expiresAt: '2026-03-30T12:10:00.000Z',
      options: { challenge: 'challenge' },
    });
    completePasskeyStepUpMock.mockResolvedValue({
      action: 'identity_linking',
      verificationToken: 'verified-passkey-token',
      expiresAt: '2026-03-30T12:10:00.000Z',
      authenticatorId: 'passkey-1',
    });
    verifyWithPasskeyMock.mockResolvedValue({ id: 'credential-1' });
  });

  it('renders multiple Microsoft sign-in identities under the same provider card', async () => {
    const { getByRole, getByText } = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(getByRole('button', { name: 'Add another Microsoft' })).toBeInTheDocument());

    expect(getByText('Example Work')).toBeInTheDocument();
    expect(getByText('Example Personal')).toBeInTheDocument();
    expect(getByText('2 linked')).toBeInTheDocument();
    expect(getByText('You can link multiple Microsoft accounts separately.')).toBeInTheDocument();
  });

  it('keeps the current session visible and discloses other active sessions on request', async () => {
    listSessionsMock.mockResolvedValue({
      sessions: [
        {
          id: 'session-current',
          clientId: 'gaia-web',
          clientLabel: 'GAIA Web',
          scopes: [],
          assuranceLevel: 'aal1',
          authenticationProvider: 'msentra',
          createdAt: '2026-09-20T16:00:00.000Z',
          lastUsedAt: '2026-09-20T17:00:00.000Z',
          expiresAt: '2026-12-08T15:39:00.000Z',
          current: true,
        },
        ...Array.from({ length: 171 }, (_, index) => ({
          id: 'session-ios-' + index,
          clientId: 'gaia-ios',
          clientLabel: 'GAIA for iOS',
          scopes: [],
          assuranceLevel: 'aal1',
          authenticationProvider: 'msentra',
          createdAt: '2026-09-14T18:00:00.000Z',
          lastUsedAt: '2026-09-14T18:41:00.000Z',
          expiresAt: '2026-12-13T03:20:00.000Z',
          current: false,
        })),
      ],
    });
    const { findByText, getByRole, getAllByRole, queryByText } = render(<LinkedAccountsSettings />);

    expect(await findByText('GAIA Web')).toBeInTheDocument();
    expect(queryByText('Revoke')).not.toBeInTheDocument();

    const disclosure = getByRole('button', { name: /GAIA for iOS.*171 other sessions/ });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(disclosure);

    expect(getAllByRole('button', { name: 'Revoke' })).toHaveLength(10);
    fireEvent.click(getByRole('button', { name: 'Show 10 more' }));
    expect(getAllByRole('button', { name: 'Revoke' })).toHaveLength(20);
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  });

  it('retries a failed session list without showing a false empty state', async () => {
    listSessionsMock.mockRejectedValueOnce(new Error('Session list unavailable')).mockResolvedValue({ sessions: [] });
    const { findByText, getByRole, queryByText } = render(<LinkedAccountsSettings />);
    await findByText('Session list unavailable');
    expect(queryByText('No signed-in sessions.')).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Try again' }));
    expect(await findByText('No signed-in sessions.')).toBeVisible();
    expect(queryByText('Session list unavailable')).toBeNull();
  });

  it.each([1, 171])('confirms the count before signing out %i other sessions', async count => {
    const session = { clientId: 'gaia-web', clientLabel: 'GAIA Web', createdAt: '2026-11-01', lastUsedAt: '2026-11-01', expiresAt: '2027-01-01' };
    listSessionsMock.mockResolvedValue({ sessions: Array.from({ length: count + 1 }, (_, i) => ({
      ...session, id: String(i), current: i === 0,
    })) });
    revokeOtherSessionsMock.mockRejectedValueOnce(new Error('Try again')).mockResolvedValueOnce({ revoked: count });
    const { findByText, getByRole, queryByRole } = render(<LinkedAccountsSettings />);
    await findByText('Current');
    const open = getByRole('button', { name: 'Sign out all other sessions' });
    const title = `Sign out ${count} other ${count === 1 ? 'session' : 'sessions'}?`;
    fireEvent.click(open);
    const dialog = getByRole('dialog', { name: title });
    expect(dialog).toHaveAccessibleDescription(/You’ll stay signed in here/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryByRole('dialog', { name: title })).toBeNull());
    expect(revokeOtherSessionsMock).not.toHaveBeenCalled();

    fireEvent.click(open);
    const confirm = within(getByRole('dialog', { name: title })).getByRole('button', { name: 'Sign out other sessions' });
    fireEvent.click(confirm);
    expect(await findByText('Try again')).toHaveAttribute('role', 'alert');
    fireEvent.click(confirm);
    await waitFor(() => expect(queryByRole('dialog', { name: title })).toBeNull());
    expect(await findByText('Current')).toBeVisible();
    expect(open).toBeDisabled();
  });

  it('starts Apple linking through the provider redirect without replacing the GAIA session', async () => {
    createIdentityLinkTokenMock.mockResolvedValueOnce({
      flow: 'provider_redirect',
      provider: 'apple',
      authorizationUrl: 'https://appleid.apple.com/auth/authorize',
      expiresAt: '2026-03-30T12:10:00.000Z',
    });
    const { getByRole } = render(<LinkedAccountsSettings />);

    fireEvent.click(await waitFor(() => getByRole('button', { name: 'Add Apple' })));

    await waitFor(() => expect(redirectToMock).toHaveBeenCalledWith('https://appleid.apple.com/auth/authorize'));
    expect(msalLoginRedirectMock).not.toHaveBeenCalled();
  });

  it('starts Microsoft linking through the native credential flow', async () => {
    createIdentityLinkTokenMock.mockResolvedValueOnce({
      flow: 'native_credential',
      provider: 'msentra',
      linkToken: 'microsoft-link-token',
      expiresAt: '2026-03-30T12:10:00.000Z',
    });
    const { getByRole } = render(<LinkedAccountsSettings />);

    fireEvent.click(await waitFor(() => getByRole('button', { name: 'Add another Microsoft' })));

    await waitFor(() => expect(msalLoginRedirectMock).toHaveBeenCalledWith({
      scopes: expect.any(Array),
      prompt: 'select_account',
      authority: 'https://login.microsoftonline.com/organizations',
    }));
    expect(sessionStorage.getItem('gaia.identity_link.msentra')).toBe('microsoft-link-token');
    expect(redirectToMock).not.toHaveBeenCalled();
  });

  it('offers inline passkey verification when linking is blocked by stale-session assurance', async () => {
    createIdentityLinkTokenMock.mockRejectedValueOnce(new ApiClientError('Recent sign-in is required', { code: 'assurance_required' }));

    const { getByRole, getByText } = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(getByRole('button', { name: 'Link Discord' })).toBeInTheDocument());

    fireEvent.click(getByRole('button', { name: 'Link Discord' }));

    await waitFor(() => expect(getByText('Verify with passkey')).toBeInTheDocument());

    fireEvent.click(getByRole('button', { name: 'Verify with passkey' }));

    await waitFor(() => expect(startPasskeyStepUpMock).toHaveBeenCalledWith('identity_linking', 'token'));
    await waitFor(() => expect(createIdentityLinkTokenMock).toHaveBeenLastCalledWith('discord', expect.objectContaining({
      accessToken: 'token',
      passkeyVerificationToken: 'verified-passkey-token',
    })));
    expect(redirectToMock).toHaveBeenCalledWith('https://example.com/discord');
  });

  it('offers inline passkey verification when unlink is blocked by stale-session assurance', async () => {
    unlinkIdentityMock.mockRejectedValueOnce(new ApiClientError('Recent sign-in is required', { code: 'assurance_required' }));

    const { getAllByRole, getByRole } = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(getAllByRole('button', { name: 'Unlink' }).length).toBeGreaterThan(0));

    fireEvent.click(getAllByRole('button', { name: 'Unlink' })[0]);
    fireEvent.click(getByRole('button', { name: 'Unlink account' }));

    const freshSignInAlert = await waitFor(() => {
      const alertWithPasskey = getAllByRole('alert').find((alert) => within(alert).queryByRole('button', { name: 'Verify with passkey' }));
      expect(alertWithPasskey).toBeDefined();
      return alertWithPasskey!;
    });

    fireEvent.click(within(freshSignInAlert).getByRole('button', { name: 'Verify with passkey' }));

    await waitFor(() => expect(startPasskeyStepUpMock).toHaveBeenCalledWith('identity_linking', 'token'));
    await waitFor(() => expect(unlinkIdentityMock).toHaveBeenLastCalledWith('ms-1', 'token', 'verified-passkey-token'));
  });

  it('falls back to sign-in-again guidance when stale linking is blocked and no passkey exists', async () => {
    getMeMock.mockResolvedValue({
      id: 'user-1',
      identities: [
        {
          id: 'email-1',
          provider: 'email',
          providerUserId: 'owner@example.com',
          email: 'owner@example.com',
          verifiedAt: '2026-03-30T12:10:00.000Z',
          createdAt: '2026-03-30T12:10:00.000Z',
          updatedAt: '2026-03-30T12:10:00.000Z',
        },
      ],
      authenticators: [],
    });
    createIdentityLinkTokenMock.mockRejectedValueOnce(new ApiClientError('Recent sign-in is required', { code: 'assurance_required' }));

    const { getByRole, queryByText, findAllByRole } = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(getByRole('button', { name: 'Link Discord' })).toBeInTheDocument());

    fireEvent.click(getByRole('button', { name: 'Link Discord' }));

    expect((await findAllByRole('alert')).length).toBeGreaterThan(0);
    expect(queryByText('Verify with passkey')).not.toBeInTheDocument();
    expect(startPasskeyStepUpMock).not.toHaveBeenCalled();
    expect(redirectToMock).not.toHaveBeenCalled();
    expect(toastInfoMock).toHaveBeenCalledWith('Linking another account requires a recent interactive sign-in. Sign in again and retry.');
  });

  it('shows a stored Apple link callback error inline and consumes it once', async () => {
    sessionStorage.setItem(IDENTITY_LINK_RESULT_STORAGE_KEY, JSON.stringify({
      provider: 'apple',
      status: 'error',
      message: 'This Apple account is already linked to another GAIA account. Sign in with that account or unlink it there before linking it here.',
      errorCode: 'identity_already_linked',
    }));

    const firstRender = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(firstRender.getByRole('alert')).toHaveTextContent('This Apple account is already linked to another GAIA account. Sign in with that account or unlink it there before linking it here.'));
    expect(toastErrorMock).toHaveBeenCalledWith('This Apple account is already linked to another GAIA account. Sign in with that account or unlink it there before linking it here.');
    expect(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY)).toBeNull();

    firstRender.unmount();
    const secondRender = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(secondRender.getByRole('button', { name: 'Add another Microsoft' })).toBeInTheDocument());
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1));
    expect(secondRender.queryByText('This Apple account is already linked to another GAIA account. Sign in with that account or unlink it there before linking it here.')).not.toBeInTheDocument();
  });

  it.each([
    {
      caseName: 'an identity is already linked elsewhere',
      inputMessage: 'This Google account is linked to another GAIA account.',
      expectedMessage: 'This Google account is linked to another GAIA account.',
      code: 'identity_link_conflict',
      status: 409,
      expectedLog: 'warning',
    },
    {
      caseName: 'the selected account is outside the deployment allowlist',
      inputMessage: 'Google authentication failed.',
      expectedMessage: 'This Google account is not allowed for this GAIA deployment. Choose an allowed Google account or ask an administrator to add its primary email.',
      code: 'google_account_not_allowed',
      status: 403,
      expectedLog: 'warning',
    },
    {
      caseName: 'the selected account is outside the allowed Google Workspace domains',
      inputMessage: 'Google authentication failed.',
      expectedMessage: 'This Google account is outside the Google Workspace domains allowed for this GAIA deployment. Choose an approved work account and try again.',
      code: 'google_hosted_domain_not_allowed',
      status: 403,
      expectedLog: 'warning',
    },
    {
      caseName: 'the Google credential cannot be verified',
      inputMessage: 'Google authentication failed.',
      expectedMessage: 'GAIA could not verify the Google credential. Choose the account again and retry.',
      code: 'google_authentication_failed',
      status: 401,
      expectedLog: 'warning',
    },
    {
      caseName: 'the one-time Google challenge expired',
      inputMessage: 'Google sign-in challenge is invalid or expired.',
      expectedMessage: 'This Google linking attempt expired. Select Add Google and try again.',
      code: 'invalid_google_challenge',
      status: 400,
      expectedLog: 'warning',
    },
    {
      caseName: 'the Google response does not match the active linking request',
      inputMessage: 'Google sign-in challenge does not match this request.',
      expectedMessage: 'The Google response no longer matches the active linking request. Select Add Google and try again.',
      code: 'google_challenge_mismatch',
      status: 400,
      expectedLog: 'warning',
    },
    {
      caseName: 'the one-time Google challenge was already used',
      inputMessage: 'Google sign-in challenge was already used.',
      expectedMessage: 'This Google linking attempt was already used. Select Add Google and try again.',
      code: 'google_challenge_replayed',
      status: 409,
      expectedLog: 'warning',
    },
    {
      caseName: 'the backend returns a Google server failure',
      inputMessage: 'Google authentication could not be completed.',
      expectedMessage: 'GAIA could not complete Google linking because of a server error. Try again later.',
      code: 'google_authentication_failed',
      status: 500,
      expectedLog: 'error',
    },
  ])('presents an actionable outcome when $caseName', async ({
    inputMessage,
    expectedMessage,
    code,
    status,
    expectedLog,
  }) => {
    getCapabilitiesMock.mockResolvedValue({
      methods: {
        email: { enabled: true },
        passkey: { enabled: true },
        microsoft: { enabled: true },
        apple: { enabled: true },
        google: { enabled: true, clientId: 'google-client-id' },
      },
      features: {
        accountEmailChange: { enabled: true },
        registrationEmailConfirmation: { enabled: true },
        passwordRecovery: { enabled: true },
      },
    });
    createIdentityLinkTokenMock.mockResolvedValue({
      flow: 'native_credential',
      provider: 'google',
      linkToken: 'google-link-token',
      expiresAt: '2026-03-30T12:10:00.000Z',
    });
    googleIdentityErrorMock.value = new ApiClientError(inputMessage, { status, code });

    const { findByRole, findByText, getByRole } = render(<LinkedAccountsSettings />);

    expect(await findByText('Example Work')).toBeInTheDocument();
    fireEvent.click(await findByRole('button', { name: 'Add Google' }));
    fireEvent.click(await findByRole('button', { name: 'Complete Google link' }));

    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith(expectedMessage));
    expect(getByRole('alert')).toHaveTextContent(expectedMessage);
    if (expectedLog === 'warning') {
      expect(loggerWarnMock).toHaveBeenCalledWith('Google identity linking was rejected.', { code, status });
      expect(loggerErrorMock).not.toHaveBeenCalledWith('Google identity linking failed.', expect.anything());
    } else {
      expect(loggerErrorMock).toHaveBeenCalledWith('Google identity linking failed.', { category: 'ApiClientError' });
      expect(loggerWarnMock).not.toHaveBeenCalled();
    }
  });

  it('shows link success only after the refreshed current user includes the provider identity', async () => {
    getMeMock.mockResolvedValue({
      id: 'user-1',
      identities: [
        {
          id: 'email-1',
          provider: 'email',
          providerUserId: 'owner@example.com',
          email: 'owner@example.com',
          verifiedAt: '2026-03-30T12:10:00.000Z',
          createdAt: '2026-03-30T12:10:00.000Z',
          updatedAt: '2026-03-30T12:10:00.000Z',
        },
        {
          id: 'discord-1',
          provider: 'discord',
          providerUserId: '1234567890',
          providerUsername: 'example_user',
          providerDisplayName: 'Example User',
          verifiedAt: '2026-03-30T12:10:00.000Z',
          createdAt: '2026-03-30T12:10:00.000Z',
          updatedAt: '2026-03-30T12:10:00.000Z',
        },
      ],
      authenticators: [],
    });
    sessionStorage.setItem(IDENTITY_LINK_RESULT_STORAGE_KEY, JSON.stringify({
      provider: 'discord',
      status: 'success',
      message: 'Discord linked successfully.',
      errorCode: null,
    }));

    render(<LinkedAccountsSettings />);

    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledWith('Discord linked successfully.'));
    expect(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY)).toBeNull();
  });

  it('does not show link success when the refreshed current user is missing the provider identity', async () => {
    sessionStorage.setItem(IDENTITY_LINK_RESULT_STORAGE_KEY, JSON.stringify({
      provider: 'discord',
      status: 'success',
      message: 'Discord linked successfully.',
      errorCode: null,
    }));

    const { getByRole } = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(getByRole('alert')).toHaveTextContent('Discord link callback completed, but the account is not connected yet. Refresh Account Access or try linking again.'));
    expect(toastSuccessMock).not.toHaveBeenCalledWith('Discord linked successfully.');
    expect(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY)).toBeNull();
  });

  it('does not show link success when the stored callback result has no provider', async () => {
    sessionStorage.setItem(IDENTITY_LINK_RESULT_STORAGE_KEY, JSON.stringify({
      provider: null,
      status: 'success',
      message: 'Identity linked successfully.',
      errorCode: null,
    }));

    const { getByRole } = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(getByRole('alert')).toHaveTextContent('Identity link callback completed, but the provider could not be verified. Refresh Account Access or try linking again.'));
    expect(toastSuccessMock).not.toHaveBeenCalledWith('Identity linked successfully.');
    expect(sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY)).toBeNull();
  });

  it('requires confirmation before completing an external unlink token', async () => {
    sessionStorage.setItem('gaia.external_identity_unlink.token', 'unlink-token');
    sessionStorage.setItem('gaia.external_identity_unlink.provider', 'discord');

    const { getByRole, getByText } = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(getByText('Confirm external unlink')).toBeInTheDocument());
    expect(completeExternalIdentityUnlinkMock).not.toHaveBeenCalled();

    fireEvent.click(getByRole('button', { name: 'Confirm unlink' }));

    await waitFor(() => expect(completeExternalIdentityUnlinkMock).toHaveBeenCalledWith('unlink-token', {
      accessToken: 'token',
      passkeyVerificationToken: undefined,
    }));
    expect(sessionStorage.getItem('gaia.external_identity_unlink.token')).toBeNull();
    expect(toastSuccessMock).toHaveBeenCalledWith('Discord unlinked successfully.');
  });

  it('offers passkey verification when completing an external unlink requires fresh assurance', async () => {
    sessionStorage.setItem('gaia.external_identity_unlink.token', 'unlink-token');
    sessionStorage.setItem('gaia.external_identity_unlink.provider', 'discord');
    completeExternalIdentityUnlinkMock
      .mockRejectedValueOnce(new ApiClientError('Please sign in again before unlinking external accounts.', { code: 'assurance_required' }))
      .mockResolvedValueOnce(undefined);

    const { getByRole, getByText } = render(<LinkedAccountsSettings />);

    await waitFor(() => expect(getByText('Confirm external unlink')).toBeInTheDocument());
    fireEvent.click(getByRole('button', { name: 'Confirm unlink' }));

    await waitFor(() => expect(getByText('Verify with passkey')).toBeInTheDocument());
    fireEvent.click(getByRole('button', { name: 'Verify with passkey' }));

    await waitFor(() => expect(completeExternalIdentityUnlinkMock).toHaveBeenLastCalledWith('unlink-token', {
      accessToken: 'token',
      passkeyVerificationToken: 'verified-passkey-token',
    }));
  });
});
