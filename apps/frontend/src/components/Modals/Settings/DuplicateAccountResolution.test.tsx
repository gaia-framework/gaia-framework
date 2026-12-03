import { render, fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import DuplicateAccountResolution from './DuplicateAccountResolution';

const resolveDuplicateAccountMock = vi.fn().mockResolvedValue({
  summary: { conversations: 1, integrations: 2, apiKeys: 3, workspaces: 0 },
});
const getDuplicateAccountSummaryMock = vi.fn().mockResolvedValue({
  summary: { conversations: 1, integrations: 2, apiKeys: 3, workspaces: 0 },
});

vi.mock('../../../hooks/useAuth', () => ({
  useAuth: () => ({ accessToken: 'token', logout: vi.fn() })
}));
vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({
    userService: {
      getDuplicateAccountSummary: getDuplicateAccountSummaryMock,
      resolveDuplicateAccount: resolveDuplicateAccountMock,
    }
  })
}));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

describe('DuplicateAccountResolution', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders and handles confirmation flow', async () => {
    const { getByText, getByRole, getByLabelText } = render(<DuplicateAccountResolution hasEmailIdentity={true} />);
    expect(getByText(/Duplicate Account Resolution/)).toBeInTheDocument();
    fireEvent.click(getByRole('button', { name: 'Resolve Duplicate Account' }));
    await waitFor(() => expect(getByText(/Confirm Duplicate Account Resolution/)).toBeInTheDocument());
    await waitFor(() => expect(getByText(/Conversations: 1/i)).toBeInTheDocument());
    fireEvent.change(getByLabelText(/Type DELETE DUPLICATE ACCOUNT/i), { target: { value: 'DELETE DUPLICATE ACCOUNT' } });
    fireEvent.change(getByLabelText(/Current password/i), { target: { value: 'secret' } });
    fireEvent.click(getByRole('button', { name: /Yes, Delete and Release/ }));
    await waitFor(() => expect(getByText(/Duplicate account deleted successfully/i)).toBeInTheDocument());
    expect(getDuplicateAccountSummaryMock).toHaveBeenCalled();
    expect(resolveDuplicateAccountMock).toHaveBeenCalledWith({ confirmationText: 'DELETE DUPLICATE ACCOUNT', currentPassword: 'secret' }, 'token');
  });

  it('keeps federated duplicate cleanup disabled until verification exists', async () => {
    const onRequestFederatedVerification = vi.fn().mockResolvedValue(undefined);
    const { getByRole, getByText } = render(
      <DuplicateAccountResolution
        hasEmailIdentity={false}
        federatedVerificationProvider="msentra"
        onRequestFederatedVerification={onRequestFederatedVerification}
      />
    );

    fireEvent.click(getByRole('button', { name: 'Resolve Duplicate Account' }));

    await waitFor(() => expect(getByText(/Fresh Microsoft verification/i)).toBeInTheDocument());
    fireEvent.change(getByRole('textbox', { name: /Type DELETE DUPLICATE ACCOUNT/i }), { target: { value: 'DELETE DUPLICATE ACCOUNT' } });

    const destructiveButton = getByRole('button', { name: /Yes, Delete and Release/ }) as HTMLButtonElement;
    expect(destructiveButton.disabled).toBe(true);

    fireEvent.click(getByRole('button', { name: 'Verify with Microsoft' }));
    await waitFor(() => expect(onRequestFederatedVerification).toHaveBeenCalled());
  });

  it('sends the verification token for federated duplicate cleanup', async () => {
    const { getByRole, getByText } = render(
      <DuplicateAccountResolution
        hasEmailIdentity={false}
        federatedVerificationProvider="msentra"
        verificationToken="verification-token"
        verificationExpiresAt="2099-03-30T12:10:00.000Z"
      />
    );

    fireEvent.click(getByRole('button', { name: 'Resolve Duplicate Account' }));

    await waitFor(() => expect(getByText(/Current verification expires at/i)).toBeInTheDocument());
    fireEvent.change(getByRole('textbox', { name: /Type DELETE DUPLICATE ACCOUNT/i }), { target: { value: 'DELETE DUPLICATE ACCOUNT' } });
    fireEvent.click(getByRole('button', { name: /Yes, Delete and Release/ }));

    await waitFor(() => expect(resolveDuplicateAccountMock).toHaveBeenCalledWith({
      confirmationText: 'DELETE DUPLICATE ACCOUNT',
      currentPassword: undefined,
      verificationToken: 'verification-token',
    }, 'token'));
  });

  it('sends the authenticator-app verification token for duplicate cleanup', async () => {
    const { getByRole, getByText } = render(
      <DuplicateAccountResolution
        hasEmailIdentity={false}
        hasTotp={true}
        totpVerificationToken="totp-token"
        totpVerificationExpiresAt="2099-03-30T12:10:00.000Z"
      />
    );

    fireEvent.click(getByRole('button', { name: 'Resolve Duplicate Account' }));

    await waitFor(() => expect(getByText(/Fresh authenticator app verification/i)).toBeInTheDocument());
    fireEvent.change(getByRole('textbox', { name: /Type DELETE DUPLICATE ACCOUNT/i }), { target: { value: 'DELETE DUPLICATE ACCOUNT' } });
    fireEvent.click(getByRole('button', { name: /Yes, Delete and Release/ }));

    await waitFor(() => expect(resolveDuplicateAccountMock).toHaveBeenCalledWith({
      confirmationText: 'DELETE DUPLICATE ACCOUNT',
      currentPassword: undefined,
      verificationToken: undefined,
      passkeyVerificationToken: undefined,
      totpVerificationToken: 'totp-token',
    }, 'token'));
  });
});
