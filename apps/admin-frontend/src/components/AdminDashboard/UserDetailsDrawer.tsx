import { Alert, Button, CircularProgress, Drawer, IconButton } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import type { ApiKey, User } from '../../types';
import { AdminEmptyState, AdminStatusBadge } from './AdminPresentation';
import { formatAdminDate } from '../../utils/adminDates';
import { providerLabel, userProviders } from '../../utils/adminUsers';
import './AdminOperations.css';

interface UserDetailsDrawerProps {
  user: User | null;
  apiKeys: ApiKey[];
  keysLoading: boolean;
  keysAvailable: boolean;
  keysError: string | null;
  onRetryKeys: () => void;
  onClose: () => void;
  onOpenCredentials: () => void;
}

export default function UserDetailsDrawer({ user, apiKeys, keysLoading, keysAvailable, keysError, onRetryKeys, onClose, onOpenCredentials }: Readonly<UserDetailsDrawerProps>) {
  const keys = user ? apiKeys.filter(key => key.userId === user.id) : [];
  return <Drawer sx={{ zIndex: theme => theme.zIndex.modal }} anchor="right" open={user !== null} onClose={onClose} slotProps={{ paper: {
    className: 'admin-user-drawer', role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'admin-user-details-title',
  } }}>
    <header className="admin-user-drawer__header"><div><span className="admin-eyebrow">User details</span><h2 id="admin-user-details-title">{user?.name || user?.email || 'User account'}</h2></div>
      <IconButton aria-label="Close user details" onClick={onClose}><CloseIcon /></IconButton>
    </header>
    {user && <div className="admin-user-drawer__body">
      <section aria-labelledby="admin-user-account-title"><h3 id="admin-user-account-title">Account information</h3>
        <dl className="admin-detail-list">
          <div><dt>Name</dt><dd>{user.name || 'Not set'}</dd></div>
          <div><dt>Email</dt><dd>{user.email || 'Not set'}</dd></div>
          <div><dt>User ID</dt><dd><code>{user.id}</code></dd></div>
          <div><dt>Role</dt><dd>{user.role || 'user'}</dd></div>
          <div><dt>Status</dt><dd><AdminStatusBadge value={user.status} /></dd></div>
          <div><dt>Account type</dt><dd>{user.type || 'user'}{user.servicePurpose ? ` · ${user.servicePurpose}` : ''}</dd></div>
          <div><dt>Linked providers</dt><dd>{userProviders(user).map(providerLabel).join(', ') || 'None reported'}</dd></div>
          <div><dt>Created</dt><dd>{formatAdminDate(user.createdAt)}</dd></div>
        </dl>
      </section>
      <section aria-labelledby="admin-user-keys-title"><div className="admin-user-drawer__section-heading"><h3 id="admin-user-keys-title">API keys</h3><Button size="small" onClick={onOpenCredentials}>Manage credentials</Button></div>
        <p className="admin-operations-note">Credential metadata only. Secret values are not available here.</p>
        {keysError && <Alert severity="warning" action={<Button color="inherit" disabled={keysLoading} onClick={onRetryKeys}>Retry</Button>}>Credentials could not be refreshed.{keysAvailable ? ' Previously loaded metadata is shown.' : ''}</Alert>}
        {keysLoading && <p role="status"><CircularProgress size={16} /> Loading credentials…</p>}
        {keysAvailable && keys.length > 0 && <ul className="admin-user-key-list">{keys.map(key => <li key={key.id}>
          <div className="admin-user-key-list__heading"><strong>{key.name || 'Unnamed key'}</strong><AdminStatusBadge value={key.revokedAt ? 'revoked' : 'active'} /></div>
          <dl className="admin-detail-list">
            <div><dt>Key ID</dt><dd><code>{key.id}</code></dd></div>
            <div><dt>Authority</dt><dd>{key.authorizationMode}</dd></div>
            <div><dt>Capabilities</dt><dd>{key.capabilities.length ? key.capabilities.join(', ') : 'No scoped capabilities listed'}</dd></div>
            <div><dt>Created</dt><dd>{formatAdminDate(key.createdAt)}</dd></div>
            <div><dt>Last used</dt><dd>{key.lastUsedAt ? formatAdminDate(key.lastUsedAt) : 'Not recorded'}</dd></div>
            {key.revokedAt && <div><dt>Revoked</dt><dd>{formatAdminDate(key.revokedAt)}</dd></div>}
          </dl>
        </li>)}</ul>}
        {!keysLoading && !keysError && keysAvailable && keys.length === 0 && <AdminEmptyState title="No API keys" description="No credentials are associated with this user." />}
      </section>
    </div>}
  </Drawer>;
}
