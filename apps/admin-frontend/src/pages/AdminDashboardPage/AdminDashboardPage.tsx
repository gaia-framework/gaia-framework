import React, { Suspense, lazy, useCallback, useState } from 'react';
import { useServices } from '../../hooks/useServices';
import {
  Box,
  Drawer,
  List,
  ListItemButton,
  ListItemText,
  ListItemIcon,
  Toolbar,
  AppBar,
  CircularProgress,
  IconButton,
  Tooltip,
  useMediaQuery,
  Alert,
  Button,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import MenuIcon from '@mui/icons-material/Menu';
import KeyOutlinedIcon from '@mui/icons-material/KeyOutlined';
import PersonAddAltOutlinedIcon from '@mui/icons-material/PersonAddAltOutlined';
import PeopleOutlineIcon from '@mui/icons-material/GroupOutlined';
import ShieldOutlinedIcon from '@mui/icons-material/ShieldOutlined';
import CodeOutlinedIcon from '@mui/icons-material/CodeOutlined';
import AccountCircleOutlinedIcon from '@mui/icons-material/AccountCircleOutlined';
import Brightness4Icon from '@mui/icons-material/Brightness4';
import Brightness7Icon from '@mui/icons-material/Brightness7';
import type { User, ApiKey } from '../../types';
import { useTheme } from '../../hooks/useTheme';
import { useAdminCollection } from '../../hooks/useAdminCollection';
import { useNavigate, useSearchParams } from 'react-router-dom';
import AdminEnvironmentIndicator from '../../components/AdminDashboard/AdminEnvironmentIndicator';
import MonitorHeartOutlinedIcon from '@mui/icons-material/MonitorHeartOutlined';
import AdminAccountMenu from '../../components/AdminDashboard/AdminAccountMenu';
import './AdminDashboardPage.css';

const SystemStatusSection = lazy(() => import('../../components/AdminDashboard/SystemStatusSection'));
const UsersSection = lazy(() => import('../../components/AdminDashboard/UsersSection'));
const ApiKeysSection = lazy(() => import('../../components/AdminDashboard/ApiKeysSection'));
const AllowedUsersSection = lazy(() => import('../../components/AdminDashboard/AllowedUsersSection'));
const SecuritySection = lazy(() => import('../../components/AdminDashboard/SecuritySection'));
const CodeReviewSection = lazy(() => import('../../components/AdminDashboard/CodeReviewSection'));
const AccountSection = lazy(() => import('../../components/AdminDashboard/AccountSection'));

const drawerWidth = 240;

type AdminSection = 'users' | 'apiKeys' | 'allowedUsers' | 'security' | 'codeReview' | 'account' | 'systemStatus';

const SECTION_PATHS: Record<AdminSection, string> = {
  users: '/users',
  apiKeys: '/api-keys',
  allowedUsers: '/allowed-users',
  security: '/security',
  codeReview: '/code-review',
  account: '/account',
  systemStatus: '/system-status',
};

const NAVIGATION_GROUPS = [
  { label: 'Workspace', sections: [
    { id: 'apiKeys', label: 'API Keys', Icon: KeyOutlinedIcon },
    { id: 'allowedUsers', label: 'Allowed Users', Icon: PersonAddAltOutlinedIcon },
    { id: 'users', label: 'Users', Icon: PeopleOutlineIcon },
    { id: 'codeReview', label: 'Code Review', Icon: CodeOutlinedIcon },
    { id: 'systemStatus', label: 'System status', Icon: MonitorHeartOutlinedIcon },
  ] },
  { label: 'Your account', sections: [
    { id: 'account', label: 'My account', Icon: AccountCircleOutlinedIcon },
    { id: 'security', label: 'Security', Icon: ShieldOutlinedIcon },
  ] },
] as const;

const sectionFallback = (
  <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 240 }}>
    <CircularProgress />
  </Box>
);

const AdminDashboardPage: React.FC<{ onLogout: () => void; activeSection: AdminSection }> = ({ onLogout, activeSection }) => {
  const { adminUserService, apiKeyService } = useServices();
  const fetchUsers = useCallback(() => adminUserService.getUsers(), [adminUserService]);
  const fetchApiKeys = useCallback(() => apiKeyService.listAllApiKeys(), [apiKeyService]);
  const users = useAdminCollection<User>(fetchUsers, 'Unable to load users. Please try again.', activeSection !== 'systemStatus');
  const apiKeys = useAdminCollection<ApiKey>(fetchApiKeys, 'Unable to load credentials. Please try again.', activeSection !== 'systemStatus');
  const refreshUsers = users.refresh;
  const refreshApiKeys = apiKeys.refresh;
  const [apiKeySearch, setApiKeySearch] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const needsUsers = activeSection === 'users' || activeSection === 'apiKeys' || activeSection === 'codeReview';

  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const desktop = useMediaQuery('(min-width:900px)');
  const [navigationOpen, setNavigationOpen] = useState(false);

  const navigateToSection = (section: AdminSection) => {
    navigate(SECTION_PATHS[section]);
    setNavigationOpen(false);
  };

  const refreshAdminData = useCallback(async () => {
    await Promise.all([refreshUsers(), refreshApiKeys()]);
  }, [refreshUsers, refreshApiKeys]);

  const handleUserDeleted = (userId: string) => {
    users.setItems((prev) => prev.filter((user) => user.id !== userId));
  };

  return (
    <Box className="admin-dashboard" sx={{ '--admin-sidebar-width': `${drawerWidth}px` }}>
      <a className="admin-skip-link" href="#admin-main" onClick={(event) => { event.preventDefault(); document.getElementById('admin-main')?.focus(); }}>Skip to content</a>
      <AppBar position="fixed" sx={{ zIndex: (muiTheme) => desktop ? muiTheme.zIndex.drawer + 1 : muiTheme.zIndex.appBar }}>
        <Toolbar className="admin-topbar">
          {!desktop && <IconButton aria-label="Open navigation" aria-expanded={navigationOpen} onClick={() => setNavigationOpen(true)}><MenuIcon /></IconButton>}
          <div className="admin-brand">
            <img src={`${import.meta.env.BASE_URL}logo192.png`} width="34" height="34" alt="" />
            <span>GAIA <span className="admin-brand__label">Admin</span></span>
          </div>
          <div className="admin-topbar__context"><AdminEnvironmentIndicator /><span className="admin-topbar__description">Platform administration</span></div>
          <div className="admin-topbar__actions">
            <Tooltip title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}>
              <IconButton aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} onClick={() => toggleTheme(theme === 'dark' ? 'light' : 'dark')}>
                {theme === 'dark' ? <Brightness7Icon fontSize="small" /> : <Brightness4Icon fontSize="small" />}
              </IconButton>
            </Tooltip>
            <AdminAccountMenu onOpenAccount={() => navigateToSection('account')} onOpenSecurity={() => navigateToSection('security')} onLogout={onLogout} />
          </div>
        </Toolbar>
      </AppBar>

      <Drawer
        variant={desktop ? 'permanent' : 'temporary'}
        open={desktop || navigationOpen}
        onClose={() => setNavigationOpen(false)}
        sx={{
          width: desktop ? drawerWidth : 0,
          flexShrink: 0,
          [`& .MuiDrawer-paper`]: {
            width: drawerWidth,
            boxSizing: 'border-box',
            backgroundColor: 'var(--admin-sidebar)',
          },
        }}
      >
        {desktop && <Toolbar />}
        {!desktop && <div className="admin-navigation-close"><IconButton aria-label="Close navigation" onClick={() => setNavigationOpen(false)}><CloseIcon /></IconButton></div>}
        <Box component="nav" aria-label="Admin navigation" className="admin-navigation">
          {NAVIGATION_GROUPS.map(group => <div className="admin-navigation__group" key={group.label}>
          <div className="admin-navigation__label">{group.label}</div>
          <List disablePadding>
            {group.sections.map(({ id, label, Icon }) => (
              <ListItemButton key={id} className="admin-navigation__item" selected={activeSection === id} aria-current={activeSection === id ? 'page' : undefined} onClick={() => navigateToSection(id)}>
                <ListItemIcon sx={{ minWidth: 34, color: 'inherit' }}><Icon fontSize="small" /></ListItemIcon>
                <ListItemText primary={label} slotProps={{ primary: { sx: { fontSize: '0.875rem', fontWeight: activeSection === id ? 600 : 500 } } }} />
              </ListItemButton>
            ))}
          </List>
          </div>)}
        </Box>
        <div className="admin-sidebar-footer"><span>GAIA Framework</span><span>Administration workspace</span></div>
      </Drawer>

      <Box component="main" id="admin-main" tabIndex={-1} className="admin-main">
        <Toolbar />
        {activeSection === 'systemStatus' && <Suspense fallback={sectionFallback}><SystemStatusSection /></Suspense>}
        {activeSection === 'account' && (
          <Suspense fallback={sectionFallback}>
            <AccountSection onOpenSecurity={() => navigateToSection('security')} />
          </Suspense>
        )}
        {needsUsers && users.error && <Alert severity="error" sx={{ mb: 3 }} action={<Button color="inherit" aria-label="Retry loading users" onClick={() => void users.refresh()} disabled={users.loading}>Retry</Button>}>{users.error}</Alert>}
        {activeSection === 'apiKeys' && apiKeys.error && <Alert severity="error" sx={{ mb: 3 }} action={<Button color="inherit" aria-label="Retry loading credentials" onClick={() => void apiKeys.refresh()} disabled={apiKeys.loading}>Retry</Button>}>{apiKeys.error}</Alert>}
        {needsUsers && users.loading && !users.available && <div className="admin-data-loading" role="status"><CircularProgress size={24} />Loading users...</div>}
        {activeSection === 'apiKeys' && apiKeys.loading && !apiKeys.available && <div className="admin-data-loading" role="status"><CircularProgress size={24} />Loading credentials...</div>}
        {activeSection === 'users' && users.available && (
          <Suspense fallback={sectionFallback}>
            <UsersSection
              users={users.items}
              userSearch={userSearch}
              onSearchChange={setUserSearch}
              onUserDeleted={handleUserDeleted}
              onUserCreated={users.refresh}
              onRefresh={users.refresh} refreshing={users.loading}
              apiKeys={apiKeys.items} keysLoading={apiKeys.loading} keysAvailable={apiKeys.available} keysError={apiKeys.error}
              onRetryKeys={apiKeys.refresh} onOpenCredentials={() => navigateToSection('apiKeys')}
            />
          </Suspense>
        )}
        {activeSection === 'apiKeys' && apiKeys.available && (
          <Suspense fallback={sectionFallback}>
            <ApiKeysSection
              apiKeys={apiKeys.items}
              users={users.items}
              apiKeySearch={apiKeySearch}
              onSearchChange={setApiKeySearch}
              onDataChanged={refreshAdminData}
              onOpenSecurity={() => navigate(SECTION_PATHS.security + '?setup=passkey')}
            />
          </Suspense>
        )}
        {activeSection === 'allowedUsers' && (
          <Suspense fallback={sectionFallback}>
            <AllowedUsersSection />
          </Suspense>
        )}
        {activeSection === 'security' && (
          <Suspense fallback={sectionFallback}>
            <SecuritySection
              onLogout={onLogout}
              openPasskeySetup={searchParams.get('setup') === 'passkey'}
              onClosePasskeySetup={() => navigate(SECTION_PATHS.security, { replace: true })}
            />
          </Suspense>
        )}
        {activeSection === 'codeReview' && users.available && (
          <Suspense fallback={sectionFallback}>
            <CodeReviewSection users={users.items} />
          </Suspense>
        )}
      </Box>
    </Box>
  );
};

export default AdminDashboardPage;
