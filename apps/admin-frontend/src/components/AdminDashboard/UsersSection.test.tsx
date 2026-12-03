import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../services/AuthService';
import UsersSection from './UsersSection';

const {
  listPendingRecoveryApprovalsMock,
  approveRecoveryRequestMock,
  getMeMock,
  startPasskeyStepUpMock,
  completePasskeyStepUpMock,
  verifyWithPasskeyMock,
  toastErrorMock,
  toastSuccessMock,
  createUserMock,
  deleteUserMock,
} = vi.hoisted(() => ({
  listPendingRecoveryApprovalsMock: vi.fn(),
  approveRecoveryRequestMock: vi.fn(),
  getMeMock: vi.fn(),
  startPasskeyStepUpMock: vi.fn(),
  completePasskeyStepUpMock: vi.fn(),
  verifyWithPasskeyMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  createUserMock: vi.fn(),
  deleteUserMock: vi.fn(),
}));

vi.mock('@mui/x-data-grid', () => ({
  DataGrid: ({ rows, columns, getRowId, slots, loading }: any) => (
    <div data-testid="data-grid">
      {!rows.length && !loading && slots?.noRowsOverlay?.()}
      {rows.map((row: any) => (
        <div key={getRowId ? getRowId(row) : row.id}>
          {columns.map((column: any) => (
            <div key={column.field}>
              {column.renderCell ? column.renderCell({ row, value: row[column.field] }) : String(row[column.field] ?? '')}
            </div>
          ))}
        </div>
      ))}
    </div>
  ),
}));

vi.mock('react-toastify', () => ({
  toast: {
    error: toastErrorMock,
    success: toastSuccessMock,
    info: vi.fn(),
  },
}));

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ accessToken: 'token' }),
}));

vi.mock('../../hooks/useServices', () => ({
  useServices: () => ({
    authService: {
      startPasskeyStepUp: startPasskeyStepUpMock,
      completePasskeyStepUp: completePasskeyStepUpMock,
    },
    adminUserService: {
      listPendingAccountAccessRecoveryApprovals: listPendingRecoveryApprovalsMock,
      approveAccountAccessRecoveryRequest: approveRecoveryRequestMock,
      rejectAccountAccessRecoveryRequest: vi.fn(),
      createUser: createUserMock,
      deleteUser: deleteUserMock,
    },
    userService: {
      getMe: getMeMock,
    },
  }),
}));

vi.mock('../../lib/auth/passkeys', () => ({
  isPasskeySupported: () => true,
  verifyWithPasskey: verifyWithPasskeyMock,
}));

describe('UsersSection', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
    listPendingRecoveryApprovalsMock.mockResolvedValue([]);
    getMeMock.mockResolvedValue({
      id: 'owner-1',
      identities: [],
      authenticators: [
        {
          id: 'passkey-1',
          type: 'webauthn',
          createdAt: '2026-04-04T00:00:00.000Z',
          updatedAt: '2026-04-04T00:00:00.000Z',
        },
      ],
    });
    startPasskeyStepUpMock.mockResolvedValue({
      action: 'admin_account_access_recovery_approval',
      challengeToken: 'challenge-token',
      expiresAt: '2026-04-04T00:05:00.000Z',
      options: { challenge: 'challenge' },
    });
    completePasskeyStepUpMock.mockResolvedValue({
      action: 'admin_account_access_recovery_approval',
      verificationToken: 'verified-passkey-token',
      expiresAt: '2026-04-04T00:10:00.000Z',
      authenticatorId: 'passkey-1',
    });
    verifyWithPasskeyMock.mockResolvedValue({ id: 'credential-1' });
  });

  it('preserves search filtering and sends the selected row ID to deletion', async () => {
    const users = [{ id: 'user-1', name: 'First user', email: 'first@example.com' }, { id: 'user-2', name: 'Second user', email: 'second@example.com' }];
    const onSearchChange = vi.fn();
    const onUserDeleted = vi.fn();
    const props = { users: users as never[], userSearch: '', onSearchChange, onUserDeleted };
    const { rerender } = render(<UsersSection {...props} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search users' }), { target: { value: 'SECOND' } });
    expect(onSearchChange).toHaveBeenCalledWith('SECOND');
    rerender(<UsersSection {...props} userSearch="SECOND" />);
    expect(screen.queryByText('first@example.com')).not.toBeInTheDocument();
    expect(screen.getByText('second@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Actions for Second user/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(deleteUserMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleteUserMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Actions for Second user/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete user' }));
    await waitFor(() => expect(deleteUserMock).toHaveBeenCalledWith('user-2'));
    expect(onUserDeleted).toHaveBeenCalledWith('user-2');
  });

  it('keeps creation disabled until valid, supports cancellation, and submits the existing contract', async () => {
    const onUserCreated = vi.fn();
    render(<UsersSection users={[]} userSearch="" onSearchChange={vi.fn()} onUserDeleted={vi.fn()} onUserCreated={onUserCreated} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create User' }));
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Role' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(createUserMock).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Create User' }));
    fireEvent.change(screen.getByRole('textbox', { name: /Email/ }), { target: { value: ' admin@example.com ' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Name (optional)' }), { target: { value: ' Test admin ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createUserMock).toHaveBeenCalledWith({ email: 'admin@example.com', name: 'Test admin', role: 'user', provider: 'email', type: 'user' }));
    expect(onUserCreated).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('verifies deletion and retries only the selected user ID with its proof', async () => {
    deleteUserMock.mockRejectedValueOnce(new ApiClientError('Verification required', { code: 'assurance_required', details: { action: 'admin_user_deletion' } }));
    const onUserDeleted = vi.fn();
    render(<UsersSection users={[{ id: 'selected-user', name: 'Selected user' }, { id: 'other-user', name: 'Other user' }] as never[]}
      userSearch="" onSearchChange={vi.fn()} onUserDeleted={onUserDeleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Selected user' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete user' }));
    await waitFor(() => expect(deleteUserMock).toHaveBeenLastCalledWith('selected-user', 'verified-passkey-token'));
    expect(deleteUserMock).toHaveBeenCalledTimes(2);
    expect(startPasskeyStepUpMock).toHaveBeenCalledWith('admin_user_deletion', 'token');
    expect(onUserDeleted).toHaveBeenCalledExactlyOnceWith('selected-user');
  });

  it('does not retry deletion or remove a row when passkey verification is cancelled', async () => {
    deleteUserMock.mockRejectedValueOnce(new ApiClientError('Verification required', { code: 'assurance_required' }));
    verifyWithPasskeyMock.mockRejectedValueOnce(new Error('Passkey verification cancelled'));
    const onUserDeleted = vi.fn();
    render(<UsersSection users={[{ id: 'selected-user', name: 'Selected user' }] as never[]}
      userSearch="" onSearchChange={vi.fn()} onUserDeleted={onUserDeleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Selected user' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete user' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Passkey verification cancelled');
    expect(deleteUserMock).toHaveBeenCalledTimes(1);
    expect(onUserDeleted).not.toHaveBeenCalled();
    expect(completePasskeyStepUpMock).not.toHaveBeenCalled();
  });

  it('keeps ordinary recovery load errors distinct from empty and verification states, then retries', async () => {
    listPendingRecoveryApprovalsMock.mockRejectedValueOnce(new Error('Recovery service unavailable'));
    render(<UsersSection users={[]} userSearch="" onSearchChange={vi.fn()} onUserDeleted={vi.fn()} />);
    expect(await screen.findByText('Recovery requests unavailable')).toBeInTheDocument();
    expect(screen.getByText('Recovery service unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No pending requests')).not.toBeInTheDocument();
    expect(screen.queryByText('Verification required')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify with passkey' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry recovery requests' }));
    expect(await screen.findByText('No pending requests')).toBeInTheDocument();
    expect(screen.queryByText('Recovery service unavailable')).not.toBeInTheDocument();
    expect(listPendingRecoveryApprovalsMock).toHaveBeenCalledTimes(2);
  });

  it('shows verification guidance without an inline action when no passkey is enrolled', async () => {
    getMeMock.mockResolvedValue({ id: 'owner-1', authenticators: [] });
    listPendingRecoveryApprovalsMock.mockRejectedValueOnce(new ApiClientError('Verify session', { code: 'assurance_required' }));
    render(<UsersSection users={[]} userSearch="" onSearchChange={vi.fn()} onUserDeleted={vi.fn()} />);
    expect(await screen.findByText('Verification required')).toBeInTheDocument();
    expect(screen.getByText(/Sign in with a passkey to continue/)).toBeInTheDocument();
    expect(screen.queryByText('No pending requests')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify with passkey' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry recovery requests' })).not.toBeInTheDocument();
  });

  it('offers inline passkey verification when privileged recovery approvals require phishing-resistant assurance', async () => {
    listPendingRecoveryApprovalsMock
      .mockRejectedValueOnce(new ApiClientError('A phishing-resistant session is required before reviewing privileged recovery requests.', { code: 'assurance_required' }))
      .mockResolvedValueOnce([
        {
          requestId: 'recovery-1',
          userId: 'user-1',
          email: 'admin@example.com',
          recoveryType: 'lost_all_factors',
          status: 'pending_admin_approval',
          requiresAdminApproval: true,
          availableAt: '2026-04-06T00:00:00.000Z',
          expiresAt: '2026-04-09T00:00:00.000Z',
          createdAt: '2026-04-05T00:00:00.000Z',
        },
      ]);

    const { findByRole, getByRole } = render(
      <UsersSection
        users={[]}
        userSearch=""
        onSearchChange={() => undefined}
        onUserDeleted={() => undefined}
      />,
    );

    const verifyButton = await findByRole('button', { name: 'Verify with passkey' });
    fireEvent.click(verifyButton);

    await waitFor(() => expect(startPasskeyStepUpMock).toHaveBeenCalledWith('admin_account_access_recovery_approval', 'token'));
    await waitFor(() => expect(listPendingRecoveryApprovalsMock).toHaveBeenLastCalledWith('verified-passkey-token'));
    expect(getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });

  it('uses the verified passkey token when approving a privileged recovery request', async () => {
    listPendingRecoveryApprovalsMock
      .mockRejectedValueOnce(new ApiClientError('A phishing-resistant session is required before reviewing privileged recovery requests.', { code: 'assurance_required' }))
      .mockResolvedValue([
        {
          requestId: 'recovery-1',
          userId: 'user-1',
          email: 'admin@example.com',
          recoveryType: 'lost_all_factors',
          status: 'pending_admin_approval',
          requiresAdminApproval: true,
          availableAt: '2026-04-06T00:00:00.000Z',
          expiresAt: '2026-04-09T00:00:00.000Z',
          createdAt: '2026-04-05T00:00:00.000Z',
        },
      ]);
    approveRecoveryRequestMock.mockResolvedValue({ message: 'ok' });

    const { findByRole, getByRole } = render(
      <UsersSection
        users={[]}
        userSearch=""
        onSearchChange={() => undefined}
        onUserDeleted={() => undefined}
      />,
    );

    fireEvent.click(await findByRole('button', { name: 'Verify with passkey' }));
    await waitFor(() => expect(getByRole('button', { name: 'Approve' })).toBeInTheDocument());

    fireEvent.click(getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(approveRecoveryRequestMock).toHaveBeenCalledWith('recovery-1', 'verified-passkey-token'));
    expect(toastSuccessMock).toHaveBeenCalledWith('Recovery request approved');
  });
});
