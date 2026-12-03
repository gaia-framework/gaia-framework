import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import RecoverAccountPage from './RecoverAccountPage';
import { ApiClientError } from '../../services/AuthService';

const {
  navigateMock,
  recoverAccountMock,
  resendRecoveryEmailMock,
  toastSuccessMock,
  toastErrorMock,
} = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  recoverAccountMock: vi.fn(),
  resendRecoveryEmailMock: vi.fn().mockResolvedValue({
    message: 'If the account is pending deletion, a recovery email will be sent shortly.',
  }),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

vi.mock('../../services/UserService', () => ({
  UserService: class {
    recoverAccount = recoverAccountMock;
    resendRecoveryEmail = resendRecoveryEmailMock;
  },
}));

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));

vi.mock('../../components/Security/TurnstileChallenge', () => ({
  default: ({ onTokenChange }: { onTokenChange: (token: string | null) => void }) => (
    <button type="button" onClick={() => onTokenChange('turnstile-token')}>
      Complete Turnstile
    </button>
  ),
}));

vi.mock('react-toastify', () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
  },
}));

describe('RecoverAccountPage', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
  });

  it('submits account recovery with the token from the URL', async () => {
    recoverAccountMock.mockResolvedValue({ message: 'Account recovered successfully' });

    const { getByRole } = render(
      <MemoryRouter initialEntries={['/recover-account?token=recovery-token']}>
        <RecoverAccountPage />
      </MemoryRouter>
    );

    fireEvent.click(getByRole('button', { name: 'Recover Account' }));

    await waitFor(() => expect(recoverAccountMock).toHaveBeenCalledWith('recovery-token'));
    expect(navigateMock).toHaveBeenCalledWith('/login');
  });

  it('resends a recovery email from the inline form', async () => {
    const { getAllByPlaceholderText, getByRole } = render(
      <MemoryRouter initialEntries={['/recover-account?token=recovery-token']}>
        <RecoverAccountPage />
      </MemoryRouter>
    );

    fireEvent.change(getAllByPlaceholderText('you@example.com')[0], { target: { value: 'user@example.com' } });
    fireEvent.click(getByRole('button', { name: 'Resend Recovery Email' }));

    await waitFor(() => expect(resendRecoveryEmailMock).toHaveBeenCalledWith('user@example.com', undefined));
    expect(toastSuccessMock).toHaveBeenCalledWith('If the account is pending deletion, a recovery email will be sent shortly.');
  });

  it('shows a Turnstile challenge and retries resend with the verification token', async () => {
    resendRecoveryEmailMock
      .mockRejectedValueOnce(new ApiClientError('Additional verification is required before another recovery email can be sent.', {
        status: 403,
        code: 'turnstile_required',
        details: {
          provider: 'turnstile',
          siteKey: 'site-key',
          action: 'account_recovery_resend',
        },
      }))
      .mockResolvedValueOnce({
        message: 'If the account is pending deletion, a recovery email will be sent shortly.',
      });

    const { getAllByPlaceholderText, getByRole, findByRole } = render(
      <MemoryRouter initialEntries={['/recover-account?token=recovery-token']}>
        <RecoverAccountPage />
      </MemoryRouter>
    );

    fireEvent.change(getAllByPlaceholderText('you@example.com')[0], { target: { value: 'user@example.com' } });
    fireEvent.click(getByRole('button', { name: 'Resend Recovery Email' }));

    expect(await findByRole('button', { name: 'Complete Turnstile' })).toBeTruthy();
    fireEvent.click(getByRole('button', { name: 'Complete Turnstile' }));
    fireEvent.click(getByRole('button', { name: 'Verify and Resend Recovery Email' }));

    await waitFor(() => expect(resendRecoveryEmailMock).toHaveBeenLastCalledWith('user@example.com', 'turnstile-token'));
  });
});
