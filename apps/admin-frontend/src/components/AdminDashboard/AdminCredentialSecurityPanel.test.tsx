import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, AuthService } from '../../services/AuthService';
import type { CurrentUser, UserService } from '../../services/UserService';
import AdminCredentialSecurityPanel from './AdminCredentialSecurityPanel';

const { verifyStepUp } = vi.hoisted(() => ({ verifyStepUp: vi.fn() }));

vi.mock('../../services/AuthService', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/AuthService')>(),
  completePasskeyStepUpFlow: verifyStepUp,
}));

const account: CurrentUser = {
  id: 'administrator', role: 'owner', type: 'user', status: 'active', identities: [],
  authenticators: ['Primary key', 'Backup key'].map((nickname, index) => ({
    id: `key-${index + 1}`, type: 'webauthn', nickname,
    createdAt: '2026-10-14T12:00:00Z', updatedAt: '2026-10-14T12:00:00Z',
  })),
};

function renderPanel() {
  const authService = new AuthService();
  const status = { enabled: true, enrolled: true, backupCodesEnabled: true, backupCodesRemaining: 8 };
  vi.spyOn(authService, 'getTotpStatus').mockResolvedValue(status);
  const disableTotp = vi.spyOn(authService, 'disableTotp').mockResolvedValue(undefined);
  const regenerateCodes = vi.spyOn(authService, 'regenerateTotpRecoveryCodes')
    .mockResolvedValue({ recoveryCodes: ['preview-replacement-code'] });
  const userService = {
    revokeAuthenticator: vi.fn().mockResolvedValue(undefined),
    updateAuthenticatorNickname: vi.fn(),
    addEmailSignInMethod: vi.fn(),
  } satisfies Pick<UserService, 'revokeAuthenticator' | 'updateAuthenticatorNickname' | 'addEmailSignInMethod'>;
  const onRefreshUser = vi.fn().mockResolvedValue(undefined);

  render(<AdminCredentialSecurityPanel authService={authService} userService={userService}
    accessToken="preview-session" user={account} passkeyEnabled totpEnabled
    onRefreshUser={onRefreshUser} onLogout={vi.fn()} />);

  return { authService, userService, disableTotp, regenerateCodes, onRefreshUser };
}

describe('Administrator credential confirmations', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    verifyStepUp.mockReset();
  });

  it('cancels without removing a key, then preserves the selected authenticator on confirmation', async () => {
    const { userService, onRefreshUser } = renderPanel();
    const backupCard = screen.getAllByRole('article').find(card => card.textContent?.includes('Backup key'))!;
    fireEvent.click(within(backupCard).getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove passkey' });
    expect(within(dialog).getByText('Backup key')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(userService.revokeAuthenticator).not.toHaveBeenCalled();

    fireEvent.click(within(backupCard).getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove passkey' }));
    await waitFor(() => expect(userService.revokeAuthenticator).toHaveBeenCalledExactlyOnceWith('key-2', 'preview-session'));
    expect(onRefreshUser).toHaveBeenCalledOnce();
  });

  it.each([
    { trigger: 'Disable', title: 'Disable authenticator app', confirm: 'Disable authenticator', operation: 'disable' },
    { trigger: 'Regenerate Codes', title: 'Replace recovery codes', confirm: 'Replace codes', operation: 'regenerate' },
  ])('requires confirmation before $operation and leaves cancellation mutation-free', async ({ trigger, title, confirm, operation }) => {
    const { disableTotp, regenerateCodes, onRefreshUser } = renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: trigger }));
    const dialog = screen.getByRole('dialog', { name: title });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(disableTotp).not.toHaveBeenCalled();
    expect(regenerateCodes).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: trigger }));
    fireEvent.click(screen.getByRole('button', { name: confirm }));
    const selectedOperation = operation === 'disable' ? disableTotp : regenerateCodes;
    await waitFor(() => expect(selectedOperation).toHaveBeenCalledExactlyOnceWith('preview-session', undefined));
    await waitFor(() => expect(onRefreshUser).toHaveBeenCalledOnce());
    if (operation === 'regenerate') expect(screen.getByText('preview-replacement-code')).toBeInTheDocument();
  });

  it('retains passkey verification requirements after confirming recovery-code replacement', async () => {
    const { authService, regenerateCodes } = renderPanel();
    regenerateCodes.mockRejectedValueOnce(new ApiClientError('Verification required', { status: 403, code: 'assurance_required' }));
    verifyStepUp.mockResolvedValue({ verificationToken: 'preview-proof' });
    fireEvent.click(await screen.findByRole('button', { name: 'Regenerate Codes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replace codes' }));
    expect(await screen.findByText('Recent sign-in required')).toBeInTheDocument();
    expect(regenerateCodes).toHaveBeenCalledOnce();

    fireEvent.click(await screen.findByRole('button', { name: 'Verify With Passkey' }));
    await waitFor(() => expect(verifyStepUp).toHaveBeenCalledWith(authService, 'totp_recovery_codes_regeneration', expect.objectContaining({ accessToken: 'preview-session' })));
    await waitFor(() => expect(regenerateCodes).toHaveBeenLastCalledWith('preview-session', 'preview-proof'));
    expect(await screen.findByText('preview-replacement-code')).toBeInTheDocument();
  });
});
