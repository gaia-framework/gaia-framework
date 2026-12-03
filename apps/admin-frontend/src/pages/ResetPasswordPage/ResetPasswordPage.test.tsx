import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '../../contexts/ThemeContext';
import ResetPasswordPage from './ResetPasswordPage';

const { resetPassword, error } = vi.hoisted(() => ({ resetPassword: vi.fn(), error: vi.fn() }));
vi.mock('../../services/AuthService', () => ({ AuthService: class { resetPassword = resetPassword; } }));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error } }));

describe('Admin password reset presentation', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

  it('changes theme without submitting and preserves reset submission and redirect', async () => {
    render(<ThemeProvider><MemoryRouter initialEntries={['/reset-password?token=test-reset-token']}><Routes>
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/login" element={<h1>Sign in destination</h1>} />
    </Routes></MemoryRouter></ThemeProvider>);
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'test-password-only' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'test-password-only' } });
    const toggle = screen.getByRole('button', { name: 'Switch to light theme' });
    expect(toggle).toHaveAttribute('type', 'button');
    fireEvent.click(toggle);
    expect(resetPassword).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.adminTheme).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    await waitFor(() => expect(resetPassword).toHaveBeenCalledWith('test-reset-token', 'test-password-only'));
    expect(await screen.findByRole('heading', { name: 'Sign in destination' })).toBeInTheDocument();
  });

  it('keeps the missing-token guard in place', () => {
    render(<ThemeProvider><MemoryRouter><ResetPasswordPage /></MemoryRouter></ThemeProvider>);
    expect(screen.getByLabelText('New password')).toBeDisabled();
    expect(screen.getByLabelText('Confirm new password')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reset Password' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('missing its reset token');
    expect(resetPassword).not.toHaveBeenCalled();
  });
});
