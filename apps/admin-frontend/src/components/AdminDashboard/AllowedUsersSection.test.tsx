import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import AllowedUsersSection from './AllowedUsersSection';
import { ApiClientError } from '../../services/AuthService';

const { service, authService, verifyPasskey } = vi.hoisted(() => ({
  service: { getAllowedUsers: vi.fn(), addAllowedUser: vi.fn(), removeAllowedUser: vi.fn() },
  authService: { startPasskeyStepUp: vi.fn(), completePasskeyStepUp: vi.fn() },
  verifyPasskey: vi.fn(),
}));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ adminUserService: service, authService }) }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ accessToken: 'admin-token' }) }));
vi.mock('../../lib/auth/passkeys', () => ({ isPasskeySupported: () => true, verifyWithPasskey: verifyPasskey }));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@mui/x-data-grid', () => ({
  DataGrid: ({ rows, columns }: { rows: Array<Record<string, unknown>>; columns: Array<{ field: string; valueGetter?: (value: unknown, row: Record<string, unknown>) => unknown; renderCell?: (params: { row: Record<string, unknown>; value: unknown }) => ReactNode }> }) => (
    <div>{rows.map(row => <div key={String(row.id)}>{columns.map(column => <span key={column.field} data-testid={column.field}>{column.renderCell?.({ row, value: row[column.field] }) ?? String(column.valueGetter ? column.valueGetter(row[column.field], row) : row[column.field] ?? '')}</span>)}</div>)}</div>
  ),
}));

describe('Allowed Users controls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.getAllowedUsers.mockResolvedValue([{ id: 'allowed-1', email: 'allowed@example.test', addedBy: 'owner-1', addedAt: '2026-09-01T12:00:00Z' }]);
    service.addAllowedUser.mockResolvedValue(undefined);
    service.removeAllowedUser.mockResolvedValue(undefined);
    authService.startPasskeyStepUp.mockResolvedValue({ challengeToken: 'challenge-token', options: { challenge: 'preview' } });
    authService.completePasskeyStepUp.mockResolvedValue({ verificationToken: 'verified-token' });
    verifyPasskey.mockResolvedValue({ id: 'verified-credential' });
  });

  it('keeps the add dialog disabled when empty and cancels without changing access', async () => {
    render(<AllowedUsersSection />);
    await screen.findByText('allowed@example.test');
    fireEvent.click(screen.getByRole('button', { name: 'Add User' }));
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'new@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(service.addAllowedUser).not.toHaveBeenCalled();
  });

  it.each([undefined, 'invalid-date'])('uses a placeholder for missing or invalid added dates', async addedAt => {
    service.getAllowedUsers.mockResolvedValue([{ id: 'allowed-1', email: 'allowed@example.test', addedAt }]);
    render(<AllowedUsersSection />);
    expect(await screen.findByTestId('addedAt')).toHaveTextContent('—');
    expect(screen.queryByText('Invalid Date')).not.toBeInTheDocument();
  });

  it('submits the same trimmed email and refreshes after adding or removing', async () => {
    render(<AllowedUsersSection />);
    await screen.findByText('allowed@example.test');
    fireEvent.click(screen.getByRole('button', { name: 'Add User' }));
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: ' new@example.test ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(service.addAllowedUser).toHaveBeenCalledWith('new@example.test'));
    await waitFor(() => expect(service.getAllowedUsers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(service.removeAllowedUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove from allowlist' }));
    await waitFor(() => expect(service.removeAllowedUser).toHaveBeenCalledWith('allowed@example.test'));
    await waitFor(() => expect(service.getAllowedUsers).toHaveBeenCalledTimes(3));
  });

  it('does not restore the pre-add allowlist when its request finishes last', async () => {
    let finishOlder!: (rows: { id: string; email: string }[]) => void;
    service.getAllowedUsers.mockReturnValueOnce(new Promise(resolve => { finishOlder = resolve; }))
      .mockResolvedValueOnce([{ id: 'new', email: 'new@example.test' }]);
    render(<AllowedUsersSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Add User' }));
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'new@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await screen.findByText('new@example.test');
    await act(async () => { finishOlder([{ id: 'old', email: 'old@example.test' }]); });
    expect(screen.getByText('new@example.test')).toBeInTheDocument();
    expect(screen.queryByText('old@example.test')).not.toBeInTheDocument();
  });

  it.each(['add', 'remove'] as const)('verifies the allowlist action and retries the captured email when %s requires assurance', async operation => {
    const mutation = operation === 'add' ? service.addAllowedUser : service.removeAllowedUser;
    mutation.mockRejectedValueOnce(new ApiClientError('Verification required', { code: 'assurance_required', details: { action: 'admin_allowlist_write' } }));
    render(<AllowedUsersSection />);
    await screen.findByText('allowed@example.test');
    const email = operation === 'add' ? 'new@example.test' : 'allowed@example.test';
    if (operation === 'add') {
      fireEvent.click(screen.getByRole('button', { name: 'Add User' }));
      fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: ` ${email} ` } });
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    }
    fireEvent.click(screen.getByRole('button', { name: operation === 'add' ? 'Add' : 'Remove from allowlist' }));
    await waitFor(() => expect(mutation).toHaveBeenLastCalledWith(email, 'verified-token'));
    expect(mutation).toHaveBeenCalledTimes(2);
    expect(authService.startPasskeyStepUp).toHaveBeenCalledWith('admin_allowlist_write', 'admin-token');
    expect(authService.completePasskeyStepUp).toHaveBeenCalledWith('admin_allowlist_write', 'challenge-token', { id: 'verified-credential' }, 'admin-token');
  });

  it('keeps removal open without retrying the mutation when passkey verification is cancelled', async () => {
    service.removeAllowedUser.mockRejectedValueOnce(new ApiClientError('Verification required', { code: 'assurance_required' }));
    verifyPasskey.mockRejectedValueOnce(new Error('Passkey verification cancelled'));
    render(<AllowedUsersSection />);
    await screen.findByText('allowed@example.test');
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove from allowlist' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Passkey verification cancelled');
    expect(service.removeAllowedUser).toHaveBeenCalledTimes(1);
    expect(authService.completePasskeyStepUp).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(service.getAllowedUsers).toHaveBeenCalledOnce();
  });
});
