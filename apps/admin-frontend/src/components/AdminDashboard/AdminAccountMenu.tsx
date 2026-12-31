import { useId, useState } from 'react';
import { Avatar, Button, Divider, ListItemIcon, Menu, MenuItem } from '@mui/material';
import AccountCircleOutlinedIcon from '@mui/icons-material/AccountCircleOutlined';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import LogoutIcon from '@mui/icons-material/Logout';
import ShieldOutlinedIcon from '@mui/icons-material/ShieldOutlined';
import { useAuth } from '../../hooks/useAuth';
import { getAdminAccountIdentity } from '../../utils/adminAccount';

interface Props {
  onOpenAccount: () => void;
  onOpenSecurity: () => void;
  onLogout: () => void;
}

export default function AdminAccountMenu({ onOpenAccount, onOpenSecurity, onLogout }: Readonly<Props>) {
  const { currentUser } = useAuth();
  const account = getAdminAccountIdentity(currentUser);
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const id = useId();
  const open = Boolean(anchorEl);
  const choose = (action: () => void) => {
    setAnchorEl(null);
    action();
  };

  return <>
    <Button id={`${id}-button`} className="admin-account-trigger" color="inherit"
      aria-label={`Account menu for ${account.name}, ${account.role}`} aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? `${id}-menu` : undefined} onClick={event => setAnchorEl(event.currentTarget)}>
      <Avatar className="admin-account-trigger__avatar">{currentUser ? account.initials : <AccountCircleOutlinedIcon />}</Avatar>
      <span className="admin-account-trigger__identity"><strong>{account.name}</strong><span>{account.role}</span></span>
      <ExpandMoreIcon className="admin-account-trigger__chevron" fontSize="small" />
    </Button>
    <Menu id={`${id}-menu`} anchorEl={anchorEl} open={open} onClose={() => setAnchorEl(null)}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      slotProps={{ list: { 'aria-labelledby': `${id}-button` }, paper: { className: 'admin-account-menu' } }}>
      <div className="admin-account-menu__identity">
        <span>Signed in as</span><strong>{account.name}</strong>
        <span>{account.email || 'Account email unavailable'}</span>
        <span className="admin-account-menu__role">{account.role}</span>
      </div>
      <Divider />
      <MenuItem onClick={() => choose(onOpenAccount)}><ListItemIcon><AccountCircleOutlinedIcon fontSize="small" /></ListItemIcon>My account</MenuItem>
      <MenuItem onClick={() => choose(onOpenSecurity)}><ListItemIcon><ShieldOutlinedIcon fontSize="small" /></ListItemIcon>Security settings</MenuItem>
      <Divider />
      <MenuItem onClick={() => choose(onLogout)}><ListItemIcon><LogoutIcon fontSize="small" /></ListItemIcon>Sign out</MenuItem>
    </Menu>
  </>;
}
