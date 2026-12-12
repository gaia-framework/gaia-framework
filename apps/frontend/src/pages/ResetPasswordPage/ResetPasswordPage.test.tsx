import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import ResetPasswordPage from './ResetPasswordPage';

vi.mock('../../services/AuthService', () => ({ AuthService: vi.fn() }));

describe('ResetPasswordPage', () => {
  it('explains an incomplete link before asking for a password', () => {
    render(<MemoryRouter initialEntries={['/reset-password']}><ResetPasswordPage /></MemoryRouter>);
    expect(screen.getByRole('heading')).toHaveTextContent('Incomplete reset link');
    expect(screen.getByRole('link')).toHaveAttribute('href', '/login');
    expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
  });

  it('shows the reset form when a token is present', () => {
    render(<MemoryRouter initialEntries={['/reset-password?token=test']}><ResetPasswordPage /></MemoryRouter>);
    expect(screen.getByLabelText('New password')).toBeRequired();
    expect(screen.getByLabelText('Confirm new password')).toBeRequired();
    expect(screen.getByRole('button', { name: 'Reset Password' })).toBeEnabled();
  });
});
