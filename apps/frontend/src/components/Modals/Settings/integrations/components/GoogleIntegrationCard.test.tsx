import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { BrowserRouter, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleIntegrationAccount } from '@gaia-framework/core-sdk';
import type { IntegrationsService } from '../../../../../services/IntegrationsService';
import GoogleIntegrationCard from './GoogleIntegrationCard';
import IntegrationsSettings from '../IntegrationsSettings';
import SettingsController from '../../SettingsController';
import { googleTransactionKey, useGoogleIntegrations } from './useGoogleIntegrations';

function mockService() {
  return {
    getAvailableIntegrations: vi.fn<IntegrationsService['getAvailableIntegrations']>().mockResolvedValue([]),
    getGithubAppInstallations: vi.fn<IntegrationsService['getGithubAppInstallations']>(),
    linkGithubAppInstallationById: vi.fn<IntegrationsService['linkGithubAppInstallationById']>(),
    getConnectedIntegrations: vi.fn<IntegrationsService['getConnectedIntegrations']>().mockResolvedValue([]),
    listMicrosoftAccounts: vi.fn<IntegrationsService['listMicrosoftAccounts']>().mockResolvedValue({ accounts: [], defaults: {} }),
    getMicrosoftTransaction: vi.fn<IntegrationsService['getMicrosoftTransaction']>(),
    startMicrosoftConnection: vi.fn<IntegrationsService['startMicrosoftConnection']>(),
    setMicrosoftCapabilities: vi.fn<IntegrationsService['setMicrosoftCapabilities']>(),
    setMicrosoftDefault: vi.fn<IntegrationsService['setMicrosoftDefault']>().mockResolvedValue(undefined),
    disconnectMicrosoftAccount: vi.fn<IntegrationsService['disconnectMicrosoftAccount']>().mockResolvedValue(undefined),
    listIntegrationCalendars: vi.fn<IntegrationsService['listIntegrationCalendars']>().mockResolvedValue({ calendars: [] }),
    setPreferredIntegrationCalendar: vi.fn<IntegrationsService['setPreferredIntegrationCalendar']>().mockResolvedValue(undefined),
    listGoogleAccounts: vi.fn<IntegrationsService['listGoogleAccounts']>().mockResolvedValue({ accounts: [], defaults: {} }),
    getGoogleTransaction: vi.fn<IntegrationsService['getGoogleTransaction']>(),
    startGoogleConnection: vi.fn<IntegrationsService['startGoogleConnection']>(),
    setGoogleCapabilities: vi.fn<IntegrationsService['setGoogleCapabilities']>(),
    setGoogleDefault: vi.fn<IntegrationsService['setGoogleDefault']>().mockResolvedValue(undefined),
    disconnectGoogleAccount: vi.fn<IntegrationsService['disconnectGoogleAccount']>().mockResolvedValue(undefined),
  };
}

let service = mockService();
vi.mock('react-toastify', () => ({ toast: { success: vi.fn() } }));
vi.mock('../../../../../hooks/useServices', () => ({ useServices: () => ({ integrationsService: service }) }));
vi.mock('../../../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

function account(overrides: Partial<GoogleIntegrationAccount> = {}): GoogleIntegrationAccount {
  return {
    provider: 'google', providerAccountId: 'one', providerAccountUsername: 'one@example.test',
    enabledCapabilities: ['gmail.read', 'gmail.send'], grantedCapabilities: ['gmail.read'],
    missingCapabilities: ['gmail.send'], reconnectRequired: false, status: 'connected', isDefaultFor: [],
    ...overrides,
  };
}

function callback(query = 'integrationTxnId=txn&integrationProvider=google&integrationStatus=connected') {
  sessionStorage.setItem(googleTransactionKey, 'txn');
  window.history.replaceState({}, '', `/?${query}#settings/integrations`);
}

beforeEach(() => {
  service = mockService();
  vi.mocked(toast.success).mockClear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/#settings/integrations');
});

describe('Google consent lifecycle', () => {
  it.each([
    'integrationTxnId=other&integrationProvider=google',
    'integrationTxnId=txn&integrationTxnId=txn&integrationProvider=google',
    'integrationTxnId=txn&integrationProvider=github',
    'integrationTxnId=..%2Funsafe&integrationProvider=google',
  ])('rejects an uncorrelated callback and still reloads accounts: %s', async query => {
    callback(query);
    const { result } = renderHook(() => useGoogleIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(service.getGoogleTransaction).not.toHaveBeenCalled();
    expect(service.listGoogleAccounts).toHaveBeenCalledOnce();
    expect(result.current.error).toContain('could not be verified');
    expect(window.location.search).toBe('');
  });

  it('verifies the exact transaction and canonical account in Strict Mode before reporting partial consent', async () => {
    callback();
    service.getGoogleTransaction.mockResolvedValue({ txnId: 'txn', provider: 'google', status: 'connected', providerAccountId: 'one' });
    service.listGoogleAccounts.mockResolvedValue({ accounts: [account()], defaults: { gmail: 'one' } });
    const { result } = renderHook(() => useGoogleIntegrations(service), { wrapper: StrictMode });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(service.getGoogleTransaction).toHaveBeenCalledWith('txn');
    expect(toast.success).not.toHaveBeenCalled();
    expect(result.current.notice).toBeUndefined();
    expect(result.current.accounts[0].grantedCapabilities).toEqual(['gmail.read']);
    expect(result.current.accounts[0].missingCapabilities).toEqual(['gmail.send']);
    expect(sessionStorage.getItem(googleTransactionKey)).toBeNull();
  });

  it('does not accept a connected transaction whose canonical account is absent', async () => {
    callback();
    service.getGoogleTransaction.mockResolvedValue({ txnId: 'txn', provider: 'google', status: 'connected', providerAccountId: 'missing' });
    const { result } = renderHook(() => useGoogleIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.notice).toBeUndefined();
    expect(result.current.error).toContain('could not be verified');
    expect(sessionStorage.getItem(googleTransactionKey)).toBe('txn');
  });

  it('does not accept mismatched canonical transaction IDs', async () => {
    callback();
    service.getGoogleTransaction.mockResolvedValue({ txnId: 'other', provider: 'google', status: 'connected', providerAccountId: 'one' });
    const { result } = renderHook(() => useGoogleIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.notice).toBeUndefined();
    expect(result.current.error).toContain('could not be verified');
    expect(service.listGoogleAccounts).toHaveBeenCalledOnce();
  });

  it('retains a pending transaction despite the callback success hint', async () => {
    callback();
    service.getGoogleTransaction.mockResolvedValue({ txnId: 'txn', provider: 'google', status: 'pending' });
    const { result } = renderHook(() => useGoogleIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.notice).toContain('still pending');
    expect(sessionStorage.getItem(googleTransactionKey)).toBe('txn');
  });

  it('reports canonical consent failure and retains the reloaded existing account', async () => {
    callback();
    service.getGoogleTransaction.mockResolvedValue({ txnId: 'txn', provider: 'google', status: 'failed' });
    service.listGoogleAccounts.mockResolvedValue({ accounts: [account()], defaults: {} });
    const { result } = renderHook(() => useGoogleIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.notice).toContain('was not completed');
    expect(result.current.accounts).toHaveLength(1);
    expect(sessionStorage.getItem(googleTransactionKey)).toBeNull();
  });

  it('preserves other provider callback fields without a Google transaction', async () => {
    window.history.replaceState({}, '', '/?integrationProvider=github&integrationStatus=success#settings/integrations');
    const { result } = renderHook(() => useGoogleIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(window.location.search).toContain('integrationProvider=github');
    expect(service.getGoogleTransaction).not.toHaveBeenCalled();
  });

  it('stores the new transaction before opening the consent URL with only selected permissions', async () => {
    const navigate = vi.fn(() => expect(sessionStorage.getItem(googleTransactionKey)).toBe('new-txn'));
    service.startGoogleConnection.mockResolvedValue({ txnId: 'new-txn', url: 'https://accounts.google.com/authorize' });
    const { result } = renderHook(() => useGoogleIntegrations(service, navigate));

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.connect(['drive.read']));

    expect(service.startGoogleConnection).toHaveBeenCalledWith({
      capabilities: ['drive.read'],
      providerAccountId: undefined,
      redirectUri: `${window.location.origin}/#settings/integrations`,
    });
    expect(navigate).toHaveBeenCalledWith('https://accounts.google.com/authorize');
  });

  it('versions the removal of the last Desk permission before reconnecting', async () => {
    const connected = account({ enabledCapabilities: ['contacts.read', 'gmail.read'] });
    service.listGoogleAccounts.mockResolvedValue({ accounts: [connected], defaults: {} });
    service.startGoogleConnection.mockResolvedValue({ txnId: 'new-txn', url: 'https://accounts.google.com/authorize' });
    const { result } = renderHook(() => useGoogleIntegrations(service, vi.fn()));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(() => result.current.connect(['gmail.read'], connected.providerAccountId));
    expect(service.setGoogleCapabilities).toHaveBeenCalledWith(connected.providerAccountId, ['gmail.read'], 2);
  });

  it('persists capability removals before requesting additional consent for an existing account', async () => {
    const navigate = vi.fn();
    const selected = ['gmail.read', 'drive.read'] as const;
    service.listGoogleAccounts.mockResolvedValue({ accounts: [account()], defaults: {} });
    service.startGoogleConnection.mockImplementation(async () => {
      expect(service.setGoogleCapabilities).toHaveBeenCalledWith('one', [...selected]);

      return { txnId: 'new-txn', url: 'https://accounts.google.com/authorize' };
    });
    const { result } = renderHook(() => useGoogleIntegrations(service, navigate));

    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(() => result.current.connect([...selected], 'one'));

    expect(service.startGoogleConnection).toHaveBeenCalledWith({
      capabilities: [...selected],
      providerAccountId: 'one',
      redirectUri: `${window.location.origin}/#settings/integrations`,
    });
    expect(navigate).toHaveBeenCalledWith('https://accounts.google.com/authorize');
  });

  it('does not start consent when an existing account permission update fails', async () => {
    const navigate = vi.fn();
    service.listGoogleAccounts.mockResolvedValue({ accounts: [account()], defaults: {} });
    service.setGoogleCapabilities.mockRejectedValue(new Error('update failed'));
    const { result } = renderHook(() => useGoogleIntegrations(service, navigate));

    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(() => result.current.connect(['gmail.read', 'drive.read'], 'one'));

    expect(service.startGoogleConnection).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(googleTransactionKey)).toBeNull();
    expect(result.current.error).toContain('could not be updated');
  });

  it('reconciles separate service defaults from the canonical defaults map', async () => {
    service.listGoogleAccounts.mockResolvedValue({ accounts: [account(), account({ providerAccountId: 'two' })], defaults: { gmail: 'one', drive: 'two' } });
    const { result } = renderHook(() => useGoogleIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.setDefault('drive', 'one'));

    expect(service.setGoogleDefault).toHaveBeenCalledWith('drive', 'one');
    expect(result.current.accounts.map(item => item.isDefaultFor)).toEqual([['gmail'], ['drive']]);
  });

  it('refreshes a failed disconnect and exposes pending revocation with retry available', async () => {
    service.listGoogleAccounts.mockResolvedValueOnce({ accounts: [account()], defaults: {} })
      .mockResolvedValue({ accounts: [account({ revocationPending: true })], defaults: {} });
    service.disconnectGoogleAccount.mockRejectedValueOnce(new Error('provider unavailable'));
    const { result } = renderHook(() => useGoogleIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.disconnect('one'));

    expect(result.current.accounts[0].revocationPending).toBe(true);
    expect(result.current.error).toContain('Check its status');

    await act(async () => {
      await result.current.connect(['gmail.read'], 'one');
      await result.current.save('one', []);
      await result.current.setDefault('gmail', 'one');
      await result.current.disconnect('one');
    });

    expect(service.startGoogleConnection).not.toHaveBeenCalled();
    expect(service.setGoogleCapabilities).not.toHaveBeenCalled();
    expect(service.setGoogleDefault).not.toHaveBeenCalled();
    expect(service.disconnectGoogleAccount).toHaveBeenCalledTimes(2);
  });

  it('reports a failed account refresh after an operation failure without claiming success', async () => {
    service.listGoogleAccounts.mockResolvedValueOnce({ accounts: [account()], defaults: {} })
      .mockRejectedValue(new Error('accounts unavailable'));
    service.disconnectGoogleAccount.mockRejectedValue(new Error('provider unavailable'));
    const { result } = renderHook(() => useGoogleIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.disconnect('one'));

    expect(result.current.error).toContain('Reload before trying again');
    expect(result.current.notice).toBeUndefined();
    expect(result.current.busy).toBe(false);
    expect(result.current.unverifiedAccountIds).toEqual(['one']);

    await act(async () => {
      await result.current.connect(['gmail.read'], 'one');
      await result.current.save('one', []);
      await result.current.setDefault('gmail', 'one');
    });

    expect(service.startGoogleConnection).not.toHaveBeenCalled();
    expect(service.setGoogleCapabilities).not.toHaveBeenCalled();
    expect(service.setGoogleDefault).not.toHaveBeenCalled();
  });
});

describe('Google callback router state', () => {
  it('cleans up the callback URL and confirms success once without leaving a banner on either page', async () => {
    callback();
    service.getAvailableIntegrations.mockResolvedValue([{ provider: 'google', enabled: true }]);
    const connected = account({ grantedCapabilities: ['gmail.read', 'gmail.send'], missingCapabilities: [] });
    service.listGoogleAccounts.mockResolvedValue({ accounts: [connected], defaults: {} });
    service.getGoogleTransaction.mockResolvedValue({
      txnId: 'txn', provider: 'google', status: 'connected', providerAccountId: 'one',
    });

    function LocationProbe() {
      const location = useLocation();

      return <output data-testid="integration-router-search">{location.search || 'empty'}</output>;
    }

    render(<BrowserRouter><SettingsController /><Routes><Route path="/integrations/:provider?" element={<IntegrationsSettings />} /><Route path="/" element={null} /></Routes><LocationProbe /></BrowserRouter>);

    await screen.findByLabelText('Google account one@example.test');
    expect(toast.success).toHaveBeenCalledWith('Google connection updated.', { autoClose: 3000 });
    expect(screen.queryByText(/Google connection updated/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('integration-router-search')).toHaveTextContent('empty'));

    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe('/integrations/google');
    expect(window.location.hash).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Back to integrations' }));
    const summary = await screen.findByLabelText('Google integration summary');
    expect(within(summary).queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(within(summary).getByRole('button', { name: 'Manage Google' }));
    await screen.findByLabelText('Google account one@example.test');
    expect(screen.queryByText(/Google connection updated/)).not.toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledOnce();
    expect(service.getGoogleTransaction).toHaveBeenCalledOnce();
  });
});

describe('Google account controls', () => {
  it.each(['disabled', 'omitted'])('retains account management when the provider is %s', async availability => {
    service.listGoogleAccounts.mockResolvedValue({ accounts: [account()], defaults: {} });

    if (availability === 'disabled')
      service.getAvailableIntegrations.mockResolvedValue([{ provider: 'google', enabled: false }]);

    render(<MemoryRouter><IntegrationsSettings /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Manage Google' }));

    const card = await screen.findByLabelText('Google account one@example.test');

    expect(within(card).getByRole('button', { name: 'Continue to Google' })).toBeDisabled();
    expect(within(card).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
    expect(within(card).getByRole('button', { name: 'Use for Gmail' })).toBeDisabled();
    expect(within(card).getByRole('button', { name: 'Use for Drive' })).toBeDisabled();
    within(card).getAllByRole('checkbox').forEach(checkbox => expect(checkbox).toBeDisabled());

    expect(document.querySelector<HTMLInputElement>('#new-google-gmail\\.send')).toBeDisabled();
    fireEvent.click(within(card).getByRole('button', { name: 'Disconnect' }));

    expect(await screen.findByRole('dialog', { name: 'Disconnect Google account?' }))
      .toHaveAccessibleDescription(/one@example.test.*Google revocation/);

    expect(service.disconnectGoogleAccount).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect account' }));
    await waitFor(() => expect(service.disconnectGoogleAccount).toHaveBeenCalledWith('one'));
  });

  it('shows partial grants and requires additional consent while new account permissions start unchecked', async () => {
    service.listGoogleAccounts.mockResolvedValue({ accounts: [account()], defaults: { gmail: 'one' } });
    render(<GoogleIntegrationCard />);

    const card = await screen.findByLabelText('Google account one@example.test');

    expect(within(card).getByText(/Additional Google permission is needed/)).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Continue to Google' })).toBeEnabled();
    expect(within(card).getByText('Default for Gmail')).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Use for Gmail' })).not.toBeInTheDocument();
    expect(document.querySelector<HTMLInputElement>('#new-google-gmail\\.send')?.checked).toBe(false);
  });

  it('keeps permission edits local until save and separates them from new-account consent', async () => {
    const user = userEvent.setup();
    service.listGoogleAccounts.mockResolvedValue({
      accounts: [account({
        enabledCapabilities: ['gmail.read', 'drive.read'],
        grantedCapabilities: ['gmail.read', 'gmail.send', 'drive.read'],
        missingCapabilities: []
      })],
      defaults: { gmail: 'one' },
    });
    render(<GoogleIntegrationCard />);

    const card = await screen.findByLabelText('Google account one@example.test');

    const save = within(card).getByRole('button', { name: 'Save permissions' });
    const send = within(card).getByRole('checkbox', { name: 'Send Gmail' });
    const newSend = document.getElementById('new-google-gmail.send') as HTMLInputElement;

    expect(save).toBeDisabled();
    expect(within(card).getByRole('button', { name: 'Use for Drive' })).toBeEnabled();
    expect(send).toHaveAccessibleDescription(/Send email after confirmation Permission granted by Google/);
    expect(newSend.checked).toBe(false);

    await user.click(send);

    expect(save).toBeEnabled();
    expect(within(card).getByRole('button', { name: 'Use for Drive' })).toBeDisabled();
    expect(within(card).getByText(/Save or cancel permission changes/)).toBeInTheDocument();
    expect(newSend.checked).toBe(false);
    expect(service.setGoogleCapabilities).not.toHaveBeenCalled();

    await user.click(within(card).getByRole('button', { name: 'Cancel changes' }));

    expect(send).not.toBeChecked();
    expect(save).toBeDisabled();
    expect(within(card).getByRole('button', { name: 'Use for Drive' })).toBeEnabled();
    expect(service.setGoogleCapabilities).not.toHaveBeenCalled();

    await user.click(send);

    await user.click(save);
    await waitFor(() => expect(service.setGoogleCapabilities).toHaveBeenCalledWith('one', ['gmail.read', 'drive.read', 'gmail.send']));

    expect(service.startGoogleConnection).not.toHaveBeenCalled();
  });

  it('reviews the selected reconnecting account without changing its permissions or starting consent', async () => {
    service.listGoogleAccounts.mockResolvedValue({
      accounts: [account({ reconnectRequired: true }), account({ providerAccountId: 'two', providerAccountUsername: 'two@example.test', reconnectRequired: true })],
      defaults: {},
    });
    render(<GoogleIntegrationCard />);
    const second = within(await screen.findByRole('article', { name: 'Google account two@example.test' }));
    const permissions = second.getByRole('group', { name: 'Enabled for GAIA' });
    const checkboxes = within(permissions).getAllByRole('checkbox') as HTMLInputElement[];
    const initial = checkboxes.map(box => box.checked);
    permissions.scrollIntoView = vi.fn();
    const shortcut = second.getByRole('button', { name: 'Review permissions' });
    expect(shortcut).toHaveAttribute('aria-controls', permissions.id);
    shortcut.focus();
    await userEvent.keyboard('{Enter}');

    expect(checkboxes[0]).toHaveFocus();
    expect(permissions.scrollIntoView).toHaveBeenCalledOnce();
    expect(checkboxes.map(box => box.checked)).toEqual(initial);
    expect(service.setGoogleCapabilities).not.toHaveBeenCalled();
    expect(service.startGoogleConnection).not.toHaveBeenCalled();
  });

  it('leaves new-account setup open for first consent with no permissions preselected', async () => {
    render(<GoogleIntegrationCard />);

    await waitFor(() => expect(screen.queryByLabelText('Loading Google connections')).not.toBeInTheDocument());

    const summary = screen.getByText('Connect a Google account');

    expect(summary.closest('details')).toHaveAttribute('open');
    screen.getAllByRole('checkbox').forEach(checkbox => expect(checkbox).not.toBeChecked());

    expect(screen.getByRole('button', { name: 'Continue to Google' })).toBeDisabled();
    expect(screen.getByText(/Requested content is shared with your selected AI provider/)).toBeVisible();
  });

  it('keeps a pending revocation account visible and disables changes while permitting disconnect retry', async () => {
    service.listGoogleAccounts.mockResolvedValue({ accounts: [account({ revocationPending: true })], defaults: {} });
    render(<GoogleIntegrationCard />);

    const card = await screen.findByLabelText('Google account one@example.test');

    expect(within(card).getByRole('button', { name: 'Continue to Google' })).toBeDisabled();
    expect(within(card).getByRole('button', { name: 'Use for Gmail' })).toBeDisabled();
    within(card).getAllByRole('checkbox').forEach(checkbox => expect(checkbox).toBeDisabled());
    fireEvent.click(within(card).getByRole('button', { name: 'Retry disconnect' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect account' }));
    await waitFor(() => expect(service.disconnectGoogleAccount).toHaveBeenCalledWith('one'));
  });
});

describe('integration provider navigation', () => {
  function prepareProviders() {
    service.getAvailableIntegrations.mockResolvedValue([
      { provider: 'google', enabled: true }, { provider: 'microsoft', enabled: true },
      { provider: 'github', enabled: true }, { provider: 'x', enabled: true }, { provider: 'spotify', enabled: true },
    ]);
    service.listGoogleAccounts.mockResolvedValue({ accounts: [account()], defaults: {} });
    service.listMicrosoftAccounts.mockResolvedValue({
      accounts: [{
        provider: 'microsoft', providerAccountId: 'ms', providerAccountUsername: 'ms@example.test',
        tenantId: 'synthetic-tenant', accountKind: 'personal',
        enabledCapabilities: ['outlook.read'], grantedCapabilities: ['outlook.read', 'outlook.send'],
        missingCapabilities: [], reconnectRequired: false, status: 'connected', isDefaultFor: [],
      }], defaults: {}
    });
  }

  it.each([
    { reason: 'the signer is disabled', catalog: [{ provider: 'github', enabled: true, supportsAppInstallationLink: false }] },
    { reason: 'the provider is disabled', catalog: [{ provider: 'github', enabled: false, supportsAppInstallationLink: true }] },
    { reason: 'only a saved discovery account remains', catalog: [] },
  ])('shows discovered installations without enabling linking when $reason', async ({ catalog }) => {
    prepareProviders();
    service.getAvailableIntegrations.mockResolvedValue(catalog);
    const discovery = { provider: 'github', providerAccountId: 'user', providerAccountUsername: 'Owner', authType: 'app_oauth' };
    service.getConnectedIntegrations.mockResolvedValue([discovery]);
    service.getGithubAppInstallations.mockResolvedValue([
      { id: 42, accountId: 10, accountLogin: 'Workshop', accountType: 'Organization' },
    ]);

    render(<MemoryRouter initialEntries={['/integrations/github']}><IntegrationsSettings /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'List installations' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'GitHub App installations' }));
    const link = dialog.getByRole('button', { name: 'Link Workshop' });
    expect(link).toBeDisabled();
    fireEvent.click(link);
    expect(service.linkGithubAppInstallationById).not.toHaveBeenCalled();
  });

  it('keeps a failed installation link in the dialog and allows a retry on the same installation', async () => {
    prepareProviders();
    const discovery = { provider: 'github', providerAccountId: 'user', providerAccountUsername: 'Owner', authType: 'app_oauth' };
    service.getConnectedIntegrations.mockResolvedValue([discovery]);
    service.getGithubAppInstallations.mockResolvedValue([
      { id: 42, accountId: 10, accountLogin: 'Workshop', accountType: 'Organization' },
      { id: 43, accountId: 11, accountLogin: 'OtherOrg', accountType: 'Organization' },
    ]);
    let rejectLink!: (reason: Error) => void;
    service.linkGithubAppInstallationById.mockImplementationOnce(() => new Promise((_, reject) => { rejectLink = reject; }))
      .mockResolvedValueOnce(undefined);
    render(<MemoryRouter initialEntries={['/integrations/github']}><IntegrationsSettings /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'List installations' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'GitHub App installations' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Link Workshop' }));
    expect(dialog.getByRole('button', { name: 'Link OtherOrg' })).toBeDisabled();

    await act(async () => rejectLink(new Error('unavailable')));
    expect(dialog.getByRole('alert')).toHaveTextContent('Could not link Workshop');
    fireEvent.click(dialog.getByRole('button', { name: 'Link Workshop' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(service.linkGithubAppInstallationById.mock.calls).toEqual([
      ['42', 'Workshop', 'Organization'], ['42', 'Workshop', 'Organization'],
    ]);
  });

  it('distinguishes a failed catalog from an empty catalog and finds a new provider by display name', async () => {
    service.getAvailableIntegrations.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([
      { provider: 'records', name: 'Paper Trail', enabled: true },
    ]);
    render(<MemoryRouter><IntegrationsSettings /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    const search = await screen.findByRole('searchbox', { name: 'Search integrations' });
    fireEvent.change(search, { target: { value: ' PaPeR ' } });
    expect(screen.getByRole('button', { name: 'View Paper Trail' })).toBeEnabled();
    fireEvent.change(search, { target: { value: 'unknown' } });
    expect(screen.getByText('No integrations match your search.')).toBeVisible();
    expect(screen.queryByText('No integrations enabled on this deployment.')).toBeNull();
  });

  function HistoryControls() {
    const navigate = useNavigate();
    const location = useLocation();

    return <>
      <button onClick={() => void navigate(-1)}>Browser Back</button>
      <button onClick={() => void navigate(1)}>Browser Forward</button>
      <output data-testid="provider-route">{location.pathname}</output>
    </>;
  }

  it.each([
    { provider: 'google', label: 'Google', permission: 'Send Gmail' },
    { provider: 'microsoft', label: 'Microsoft', permission: 'Send Outlook email' },
  ])('lists GitHub, X and Spotify on the catalog and preserves the $provider permission draft through history', async ({ provider, label, permission }) => {
    prepareProviders();
    render(<MemoryRouter initialEntries={['/integrations']}><IntegrationsSettings /><HistoryControls /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: `Manage ${label}` }));

    expect(screen.getByTestId('provider-route')).toHaveTextContent(`/integrations/${provider}`);

    const card = await screen.findByRole('article', { name: `${label} account ${provider === 'google' ? 'one' : 'ms'}@example.test` });

    const choice = within(card).getByRole('checkbox', { name: permission });
    const wasChecked = (choice as HTMLInputElement).checked;
    fireEvent.click(choice);

    expect(choice).toHaveProperty('checked', !wasChecked);
    expect(screen.queryByRole('button', { name: /^Connect (account|via OAuth)$/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Browser Back' }));

    await screen.findByRole('button', { name: `Manage ${label}` });

    for (const name of ['View GitHub', 'View X', 'View Spotify']) {
      expect(screen.getByRole('button', { name })).toBeEnabled();
    }

    expect(screen.queryByRole('checkbox', { name: permission })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Browser Forward' }));

    expect(within(card).getByRole('checkbox', { name: permission })).toHaveProperty('checked', !wasChecked);
    fireEvent.click(screen.getByRole('button', { name: 'Back to integrations' }));

    await screen.findByRole('button', { name: `Manage ${label}` });

    fireEvent.click(screen.getByRole('button', { name: 'Browser Forward' }));

    expect(within(card).getByRole('checkbox', { name: permission })).toHaveProperty('checked', !wasChecked);
    expect(service.startGoogleConnection).not.toHaveBeenCalled();
    expect(service.startMicrosoftConnection).not.toHaveBeenCalled();
    expect(service.setGoogleCapabilities).not.toHaveBeenCalled();
    expect(service.setMicrosoftCapabilities).not.toHaveBeenCalled();
  });

  it.each(['google', 'microsoft'])('opens a bookmarked %s detail directly and returns to the overview', async provider => {
    prepareProviders();
    render(<MemoryRouter initialEntries={[`/integrations/${provider}`]}><IntegrationsSettings /><HistoryControls /></MemoryRouter>);
    const label = provider === 'google' ? 'Google' : 'Microsoft';

    await screen.findByRole('heading', { name: label });
    const card = await screen.findByRole('article', { name: `${label} account ${provider === 'google' ? 'one' : 'ms'}@example.test` });

    expect(within(card).getByRole('checkbox', { name: provider === 'google' ? 'Read Gmail' : 'Read Outlook email' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back to integrations' }));

    await screen.findByRole('button', { name: `Manage ${label}` });

    expect(screen.getByTestId('provider-route')).toHaveTextContent('/integrations');
  });
});
