import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AddEmailSignInMethodModal, AddPasskeyModal, EditPasskeyNicknameModal, LoginTotpChallengeModal } from '@gaia-framework/auth-ui';

describe('Security dialog labels and submission contracts', () => {
  it('names the authenticator dialog and accepts backup codes through the existing callbacks', () => {
    const onCodeChange = vi.fn();
    const onSubmit = vi.fn();
    render(<LoginTotpChallengeModal show code="" loading={false} error={null} onCodeChange={onCodeChange} onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Authenticator App Verification' })).toBeVisible();
    const code = screen.getByLabelText('Code');
    expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    fireEvent.change(code, { target: { value: 'ABCD-EFGH' } });
    expect(onCodeChange).toHaveBeenCalledWith('ABCD-EFGH');
    fireEvent.click(screen.getByRole('button', { name: 'Verify and Sign In' }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('associates email/password labels and submits the same trimmed identity', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<AddEmailSignInMethodModal show loading={false} error={null} onClose={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: ' preview@example.test ' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'fixture-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enable Email Sign-In' }));
    expect(onSubmit).toHaveBeenCalledWith('preview@example.test', 'fixture-password');
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription('Use at least 8 characters.');
  });

  it('labels the enrollment nickname without invoking enrollment on cancel', () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    render(<AddPasskeyModal show loading={false} error={null} onClose={onClose} onSubmit={onSubmit} />);
    expect(screen.getByLabelText('Nickname')).toHaveAccessibleDescription('This label is only shown inside your GAIA account settings.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('labels the edit nickname field and preserves the trimmed update contract', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<EditPasskeyNicknameModal show loading={false} error={null} passkeyLabel="Preview key" currentNickname="Old nickname" onClose={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText('Nickname'), { target: { value: ' Updated nickname ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save nickname' }));
    expect(onSubmit).toHaveBeenCalledWith('Updated nickname');
  });
});
