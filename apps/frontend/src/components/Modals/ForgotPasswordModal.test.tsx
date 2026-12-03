import { fireEvent, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ForgotPasswordModal from './ForgotPasswordModal';
import { ApiClientError } from '../../services/AuthService';

const {
  forgotPasswordMock,
  toastSuccessMock,
  toastErrorMock,
  handleCloseMock,
} = vi.hoisted(() => ({
  forgotPasswordMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  handleCloseMock: vi.fn(),
}));

vi.mock('../../services/AuthService', () => ({
  ApiClientError: class extends Error {
    status?: number;
    code?: string;
    details?: unknown;

    constructor(message: string, options: { status?: number; code?: string; details?: unknown } = {}) {
      super(message);
      this.name = 'ApiClientError';
      this.status = options.status;
      this.code = options.code;
      this.details = options.details;
    }
  },
  AuthService: class {
    forgotPassword = forgotPasswordMock;
  },
}));

vi.mock('@gaia-framework/auth-ui', async () => {
  const React = await vi.importActual<typeof import('react')>('react');

  return {
    ForgotPasswordModal: ({ show, authService, handleClose }: {
      show: boolean;
      authService: { forgotPassword: (email: string, turnstileToken?: string) => Promise<unknown> };
      handleClose: () => void;
    }) => {
      const [email, setEmail] = React.useState('');
      const [requiresChallenge, setRequiresChallenge] = React.useState(false);
      const [turnstileToken, setTurnstileToken] = React.useState<string | undefined>();

      if (!show) return null;

      const submit = async (event: { preventDefault: () => void }) => {
        event.preventDefault();
        try {
          await authService.forgotPassword(email, turnstileToken);
          toastSuccessMock();
          handleClose();
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'turnstile_required') {
            setRequiresChallenge(true);
            return;
          }
          throw error;
        }
      };

      return (
        <form onSubmit={submit}>
          <label htmlFor="forgot-password-email">Email address</label>
          <input id="forgot-password-email" value={email} onChange={(event) => setEmail(event.target.value)} />
          {requiresChallenge && (
            <button type="button" onClick={() => setTurnstileToken('turnstile-token')}>
              Complete Turnstile
            </button>
          )}
          <button type="submit">
            {requiresChallenge ? 'Verify and Send Reset Link' : 'Send Reset Link'}
          </button>
        </form>
      );
    },
  };
});

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));

vi.mock('../../utils/logger', () => ({
  default: {
    debug: vi.fn(),
  },
}));

vi.mock('react-toastify', () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
  },
}));

vi.mock('../Security/TurnstileChallenge', () => ({
  default: ({ onTokenChange }: { onTokenChange: (token: string | null) => void }) => (
    <button type="button" onClick={() => onTokenChange('turnstile-token')}>
      Complete Turnstile
    </button>
  ),
}));

describe('ForgotPasswordModal', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
  });

  it('submits forgot-password and closes on success', async () => {
    forgotPasswordMock.mockResolvedValue(undefined);

    const { getByLabelText, getByRole } = render(
      <ForgotPasswordModal show={true} handleClose={handleCloseMock} />
    );

    fireEvent.change(getByLabelText('Email address'), { target: { value: 'user@example.com' } });
    fireEvent.click(getByRole('button', { name: 'Send Reset Link' }));

    await waitFor(() => expect(forgotPasswordMock).toHaveBeenCalledWith('user@example.com', undefined));
    expect(handleCloseMock).toHaveBeenCalled();
    expect(toastSuccessMock).toHaveBeenCalled();
  });

  it('renders Turnstile after a backend challenge response and resubmits with the token', async () => {
    forgotPasswordMock
      .mockRejectedValueOnce(new ApiClientError('Additional verification is required before another password reset email can be sent.', {
        status: 403,
        code: 'turnstile_required',
        details: {
          provider: 'turnstile',
          siteKey: 'site-key',
          action: 'forgot_password',
        },
      }))
      .mockResolvedValueOnce(undefined);

    const { getByLabelText, getByRole, findByRole } = render(
      <ForgotPasswordModal show={true} handleClose={handleCloseMock} />
    );

    fireEvent.change(getByLabelText('Email address'), { target: { value: 'user@example.com' } });
    fireEvent.click(getByRole('button', { name: 'Send Reset Link' }));

    expect(await findByRole('button', { name: 'Complete Turnstile' })).toBeTruthy();
    fireEvent.click(getByRole('button', { name: 'Complete Turnstile' }));
    fireEvent.click(getByRole('button', { name: 'Verify and Send Reset Link' }));

    await waitFor(() => expect(forgotPasswordMock).toHaveBeenLastCalledWith('user@example.com', 'turnstile-token'));
  });
});
