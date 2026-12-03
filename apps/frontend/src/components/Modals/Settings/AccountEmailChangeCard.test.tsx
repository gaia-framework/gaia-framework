import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AccountEmailChangeCard } from '@gaia-framework/auth-ui';
import type { AccountEmailChangeStatus } from '@gaia-framework/browser-sdk';

const pending: AccountEmailChangeStatus = {
  availability: 'available',
  status: 'none',
  eligibleEmails: [{ email: 'linked@example.com', providers: ['google'] }],
};

describe('AccountEmailChangeCard', () => {
  it('shows a stable loading state before availability is known', () => {
    render(
      <AccountEmailChangeCard
        currentEmail="current@example.com"
        pending={{ availability: 'available', status: 'none', eligibleEmails: [] }}
        loading
        onRequest={vi.fn()}
        onResend={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const checkingStatus = screen.getByText('Checking account email options...');
    expect(checkingStatus).toBeInTheDocument();
    expect(checkingStatus).toHaveClass('gaia-account-email-card__sr-status');
    expect(document.querySelector('.gaia-account-email-card[aria-busy="true"]')).not.toBeNull();
    expect(document.querySelector('.gaia-account-email-card__availability')).toBeNull();
    expect(screen.queryByText(/Link and verify another email-based sign-in method/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/require outbound email delivery/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change email' })).toBeDisabled();
  });

  it('uses the active theme and never asks an SSO-only account for a provider password', async () => {
    const onRequest = vi.fn().mockResolvedValue(undefined);
    render(
      <AccountEmailChangeCard
        currentEmail="current@example.com"
        pending={pending}
        theme="dark"
        canUsePassword={false}
        onRequest={onRequest}
        onResend={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(document.querySelector('.gaia-account-email-card.dark')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change email' }));

    expect(await screen.findByText(/does not have a GAIA email password/i)).toBeInTheDocument();
    expect(document.querySelector('.gaia-account-email-backdrop')).not.toBeNull();
    expect(document.querySelector('.gaia-account-email-modal')).not.toBeNull();
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation' }));

    await waitFor(() => expect(onRequest).toHaveBeenCalledWith({
      newEmail: 'linked@example.com',
      currentPassword: undefined,
      passkeyVerificationToken: undefined,
    }));
  });

  it('offers an optional GAIA password only when the selected address has email sign-in', async () => {
    const onRequest = vi.fn().mockResolvedValue(undefined);
    const mixedPending: AccountEmailChangeStatus = {
      availability: 'available',
      status: 'none',
      eligibleEmails: [
        { email: 'google@example.com', providers: ['google'] },
        { email: 'password@example.com', providers: ['email'] },
      ],
    };

    render(
      <AccountEmailChangeCard
        currentEmail="current@example.com"
        pending={mixedPending}
        theme="light"
        canUsePassword
        onRequest={onRequest}
        onResend={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Change email' }));

    expect(await screen.findByText(/does not have a GAIA email password/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/GAIA password/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('New email'), { target: { value: 'password@example.com' } });

    const passwordInput = await screen.findByLabelText(/GAIA password/i);
    fireEvent.change(passwordInput, { target: { value: 'local-password' } });
    expect(screen.getByText(/Never enter a Google, Microsoft, or Apple password/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('New email'), { target: { value: 'google@example.com' } });
    expect(screen.queryByLabelText(/GAIA password/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation' }));

    await waitFor(() => expect(onRequest).toHaveBeenCalledWith({
      newEmail: 'google@example.com',
      currentPassword: undefined,
      passkeyVerificationToken: undefined,
    }));
  });

  it('offers hosted GAIA reauthentication without collecting an SSO password', async () => {
    const onReauthenticate = vi.fn().mockResolvedValue(undefined);
    render(
      <AccountEmailChangeCard
        currentEmail="current@example.com"
        pending={pending}
        theme="dark"
        onRequest={vi.fn()}
        onReauthenticate={onReauthenticate}
        onResend={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Change email' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to GAIA again' }));

    await waitFor(() => expect(onReauthenticate).toHaveBeenCalledOnce());
  });

  it('disables delivery-dependent actions while preserving pending cancellation', () => {
    const onCancel = vi.fn();
    render(
      <AccountEmailChangeCard
        currentEmail="current@example.com"
        pending={{
          availability: 'email_delivery_disabled',
          status: 'pending',
          email: 'pending@example.com',
          eligibleEmails: [{ email: 'pending@example.com', providers: ['google'] }],
        }}
        theme="dark"
        onRequest={vi.fn()}
        onResend={vi.fn()}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText(/require outbound email delivery/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
