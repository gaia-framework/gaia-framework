import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { toast } from 'react-toastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MicrosoftIntegrationAccount } from '@gaia-framework/core-sdk';
import type { IntegrationsService } from '../../../../../services/IntegrationsService';
import MicrosoftIntegrationCard from './MicrosoftIntegrationCard';
import { microsoftTransactionKey, useMicrosoftIntegrations } from './useMicrosoftIntegrations';
import { googleTransactionKey } from './useGoogleIntegrations';

function mockService() {
  return {
    listMicrosoftAccounts: vi.fn<IntegrationsService['listMicrosoftAccounts']>().mockResolvedValue({ accounts: [], defaults: {} }),
    getMicrosoftTransaction: vi.fn<IntegrationsService['getMicrosoftTransaction']>(),
    startMicrosoftConnection: vi.fn<IntegrationsService['startMicrosoftConnection']>(),
    setMicrosoftCapabilities: vi.fn<IntegrationsService['setMicrosoftCapabilities']>(),
    setMicrosoftDefault: vi.fn<IntegrationsService['setMicrosoftDefault']>().mockResolvedValue(undefined),
    disconnectMicrosoftAccount: vi.fn<IntegrationsService['disconnectMicrosoftAccount']>().mockResolvedValue(undefined),
    listIntegrationCalendars: vi.fn<IntegrationsService['listIntegrationCalendars']>().mockResolvedValue({ calendars: [] }),
    setPreferredIntegrationCalendar: vi.fn<IntegrationsService['setPreferredIntegrationCalendar']>().mockResolvedValue(undefined),
  };
}

let service = mockService();
vi.mock('react-toastify', () => ({ toast: { success: vi.fn() } }));
vi.mock('../../../../../hooks/useServices', () => ({ useServices: () => ({ integrationsService: service }) }));
vi.mock('../../../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

function account(overrides: Partial<MicrosoftIntegrationAccount> = {}): MicrosoftIntegrationAccount {
  return {
    provider: 'microsoft', providerAccountId: 'tenant:account', providerAccountUsername: 'fixture@example.test',
    tenantId: 'tenant', accountKind: 'organization', enabledCapabilities: ['calendar.read'],
    grantedCapabilities: ['calendar.read'], missingCapabilities: [], reconnectRequired: false,
    status: 'connected', isDefaultFor: [], ...overrides,
  };
}

beforeEach(() => {
  service = mockService();
  vi.mocked(toast.success).mockClear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/#settings/integrations');
});

describe('Microsoft connections', () => {
  it('keeps the legacy permission request when editing calendar access and versions new grants', async () => {
    const connected = account();
    service.listMicrosoftAccounts.mockResolvedValue({ accounts: [connected], defaults: {} });
    const { result } = renderHook(() => useMicrosoftIntegrations(service));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(() => result.current.save(connected.providerAccountId, ['outlook.read']));
    expect(service.setMicrosoftCapabilities).toHaveBeenLastCalledWith(connected.providerAccountId, ['outlook.read']);
    await act(() => result.current.save(connected.providerAccountId, ['contacts.read']));
    expect(service.setMicrosoftCapabilities).toHaveBeenLastCalledWith(connected.providerAccountId, ['contacts.read'], 2);
  });

  function completeConsent(connected: MicrosoftIntegrationAccount) {
    sessionStorage.setItem(microsoftTransactionKey, 'txn');
    window.history.replaceState({}, '', '/?integrationProvider=microsoft&integrationTxnId=txn#settings/integrations');
    service.getMicrosoftTransaction.mockResolvedValue({
      txnId: 'txn', provider: 'microsoft', status: 'connected', providerAccountId: connected.providerAccountId,
    });
    service.listMicrosoftAccounts.mockResolvedValue({ accounts: [connected], defaults: {} });
  }

  it('confirms a verified Microsoft connection once, even when the service is refreshed', async () => {
    completeConsent(account());
    const { result, rerender } = renderHook(current => useMicrosoftIntegrations(current), {
      initialProps: service, wrapper: StrictMode,
    });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(toast.success).toHaveBeenCalledWith('Microsoft connection updated.', { autoClose: 3000 });
    expect(result.current.notice).toBeUndefined();
    expect(sessionStorage.getItem(microsoftTransactionKey)).toBeNull();

    const refreshed = mockService();
    rerender(refreshed);
    await waitFor(() => expect(result.current.accounts).toHaveLength(0));
    expect(refreshed.getMicrosoftTransaction).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledOnce();
  });

  it('shows the reconnect action instead of reporting a successful connection', async () => {
    completeConsent(account({ reconnectRequired: true }));
    render(<MicrosoftIntegrationCard />);

    expect(await screen.findByText('Reconnect required')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Review permissions' })).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('keeps a Google callback and its pending transaction untouched', async () => {
    sessionStorage.setItem(googleTransactionKey, 'google-txn');
    window.history.replaceState({}, '', '/?integrationProvider=google&integrationTxnId=google-txn#settings/integrations');
    const { result } = renderHook(() => useMicrosoftIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(service.getMicrosoftTransaction).not.toHaveBeenCalled();
    expect(result.current.error).toBeUndefined();
    expect(window.location.search).toContain('google-txn');
    expect(sessionStorage.getItem(googleTransactionKey)).toBe('google-txn');
  });

  it.each(['wrong-id', 'wrong-provider'])('rejects canonical %s without treating an existing account as completion', async mismatch => {
    sessionStorage.setItem(microsoftTransactionKey, 'txn');
    window.history.replaceState({}, '', '/?integrationProvider=microsoft&integrationTxnId=txn#settings/integrations');
    service.listMicrosoftAccounts.mockResolvedValue({ accounts: [account()], defaults: {} });
    service.getMicrosoftTransaction.mockResolvedValue({
      txnId: mismatch === 'wrong-id' ? 'other' : 'txn',
      provider: mismatch === 'wrong-provider' ? 'google' as 'microsoft' : 'microsoft',
      status: 'connected', providerAccountId: 'tenant:account',
    });
    const { result } = renderHook(() => useMicrosoftIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toContain('could not be verified');
    expect(result.current.notice).toBeUndefined();
    expect(sessionStorage.getItem(microsoftTransactionKey)).toBe('txn');
  });

  it('stores Microsoft consent separately and never requests unselected capabilities', async () => {
    service.startMicrosoftConnection.mockResolvedValue({ txnId: 'new', url: 'https://login.microsoftonline.com/authorize' });
    const navigate = vi.fn(() => expect(sessionStorage.getItem(microsoftTransactionKey)).toBe('new'));
    const { result } = renderHook(() => useMicrosoftIntegrations(service, navigate));

    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(() => result.current.connect(['onedrive.read']));

    expect(service.startMicrosoftConnection).toHaveBeenCalledWith({
      capabilities: ['onedrive.read'],
      providerAccountId: undefined,
      redirectUri: `${window.location.origin}/#settings/integrations`
    });
    expect(sessionStorage.getItem(googleTransactionKey)).toBeNull();
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('keeps Outlook, OneDrive and Calendar defaults independent', async () => {
    service.listMicrosoftAccounts.mockResolvedValue({ accounts: [account()], defaults: { calendar: 'tenant:account' } });
    const { result } = renderHook(() => useMicrosoftIntegrations(service));

    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(() => result.current.setDefault('outlook', 'tenant:account'));

    expect(service.setMicrosoftDefault).toHaveBeenCalledWith('outlook', 'tenant:account');
    expect(result.current.accounts[0].isDefaultFor).toEqual(['calendar']);
  });

  it('names and describes the disconnect dialog without removing access on cancel', async () => {
    service.listMicrosoftAccounts.mockResolvedValue({ accounts: [account()], defaults: {} });
    render(<MicrosoftIntegrationCard />);

    const panel = await screen.findByLabelText('Microsoft account fixture@example.test');

    fireEvent.click(within(panel).getByRole('button', { name: 'Disconnect' }));

    const dialog = await screen.findByRole('dialog', { name: 'Disconnect Microsoft account?' });

    expect(dialog).toHaveAccessibleDescription(/fixture@example.test.*Microsoft consent grants/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(service.disconnectMicrosoftAccount).not.toHaveBeenCalled();
  });

  it('loads paginated calendars and saves the exact provider/account/calendar selection', async () => {
    service.listMicrosoftAccounts.mockResolvedValue({ accounts: [account()], defaults: {} });
    service.listIntegrationCalendars.mockResolvedValueOnce({ calendars: [{ id: 'first', name: 'Primary calendar', primary: true, canWrite: true }], nextPageToken: 'page' })
      .mockResolvedValueOnce({ calendars: [{ id: 'second', name: 'Shared read-only calendar', primary: false, canWrite: false }] });
    render(<MicrosoftIntegrationCard />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Load more calendars' })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: 'Load more calendars' }));

    await screen.findByRole('option', { name: 'Shared read-only calendar (read only)' });

    fireEvent.change(screen.getByRole('combobox', { name: 'Preferred calendar' }), { target: { value: 'second' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save preferred calendar' }));

    await waitFor(() => expect(service.setPreferredIntegrationCalendar).toHaveBeenCalledWith('microsoft', 'tenant:account', 'second'));

    expect(service.listIntegrationCalendars).toHaveBeenCalledWith('microsoft', 'tenant:account', 'page');
  });

  it('blocks defaults and calendar saves until local permission changes are saved or cancelled', async () => {
    const user = userEvent.setup();
    service.listMicrosoftAccounts.mockResolvedValue({ accounts: [account()], defaults: {} });
    render(<MicrosoftIntegrationCard />);

    const panel = await screen.findByLabelText('Microsoft account fixture@example.test');

    const calendarPermission = within(panel).getByRole('checkbox', { name: 'Read Outlook Calendar' });

    await user.click(calendarPermission);

    expect(within(panel).getByRole('button', { name: 'Use for Calendar' })).toBeDisabled();
    expect(within(panel).getByRole('button', { name: 'Save preferred calendar' })).toBeDisabled();

    await user.click(within(panel).getByRole('button', { name: 'Cancel changes' }));

    expect(calendarPermission).toBeChecked();
  });
});
