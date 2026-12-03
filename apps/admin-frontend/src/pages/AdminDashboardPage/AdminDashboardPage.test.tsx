import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ThemeProvider } from '../../contexts/ThemeContext';
import AdminDashboardPage from './AdminDashboardPage';

const { services, onLogout } = vi.hoisted(() => ({
  services: { adminUserService: { getUsers: vi.fn().mockResolvedValue([]) }, apiKeyService: { listAllApiKeys: vi.fn().mockResolvedValue([]) } },
  onLogout: vi.fn(),
}));
vi.mock('../../hooks/useServices', () => ({ useServices: () => services }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: {
  id: 'signed-in-owner', name: 'Preview Owner', email: 'owner@example.test', role: 'owner', status: 'active', identities: [], authenticators: [],
} }) }));
vi.mock('../../components/AdminDashboard/SystemStatusSection', () => ({ default: () => <h1>System status page</h1> }));
vi.mock('../../components/AdminDashboard/UsersSection', () => ({ default: () => <h1>Users page</h1> }));
vi.mock('../../components/AdminDashboard/ApiKeysSection', () => ({ default: () => <h1>Keys page</h1> }));
vi.mock('../../components/AdminDashboard/AllowedUsersSection', () => ({ default: () => <h1>Allowed users page</h1> }));
vi.mock('../../components/AdminDashboard/SecuritySection', () => ({ default: () => <h1>Security page</h1> }));
vi.mock('../../components/AdminDashboard/CodeReviewSection', () => ({ default: ({ users }: { users: { name?: string }[] }) => <><h1>Code review page</h1><output aria-label="Review users">{users.map(user => user.name).join(', ')}</output></> }));
vi.mock('../../components/AdminDashboard/AccountSection', () => ({ default: ({ onOpenSecurity }: { onOpenSecurity: () => void }) => <><h1>My account</h1><button onClick={onOpenSecurity}>Manage security</button></> }));

function Location() { return <output aria-label="Current route">{useLocation().pathname}</output>; }

function renderShell(desktop = true, initialRoute = '/users') {
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation(() => ({ matches: desktop, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  return render(<ThemeProvider><MemoryRouter initialEntries={[initialRoute]}>
    <Routes>
      <Route path="/system-status" element={<AdminDashboardPage activeSection="systemStatus" onLogout={onLogout} />} />
      <Route path="/users" element={<AdminDashboardPage activeSection="users" onLogout={onLogout} />} />
      <Route path="/api-keys" element={<AdminDashboardPage activeSection="apiKeys" onLogout={onLogout} />} />
      <Route path="/allowed-users" element={<AdminDashboardPage activeSection="allowedUsers" onLogout={onLogout} />} />
      <Route path="/security" element={<AdminDashboardPage activeSection="security" onLogout={onLogout} />} />
      <Route path="/code-review" element={<AdminDashboardPage activeSection="codeReview" onLogout={onLogout} />} />
      <Route path="/account" element={<AdminDashboardPage activeSection="account" onLogout={onLogout} />} />
    </Routes><Location />
  </MemoryRouter></ThemeProvider>);
}

describe('Admin shell controls', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
    services.adminUserService.getUsers.mockResolvedValue([]);
    services.apiKeyService.listAllApiKeys.mockResolvedValue([]);
  });
  it('opens system status without requesting user or credential data', async () => {
    renderShell(true, '/system-status');
    expect(await screen.findByRole('heading', { name: 'System status page' })).toBeInTheDocument();
    expect(services.adminUserService.getUsers).not.toHaveBeenCalled();
    expect(services.apiKeyService.listAllApiKeys).not.toHaveBeenCalled();
  });

  it('shows a failed data load and retries before presenting an empty table as real data', async () => {
    services.adminUserService.getUsers.mockRejectedValueOnce(new Error('Preview API unavailable')).mockResolvedValueOnce([]);
    renderShell();
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load users');
    expect(screen.queryByRole('heading', { name: 'Users page' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading users' }));
    expect(await screen.findByRole('heading', { name: 'Users page' })).toBeInTheDocument();
    expect(services.adminUserService.getUsers).toHaveBeenCalledTimes(2);
    expect(services.apiKeyService.listAllApiKeys).toHaveBeenCalledOnce();
  });

  it('keeps users and Code Review usable when credentials fail, then retries credentials alone', async () => {
    services.adminUserService.getUsers.mockResolvedValue([{ id: 'service-1', name: 'Review service' }]);
    services.apiKeyService.listAllApiKeys.mockRejectedValueOnce(new Error('Keys unavailable'));
    renderShell();
    expect(await screen.findByRole('heading', { name: 'Users page' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Code Review' }));
    expect(await screen.findByLabelText('Review users')).toHaveTextContent('Review service');
    fireEvent.click(screen.getByRole('button', { name: 'API Keys' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load credentials');
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading credentials' }));
    expect(await screen.findByRole('heading', { name: 'Keys page' })).toBeInTheDocument();
    expect(services.adminUserService.getUsers).toHaveBeenCalledOnce();
    expect(services.apiKeyService.listAllApiKeys).toHaveBeenCalledTimes(2);
  });

  it('keeps credential rows usable when users fail to load', async () => {
    services.adminUserService.getUsers.mockRejectedValue(new Error('Users unavailable'));
    renderShell(true, '/api-keys');
    expect(await screen.findByRole('heading', { name: 'Keys page' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to load users');
    expect(screen.queryByRole('button', { name: 'Retry loading credentials' })).not.toBeInTheDocument();
  });

  it('does not wait for credential loading before showing users', async () => {
    services.apiKeyService.listAllApiKeys.mockReturnValue(new Promise(() => {}));
    renderShell();
    expect(await screen.findByRole('heading', { name: 'Users page' })).toBeInTheDocument();
    expect(screen.queryByText('Loading credentials...')).not.toBeInTheDocument();
  });
  it('groups workspace and personal routes and preserves active-page markers', async () => {
    renderShell();
    await screen.findByRole('heading', { name: 'Users page' });
    const navigation = screen.getByRole('navigation', { name: 'Admin navigation' });
    expect(within(navigation).getAllByRole('button').map(button => button.textContent)).toEqual(['API Keys', 'Allowed Users', 'Users', 'Code Review', 'System status', 'My account', 'Security']);
    for (const [name, path] of [['API Keys', '/api-keys'], ['Allowed Users', '/allowed-users'], ['Security', '/security'], ['Code Review', '/code-review'], ['Users', '/users'], ['My account', '/account']]) {
      fireEvent.click(screen.getByRole('button', { name }));
      await waitFor(() => expect(screen.getByLabelText('Current route')).toHaveTextContent(path));
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-current', 'page');
    }
  });

  it('shows the current identity in the topbar and opens My account independently of admin collection failures', async () => {
    services.adminUserService.getUsers.mockRejectedValue(new Error('Users unavailable'));
    services.apiKeyService.listAllApiKeys.mockRejectedValue(new Error('Keys unavailable'));
    renderShell();
    const topbar = screen.getByRole('banner');
    expect(within(topbar).getByText('Preview Owner')).toBeInTheDocument();
    expect(within(topbar).getByText('Owner')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Account menu for Preview Owner, Owner' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByText('owner@example.test')).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'My account' }));
    expect(await screen.findByRole('heading', { name: 'My account' })).toBeInTheDocument();
    expect(screen.getByLabelText('Current route')).toHaveTextContent('/account');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Manage security' }));
    expect(await screen.findByRole('heading', { name: 'Security page' })).toBeInTheDocument();
    expect(screen.getByLabelText('Current route')).toHaveTextContent('/security');
  });

  it('keeps skip navigation on the current route and moves keyboard focus to content', async () => {
    renderShell();
    await screen.findByRole('heading', { name: 'Users page' });
    fireEvent.click(screen.getByRole('link', { name: 'Skip to content' }));
    expect(screen.getByRole('main')).toHaveFocus();
    expect(screen.getByLabelText('Current route')).toHaveTextContent('/users');
  });

  it('closes the mobile drawer after navigation and keeps the theme and logout controls available', async () => {
    renderShell(false);
    await screen.findByRole('heading', { name: 'Users page' });
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Security' }));
    await screen.findByRole('heading', { name: 'Security page' });
    await waitFor(() => expect(screen.queryByRole('navigation')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Switch to light theme' }));
    expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Account menu for Preview Owner, Owner' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(onLogout).toHaveBeenCalledOnce();
  });
});
