import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CliOperationAuthorizationPage } from '@gaia-framework/auth-ui';
import { ApiClientError } from '@gaia-framework/browser-sdk';

type AuthorizationPageProps = React.ComponentProps<typeof CliOperationAuthorizationPage>;

const createAuthService = (): AuthorizationPageProps['authService'] => ({
  getCliOperationAuthorization: vi.fn(),
  completeCliOperationAuthorization: vi.fn(),
  startPasskeyStepUp: vi.fn(),
  completePasskeyStepUp: vi.fn(),
});

describe('CliOperationAuthorizationPage', () => {
  it('renders the signed-out flow on an explicit dark surface', () => {
    const onSignIn = vi.fn();

    render(
      <CliOperationAuthorizationPage
        authService={createAuthService()}
        authenticated={false}
        authResolved
        onSignIn={onSignIn}
        onSetUpPasskey={vi.fn()}
      />,
    );

    expect(screen.getByTestId('cli-authorization-panel')).toHaveStyle({
      backgroundColor: '#242424',
      color: '#f5f5f5',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  it('directs an operator without a passkey to account security', async () => {
    const authService = createAuthService();
    const onSetUpPasskey = vi.fn();
    vi.mocked(authService.getCliOperationAuthorization).mockResolvedValue({
      action: 'admin_credential_management',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    vi.mocked(authService.completeCliOperationAuthorization).mockRejectedValue(
      new ApiClientError('Additional verification is required.', { code: 'assurance_required' }),
    );
    vi.mocked(authService.startPasskeyStepUp).mockRejectedValue(
      new ApiClientError('No enrolled passkey is available for this account.', { code: 'passkey_not_enrolled' }),
    );

    window.history.replaceState({}, '', '/cli/authorize-operation?request=request-1');
    render(
      <CliOperationAuthorizationPage
        authService={authService}
        accessToken="access-token"
        authenticated
        authResolved
        onSignIn={vi.fn()}
        onSetUpPasskey={onSetUpPasskey}
      />,
    );

    await screen.findByText(/Approve the requested administrator action/i);
    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }));

    await screen.findByText(/none is enrolled/i);
    fireEvent.click(screen.getByRole('button', { name: 'Set Up Passkey' }));
    await waitFor(() => expect(onSetUpPasskey).toHaveBeenCalledOnce());
  });
});
