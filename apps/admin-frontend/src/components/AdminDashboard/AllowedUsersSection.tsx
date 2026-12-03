import { AdminPageHeader, AdminCellValue, AdminEmptyState } from './AdminPresentation';
import AddIcon from '@mui/icons-material/Add';
import React, { useState, useCallback } from 'react';
import {
  Paper, TextField, Button, Dialog,
  DialogTitle, DialogContent, DialogActions, Alert
} from '@mui/material';
import { DataGrid, type GridColDef } from '@mui/x-data-grid';
import { toast } from 'react-toastify';
import { useServices } from '../../hooks/useServices';
import AdminConfirmationDialog from './AdminConfirmationDialog';
import { useAdminCollection } from '../../hooks/useAdminCollection';
import { useAuth } from '../../hooks/useAuth';
import { runAdminMutationWithPasskey } from '../../utils/adminPasskeyVerification';

interface AllowedUser {
  id: string;
  email: string;
  addedBy?: string;
  addedAt?: string;
}

const AllowedUsersSection: React.FC = () => {
  const { adminUserService, authService } = useServices();
  const { accessToken } = useAuth();
  const fetchItems = useCallback(() => adminUserService.getAllowedUsers(), [adminUserService]);
  const { items: allowedUsers, loading: listLoading, error: loadError, refresh: fetchAllowedUsers } = useAdminCollection<AllowedUser>(fetchItems, 'Unable to load the allowlist. Please try again.');
  const [newEmail, setNewEmail] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [removingEmail, setRemovingEmail] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const handleAdd = async () => {
    try {
      setLoading(true);
      const email = newEmail.trim();
      await runAdminMutationWithPasskey(authService, 'admin_allowlist_write', token => token
        ? adminUserService.addAllowedUser(email, token)
        : adminUserService.addAllowedUser(email), accessToken || undefined);
      toast.success('User allowed');
      setDialogOpen(false);
      setNewEmail('');
      void fetchAllowedUsers();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to allow user');
    } finally {
      setLoading(false);
    }
  };

  const handleRemove = async (email: string) => {
    try {
      setRemoving(true);
      setRemoveError(null);
      await runAdminMutationWithPasskey(authService, 'admin_allowlist_write', token => token
        ? adminUserService.removeAllowedUser(email, token)
        : adminUserService.removeAllowedUser(email), accessToken || undefined);
      toast.success('User removed from allowlist');
      setRemovingEmail(null);
      void fetchAllowedUsers();
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : 'Could not remove this email. Please try again.');
    } finally {
      setRemoving(false);
    }
  };

  const columns: GridColDef[] = [
    { field: 'email', headerName: 'Email', flex: 2, minWidth: 240, renderCell: params => <AdminCellValue value={params.value} hasFocus={params.hasFocus} /> },
    { field: 'addedBy', headerName: 'Added By', flex: 1, minWidth: 230, renderCell: params => <AdminCellValue value={params.value} mono hasFocus={params.hasFocus} /> },
    {
      field: 'addedAt',
      headerName: 'Added At',
      flex: 1,
      minWidth: 200,
      valueGetter: (_, row) => {
        const date = row.addedAt ? new Date(row.addedAt) : null;
        return date && Number.isFinite(date.getTime()) ? date.toLocaleString() : '—';
      }
    },
    {
      field: 'actions',
      headerName: 'Actions',
      width: 130,
      renderCell: (params) => (
        <Button color="error" size="small" tabIndex={params.hasFocus ? 0 : -1} onClick={() => { setRemoveError(null); setRemovingEmail(params.row.email); }}>
          Remove
        </Button>
      )
    }
  ];

  return (
    <>
      <AdminPageHeader title="Allowed Users" description="Manage the email addresses allowed to access your platform."
        count={`${allowedUsers.length} allowed`}
        actions={<Button variant="contained" startIcon={<AddIcon />} onClick={() => setDialogOpen(true)}>Add User</Button>}
      />
      <p className="admin-table-hint">Scroll horizontally to see all columns and actions.</p>
      {loadError && <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" onClick={() => void fetchAllowedUsers()}>Retry</Button>}>{loadError}</Alert>}
      <Paper className="admin-table-card" elevation={0}>
        <DataGrid
          disableRowSelectionOnClick
          rows={allowedUsers}
          loading={listLoading}
          columns={columns}
          getRowId={(row) => row.id}
          autoHeight
          slots={{ noRowsOverlay: () => <AdminEmptyState title={loadError ? 'Allowlist unavailable' : 'No allowed users'} description={loadError ? 'Retry loading the allowlist above.' : 'Add an email address to the allowlist.'} /> }}
          pageSizeOptions={[10, 25]}
          initialState={{ pagination: { paginationModel: { pageSize: 10, page: 0 } } }}
        />
      </Paper>
      <Dialog open={dialogOpen} onClose={() => { if (!loading) setDialogOpen(false); }} fullWidth maxWidth="sm">
        <DialogTitle>Add Allowed User</DialogTitle>
        <DialogContent dividers>
          <TextField
            label="Email"
            type="email"
            autoComplete="email"
            required
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            fullWidth
            autoFocus
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)} disabled={loading}>Cancel</Button>
          <Button onClick={handleAdd} disabled={loading || !newEmail.trim()} variant="contained">
            {loading ? 'Adding...' : 'Add'}
          </Button>
        </DialogActions>
      </Dialog>
      <AdminConfirmationDialog open={removingEmail !== null} title="Remove allowed user" confirmLabel="Remove from allowlist"
        busy={removing} error={removeError} onCancel={() => setRemovingEmail(null)}
        onConfirm={() => { if (removingEmail) void handleRemove(removingEmail); }}>
        Remove <strong>{removingEmail}</strong> from the allowlist? This changes whether this address is allowed to access the platform.
      </AdminConfirmationDialog>
    </>
  );
};

export default AllowedUsersSection;
