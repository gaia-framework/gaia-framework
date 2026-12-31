import { AdminPageHeader, AdminSectionCard, AdminCellValue, AdminStatusBadge, AdminEmptyState } from './AdminPresentation';
import AddIcon from '@mui/icons-material/Add';
import SearchIcon from '@mui/icons-material/Search';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, Box, Typography, Paper, TextField, Button, Dialog, DialogTitle,
  DialogContent, DialogActions, MenuItem, FormControl, InputLabel, Select,
  RadioGroup, FormControlLabel, Radio,
  IconButton, InputAdornment, Tooltip,
  Menu
} from '@mui/material';
import { DataGrid, type GridColDef, type GridRenderCellParams } from '@mui/x-data-grid';
import { toast } from 'react-toastify';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { ApiClientError, completePasskeyStepUpFlow } from '../../services/AuthService';
import { isPasskeySupported, verifyWithPasskey } from '../../lib/auth/passkeys';
import type { AccountAccessRecoveryStatus } from '../../services/AdminUserService';
import type { ApiKey, User } from '../../types';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import RefreshIcon from '@mui/icons-material/Refresh';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import AdminUserFilters from './AdminUserFilters';
import UserDetailsDrawer from './UserDetailsDrawer';
import { filterAdminUsers, providerLabel, userProviders } from '../../utils/adminUsers';
import DeleteIcon from '@mui/icons-material/Delete';
import { copyTextToClipboard } from '../../utils/clipboard';
import AdminConfirmationDialog from './AdminConfirmationDialog';
import { runAdminMutationWithPasskey } from '../../utils/adminPasskeyVerification';

interface Props {
  users: User[];
  userSearch: string;
  onSearchChange: (val: string) => void;
  onUserDeleted: (id: string) => void;
  onUserCreated?: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  apiKeys?: ApiKey[];
  keysLoading?: boolean;
  keysAvailable?: boolean;
  keysError?: string | null;
  onRetryKeys?: () => void;
  onOpenCredentials?: () => void;
}

const getRecoveryApprovalsAssuranceMessage = (hasPasskeys: boolean) => {
  if (hasPasskeys) {
    return 'A phishing-resistant session is required before reviewing privileged recovery requests. Verify with a passkey to continue.';
  }

  return 'A phishing-resistant session is required before reviewing privileged recovery requests. Sign in with a passkey to continue.';
};

function RecoveryApprovalsAlert({ error, requiresPasskey, hasPasskeys, verifying, loading, onVerify, onRetry }: Readonly<{
  error: string | null;
  requiresPasskey: boolean;
  hasPasskeys: boolean;
  verifying: boolean;
  loading: boolean;
  onVerify: () => void;
  onRetry: () => void;
}>) {
  if (!error) return null;
  let action: React.ReactNode;
  if (requiresPasskey && hasPasskeys) {
    action = <Button color="inherit" size="small" onClick={onVerify} disabled={verifying}>
      {verifying ? 'Verifying...' : 'Verify with passkey'}
    </Button>;
  } else if (!requiresPasskey) {
    action = <Button color="inherit" size="small" onClick={onRetry} disabled={loading}>Retry recovery requests</Button>;
  }
  return <Alert severity={requiresPasskey ? 'info' : 'error'} sx={{ m: 2 }} action={action}>{error}</Alert>;
}

function UserDeletionConfirmation({ user, busy, error, onCancel, onConfirm }: Readonly<{
  user: User | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (userId: string) => void;
}>) {
  return <AdminConfirmationDialog open={user !== null} title="Delete user" confirmLabel="Delete user"
    busy={busy} error={error} onCancel={onCancel} onConfirm={() => { if (user) onConfirm(user.id); }}>
    Delete <strong>{user?.email || user?.name || user?.id}</strong>?
    {' '}This removes the user account and its access. This action cannot be undone from this screen.
  </AdminConfirmationDialog>;
}

const UsersSection: React.FC<Props> = ({ users, userSearch, onSearchChange, onUserDeleted, onUserCreated,
  onRefresh, refreshing = false, apiKeys = [], keysLoading = false, keysAvailable = false, keysError = null,
  onRetryKeys = () => {}, onOpenCredentials = () => {},
}) => {
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const selectedUser = users.find(user => user.id === selectedUserId) ?? null;
  const { accessToken } = useAuth();
  const { adminUserService, userService, authService } = useServices();

  const [createOpen, setCreateOpen] = useState(false);
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserRole, setNewUserRole] = useState<'user' | 'admin' | 'owner'>('user');
  const [newUserProvider, setNewUserProvider] = useState<'email' | 'service'>('email');
  const [creating, setCreating] = useState(false);
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const [menuUser, setMenuUser] = useState<User | null>(null);
  const [userPendingDeletion, setUserPendingDeletion] = useState<User | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [pendingRecoveryApprovals, setPendingRecoveryApprovals] = useState<AccountAccessRecoveryStatus[]>([]);
  const [loadingRecoveryApprovals, setLoadingRecoveryApprovals] = useState(true);
  const [recoveryApprovalsLoaded, setRecoveryApprovalsLoaded] = useState(false);
  const [recoveryApprovalsError, setRecoveryApprovalsError] = useState<string | null>(null);
  const [recoveryApprovalsRequirePasskey, setRecoveryApprovalsRequirePasskey] = useState(false);
  const [recoveryApprovalsPasskeyVerificationInProgress, setRecoveryApprovalsPasskeyVerificationInProgress] = useState(false);
  const [recoveryApprovalVerificationToken, setRecoveryApprovalVerificationToken] = useState<string | null>(null);
  const [currentAdminHasPasskeys, setCurrentAdminHasPasskeys] = useState(false);
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [rejectRequestId, setRejectRequestId] = useState<string | null>(null);
  const [rejectRequestEmail, setRejectRequestEmail] = useState<string>('');
  const [rejectReason, setRejectReason] = useState('');
  const [rejectSubmitting, setRejectSubmitting] = useState(false);
  const adminUserServiceRef = useRef(adminUserService);
  const currentAdminHasPasskeysRef = useRef(currentAdminHasPasskeys);

  adminUserServiceRef.current = adminUserService;
  currentAdminHasPasskeysRef.current = currentAdminHasPasskeys;

  const loadPendingRecoveryApprovals = useCallback(async () => {
    try {
      setLoadingRecoveryApprovals(true);
      setRecoveryApprovalsLoaded(false);
      setRecoveryApprovalsError(null);
      setRecoveryApprovalsRequirePasskey(false);
      const requests = await adminUserServiceRef.current.listPendingAccountAccessRecoveryApprovals(recoveryApprovalVerificationToken ?? undefined);
      setPendingRecoveryApprovals(requests);
      setRecoveryApprovalsLoaded(true);
    } catch (error) {
      const typedError = error as ApiClientError | Error;

      if (typedError instanceof ApiClientError && typedError.code === 'assurance_required') {
        setPendingRecoveryApprovals([]);
        setRecoveryApprovalVerificationToken(null);
        setRecoveryApprovalsRequirePasskey(true);
        setRecoveryApprovalsError(getRecoveryApprovalsAssuranceMessage(currentAdminHasPasskeysRef.current));
        return;
      }

      const message = typedError instanceof Error
        ? typedError.message
        : 'Failed to load recovery approvals';
      setRecoveryApprovalsError(message);
      toast.error(message);
    } finally {
      setLoadingRecoveryApprovals(false);
    }
  }, [recoveryApprovalVerificationToken]);

  useEffect(() => {
    void loadPendingRecoveryApprovals();
  }, [loadPendingRecoveryApprovals]);

  useEffect(() => {
    let cancelled = false;

    void userService.getMe(accessToken || undefined)
      .then((currentUser) => {
        if (!cancelled) {
          const passkeys = (currentUser?.authenticators ?? []).filter((authenticator) => authenticator.type === 'webauthn');
          setCurrentAdminHasPasskeys(passkeys.length > 0);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCurrentAdminHasPasskeys(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, userService]);

  useEffect(() => {
    if (!recoveryApprovalsRequirePasskey || recoveryApprovalVerificationToken) {
      return;
    }

    setRecoveryApprovalsError(getRecoveryApprovalsAssuranceMessage(currentAdminHasPasskeys));
  }, [currentAdminHasPasskeys, recoveryApprovalVerificationToken, recoveryApprovalsRequirePasskey]);

  const filtered = filterAdminUsers(users, userSearch, roleFilter, statusFilter, providerFilter);

  const openActionsMenu = (event: React.MouseEvent<HTMLElement>, user: User) => {
    setAnchorEl(event.currentTarget);
    setMenuUser(user);
  };

  const closeActionsMenu = () => {
    setAnchorEl(null);
    setMenuUser(null);
  };

  const handleCreateUser = async () => {
    if (newUserProvider === 'email' && !newUserEmail.trim()) {
      toast.error('Email is required for email-based users');
      return;
    }

    try {
      setCreating(true);
      await adminUserService.createUser({
        email: newUserProvider === 'email' ? newUserEmail.trim() : undefined,
        name: newUserName.trim(),
        role: newUserRole,
        provider: newUserProvider,
        type: newUserProvider === 'service' ? 'service' : 'user'
      });
      toast.success('User created');
      setCreateOpen(false);
      setNewUserEmail('');
      setNewUserName('');
      setNewUserRole('user');
      setNewUserProvider('email');
      onUserCreated?.();
    } catch (err: any) {
      toast.error(err.message || 'Failed to create user');
    } finally {
      setCreating(false);
    }
  };

  const deleteUser = async (userId: string) => {
    try {
      if (!userId) {
        toast.error('Invalid user ID');
        return;
      }

      setDeleting(true);
      setDeleteError(null);
      await runAdminMutationWithPasskey(authService, 'admin_user_deletion', token => token
        ? adminUserService.deleteUser(userId, token)
        : adminUserService.deleteUser(userId), accessToken || undefined);
      toast.success('User deleted');
      onUserDeleted(userId);
      setUserPendingDeletion(null);
    } catch (err: any) {
      setDeleteError(err.message || 'Failed to delete user');
    } finally {
      setDeleting(false);
    }
  };

  const approveRecoveryRequest = async (requestId: string) => {
    try {
      await adminUserService.approveAccountAccessRecoveryRequest(requestId, recoveryApprovalVerificationToken ?? undefined);
      toast.success('Recovery request approved');
      await loadPendingRecoveryApprovals();
    } catch (error) {
      const typedError = error as ApiClientError | Error;

      if (typedError instanceof ApiClientError && typedError.code === 'assurance_required') {
        setRecoveryApprovalVerificationToken(null);
        setRecoveryApprovalsRequirePasskey(true);
        setRecoveryApprovalsError(getRecoveryApprovalsAssuranceMessage(currentAdminHasPasskeys));
        return;
      }

      toast.error(typedError instanceof Error ? typedError.message : 'Failed to approve recovery request');
    }
  };

  const rejectRecoveryRequest = async (requestId: string, reason?: string) => {
    try {
      await adminUserService.rejectAccountAccessRecoveryRequest(requestId, reason, recoveryApprovalVerificationToken ?? undefined);
      toast.success('Recovery request rejected');
      await loadPendingRecoveryApprovals();
    } catch (error) {
      const typedError = error as ApiClientError | Error;

      if (typedError instanceof ApiClientError && typedError.code === 'assurance_required') {
        setRecoveryApprovalVerificationToken(null);
        setRecoveryApprovalsRequirePasskey(true);
        setRecoveryApprovalsError(getRecoveryApprovalsAssuranceMessage(currentAdminHasPasskeys));
        return;
      }

      toast.error(typedError instanceof Error ? typedError.message : 'Failed to reject recovery request');
    }
  };

  const handleVerifyRecoveryApprovalsWithPasskey = async () => {
    try {
      setRecoveryApprovalsPasskeyVerificationInProgress(true);
      setRecoveryApprovalsError(null);

      if (!isPasskeySupported()) {
        throw new Error('This browser does not support passkeys. Sign in with a passkey on a supported browser to continue.');
      }

      const completion = await completePasskeyStepUpFlow(authService, 'admin_account_access_recovery_approval', {
        accessToken: accessToken || undefined,
        verifyWithPasskeyImpl: verifyWithPasskey,
      });
      setRecoveryApprovalVerificationToken(completion.verificationToken);
      setRecoveryApprovalsRequirePasskey(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to verify with a passkey.';
      setRecoveryApprovalsError(message);
      toast.error(message);
    } finally {
      setRecoveryApprovalsPasskeyVerificationInProgress(false);
    }
  };

  const openRejectDialog = (requestId: string, email: string) => {
    setRejectRequestId(requestId);
    setRejectRequestEmail(email);
    setRejectReason('');
    setRejectDialogOpen(true);
  };

  const resetRejectDialog = () => {
    setRejectDialogOpen(false);
    setRejectRequestId(null);
    setRejectRequestEmail('');
    setRejectReason('');
  };

  const closeRejectDialog = () => {
    if (rejectSubmitting) {
      return;
    }

    resetRejectDialog();
  };

  const submitRejectDialog = async () => {
    if (!rejectRequestId) {
      return;
    }

    try {
      setRejectSubmitting(true);
      await rejectRecoveryRequest(rejectRequestId, rejectReason.trim() || undefined);
      resetRejectDialog();
    } finally {
      setRejectSubmitting(false);
    }
  };

  const columns: GridColDef[] = [
    {
      field: 'id',
      headerName: 'ID',
      flex: 1.5,
      minWidth: 190,
      renderCell: (params: GridRenderCellParams) => (
        <div className="admin-cell-identity">
          <AdminCellValue value={params.value} mono hasFocus={params.hasFocus} />
          <Tooltip title="Copy user ID"><IconButton size="small" aria-label="Copy user ID" tabIndex={params.hasFocus ? 0 : -1}
            onClick={() => void copyTextToClipboard(String(params.value), 'User ID copied!')}
          >
            <ContentCopyIcon sx={{ fontSize: 15 }} />
          </IconButton></Tooltip>
        </div>
      ),
    },
    { field: 'name', headerName: 'Name', flex: 1, minWidth: 160, renderCell: params => <Button className="admin-user-view" tabIndex={params.hasFocus ? 0 : -1} aria-label={`View details for ${params.row.name || params.row.email || params.row.id}`} onClick={() => setSelectedUserId(params.row.id)}><AdminCellValue value={params.row.name || params.row.email || 'View user'} /></Button>, valueGetter: (_, row) => row.name || '—' },
    { field: 'email', headerName: 'Email', flex: 1.5, minWidth: 210, renderCell: params => <AdminCellValue value={params.value} hasFocus={params.hasFocus} />, valueGetter: (_, row) => row.email || '—' },
    { field: 'providers', headerName: 'Providers', flex: 1, minWidth: 140, valueGetter: (_, row) => userProviders(row).map(providerLabel).join(', ') || '—', renderCell: params => <AdminCellValue value={userProviders(params.row).map(providerLabel).join(', ')} hasFocus={params.hasFocus} /> },
    { field: 'servicePurpose', headerName: 'Purpose', flex: 1, minWidth: 100, valueGetter: (_, row) => row.servicePurpose || '-' },
    { field: 'status', headerName: 'Status', flex: 1, minWidth: 100, renderCell: params => <AdminStatusBadge value={params.value} /> },
    { field: 'role', headerName: 'Role', flex: 1, minWidth: 95, renderCell: params => <AdminStatusBadge value={params.value} />, valueGetter: (_, row) => row.role || 'user' },
    {
      field: 'createdAt',
      headerName: 'Created At',
      flex: 1.5,
      minWidth: 190,
      valueGetter: (_, row) => new Date(row.createdAt).toLocaleString()
    },
    {
      field: 'createdBy',
      headerName: 'Created By',
      renderCell: params => <AdminCellValue value={params.value} mono hasFocus={params.hasFocus} />,
      flex: 1.5,
      minWidth: 190,
      valueGetter: (_, row) => row.createdBy || '—'
    },
    {
      field: 'actions',
      headerName: 'Actions',
      width: 80,
      sortable: false,
      filterable: false,
      renderCell: (params) => (
        <IconButton aria-label={`Actions for ${params.row.name || params.row.email || params.row.id}`} tabIndex={params.hasFocus ? 0 : -1} onClick={(e) => openActionsMenu(e, params.row)}>
          <MoreVertIcon />
        </IconButton>
      ),
    }
  ];

  const recoveryColumns: GridColDef[] = [
    { field: 'email', headerName: 'Email', flex: 1.4, minWidth: 210 },
    {
      field: 'recoveryType',
      headerName: 'Recovery Type',
      flex: 1.1,
      minWidth: 180,
      valueGetter: (_, row) => String(row.recoveryType).replaceAll("_", ' '),
    },
    {
      field: 'availableAt',
      headerName: 'Ready Since',
      flex: 1.2,
      minWidth: 190,
      valueGetter: (_, row) => new Date(row.availableAt).toLocaleString(),
    },
    {
      field: 'createdAt',
      headerName: 'Requested At',
      flex: 1.2,
      minWidth: 190,
      valueGetter: (_, row) => new Date(row.createdAt).toLocaleString(),
    },
    {
      field: 'actions',
      headerName: 'Actions',
      width: 220,
      sortable: false,
      filterable: false,
      renderCell: (params) => (
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button size="small" variant="contained" onClick={() => approveRecoveryRequest(params.row.requestId)}>
            Approve
          </Button>
          <Button size="small" color="error" variant="outlined" onClick={() => openRejectDialog(params.row.requestId, params.row.email)}>
            Reject
          </Button>
        </Box>
      ),
    },
  ];

  return (
    <>
      <AdminPageHeader title="Users" description="Manage user accounts, service identities, and recovery approvals."
        count={`${users.length} total`}
        actions={<><Button variant="outlined" startIcon={<RefreshIcon />} onClick={onRefresh} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh users'}</Button><Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>Create User</Button></>}
      />
      <p className="admin-table-hint">Scroll horizontally to see all columns and actions.</p>
      <Paper className="admin-table-card" elevation={0}>
        <div className="admin-table-toolbar">
          <TextField fullWidth size="small" placeholder="Search by ID, name, or email"
            value={userSearch} onChange={(event) => onSearchChange(event.target.value)}
            slotProps={{ htmlInput: { 'aria-label': 'Search users' }, input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }}
          />
          <span className="admin-table-toolbar__count">{filtered.length} {filtered.length === 1 ? 'user' : 'users'}</span>
        </div>
        <AdminUserFilters users={users} role={roleFilter} status={statusFilter} provider={providerFilter} hasSearch={!!userSearch}
          onRoleChange={setRoleFilter} onStatusChange={setStatusFilter} onProviderChange={setProviderFilter}
          onClear={() => { setRoleFilter(''); setStatusFilter(''); setProviderFilter(''); onSearchChange(''); }} />
        <DataGrid rows={filtered} columns={columns} getRowId={(row) => row.id}
          initialState={{ pagination: { paginationModel: { pageSize: 10, page: 0 } } }}
          pageSizeOptions={[10, 25, 50]} disableRowSelectionOnClick autoHeight
          slots={{ noRowsOverlay: () => <AdminEmptyState title={users.length ? 'No matching users' : 'No users yet'} description={users.length ? 'Try a different search or clear the filters.' : 'Create a user or service account to get started.'} /> }}
        />
      </Paper>
      <AdminSectionCard title="Pending Recovery Approvals" description="Review account recovery requests that require administrator approval."
        actions={<Button variant="outlined" onClick={() => void loadPendingRecoveryApprovals()} disabled={loadingRecoveryApprovals || recoveryApprovalsPasskeyVerificationInProgress}>
          {loadingRecoveryApprovals ? 'Refreshing...' : 'Refresh'}
        </Button>}
      >
        <div className="admin-table-card" style={{ border: 0, boxShadow: 'none', borderRadius: '0 0 12px 12px' }}>
          <RecoveryApprovalsAlert error={recoveryApprovalsError} requiresPasskey={recoveryApprovalsRequirePasskey}
            hasPasskeys={currentAdminHasPasskeys} verifying={recoveryApprovalsPasskeyVerificationInProgress} loading={loadingRecoveryApprovals}
            onVerify={() => void handleVerifyRecoveryApprovalsWithPasskey()} onRetry={() => void loadPendingRecoveryApprovals()} />
          <DataGrid
            loading={loadingRecoveryApprovals}
            rows={pendingRecoveryApprovals}
            columns={recoveryColumns}
            getRowId={(row) => row.requestId}
            autoHeight
            pageSizeOptions={[5, 10, 25]}
            initialState={{
              pagination: { paginationModel: { pageSize: 5, page: 0 } },
            }}
            disableRowSelectionOnClick
            slots={{ noRowsOverlay: () => <AdminEmptyState title={recoveryApprovalsRequirePasskey ? 'Verification required' : recoveryApprovalsLoaded ? 'No pending requests' : 'Recovery requests unavailable'} description={recoveryApprovalsRequirePasskey ? 'Verify your session to view recovery requests.' : recoveryApprovalsLoaded ? 'Recovery requests awaiting approval will appear here.' : 'Retry loading recovery requests above.'} /> }}
            sx={{ border: 0 }}
          />
        </div>
      </AdminSectionCard>

      {/* Create User Dialog */}
      <Dialog open={createOpen} onClose={() => { if (!creating) setCreateOpen(false); }} fullWidth maxWidth="sm">
        <DialogTitle>Create User</DialogTitle>
        <DialogContent dividers sx={{ px: 3, py: 2 }}>
          <FormControl component="fieldset" fullWidth margin="normal">
            <Typography component="legend" variant="subtitle1" gutterBottom>Account Type</Typography>
            <RadioGroup
              row
              value={newUserProvider}
              onChange={(e) => setNewUserProvider(e.target.value as 'email' | 'service')}
            >
              <FormControlLabel value="email" control={<Radio />} label="User Account" />
              <FormControlLabel value="service" control={<Radio />} label="Service Account" />
            </RadioGroup>
          </FormControl>

          {newUserProvider === 'email' && (
            <TextField
              label="Email"
              type="email"
              autoComplete="email"
              value={newUserEmail}
              onChange={(e) => setNewUserEmail(e.target.value)}
              margin="normal"
              fullWidth
              required
            />
          )}

          <TextField
            label="Name (optional)"
            value={newUserName}
            onChange={(e) => setNewUserName(e.target.value)}
            margin="normal"
            fullWidth
          />
          <FormControl fullWidth margin="normal">
            <InputLabel id="create-user-role-label" shrink>Role</InputLabel>
            <Select
              labelId="create-user-role-label"
              value={newUserRole}
              onChange={(e) => setNewUserRole(e.target.value as any)}
              label="Role"
              notched
            >
              <MenuItem value="user">User</MenuItem>
              <MenuItem value="admin">Admin</MenuItem>
            </Select>
          </FormControl>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={() => setCreateOpen(false)} disabled={creating}>Cancel</Button>
          <Button
            onClick={handleCreateUser}
            disabled={creating || (newUserProvider === 'email' && !newUserEmail.trim())}
            variant="contained"
          >
            {creating ? 'Creating...' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      <UserDetailsDrawer user={selectedUser} apiKeys={apiKeys} keysLoading={keysLoading} keysAvailable={keysAvailable} keysError={keysError}
        onRetryKeys={onRetryKeys} onClose={() => setSelectedUserId(null)} onOpenCredentials={() => { setSelectedUserId(null); onOpenCredentials(); }} />
      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={closeActionsMenu}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <MenuItem onClick={() => { setSelectedUserId(menuUser?.id ?? null); closeActionsMenu(); }}><VisibilityOutlinedIcon fontSize="small" sx={{ mr: 1 }} />View details</MenuItem>
        <MenuItem
          onClick={() => {
            setDeleteError(null);
            setUserPendingDeletion(menuUser);
            closeActionsMenu();
          }}
        >
          <DeleteIcon fontSize="small" sx={{ mr: 1 }} />
          Delete
        </MenuItem>
      </Menu>
      <UserDeletionConfirmation user={userPendingDeletion} busy={deleting} error={deleteError}
        onCancel={() => setUserPendingDeletion(null)} onConfirm={userId => void deleteUser(userId)} />

      <Dialog open={rejectDialogOpen} onClose={closeRejectDialog} fullWidth maxWidth="sm">
        <DialogTitle>Reject Recovery Request</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Rejecting the request for {rejectRequestEmail || 'this account'} requires the same admin approval assurance. A reason is optional but improves auditability and user feedback.
          </Typography>
          <TextField
            fullWidth
            multiline
            minRows={3}
            maxRows={6}
            label="Reason (optional)"
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 300 } }}
            placeholder="Examples: identity mismatch, conflicting ownership evidence, policy review failed"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeRejectDialog} disabled={rejectSubmitting}>Cancel</Button>
          <Button color="error" variant="contained" onClick={() => void submitRejectDialog()} disabled={rejectSubmitting}>
            {rejectSubmitting ? 'Rejecting...' : 'Reject Request'}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default UsersSection;
