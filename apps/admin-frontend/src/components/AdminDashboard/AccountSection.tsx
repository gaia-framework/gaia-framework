import { Alert, Button, IconButton, Tooltip } from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import ShieldOutlinedIcon from '@mui/icons-material/ShieldOutlined';
import { SignedInAccountSummary } from '@gaia-framework/auth-ui';
import { useAuth } from '../../hooks/useAuth';
import { getAdminAccountIdentity } from '../../utils/adminAccount';
import { copyTextToClipboard } from '../../utils/clipboard';
import { AdminPageHeader, AdminSectionCard, AdminStatusBadge } from './AdminPresentation';
import './AccountSection.css';

export default function AccountSection({ onOpenSecurity }: Readonly<{ onOpenSecurity: () => void }>) {
  const { currentUser } = useAuth();
  const account = getAdminAccountIdentity(currentUser);

  return <div className="admin-account-page">
    <AdminPageHeader title="My account" description="Your signed-in GAIA account and administrator access." />
    {!currentUser ? <Alert severity="warning">Your account details are unavailable. Refresh this page to try again.</Alert> : <>
      <div className="admin-account-overview">
        <SignedInAccountSummary name={currentUser.name} email={currentUser.email} className="admin-account-summary" />
        <div className="admin-account-overview__badges"><span className="admin-count">{account.role}</span><AdminStatusBadge value={currentUser.status} /></div>
      </div>
      <div className="admin-account-grid">
        <AdminSectionCard title="Account details" description="The account you are using in this Admin session.">
          <dl className="admin-account-details">
            <div><dt>Name</dt><dd>{currentUser.name?.trim() || 'Name not set'}</dd></div>
            <div><dt>Account email</dt><dd>{account.email || 'Email unavailable'}</dd></div>
            <div><dt>Role</dt><dd>{account.role}</dd></div>
            <div><dt>User ID</dt><dd className="admin-account-details__id"><code>{currentUser.id}</code>
              <Tooltip title="Copy user ID"><IconButton size="small" aria-label="Copy your user ID" onClick={() => void copyTextToClipboard(currentUser.id, 'User ID copied!')}><ContentCopyIcon fontSize="small" /></IconButton></Tooltip>
            </dd></div>
          </dl>
        </AdminSectionCard>
        <AdminSectionCard title="Security and sign-in" description="Keep access to your account secure.">
          <div className="admin-account-security">
            <p>Manage your account email, passkeys, authenticator app, linked sign-in methods, and active sessions.</p>
            <Button variant="outlined" startIcon={<ShieldOutlinedIcon />} onClick={onOpenSecurity}>Manage security</Button>
          </div>
        </AdminSectionCard>
      </div>
    </>}
  </div>;
}
