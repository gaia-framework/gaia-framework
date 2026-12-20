import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationCalendars, IntegrationCalendarSummary } from '@gaia-framework/core-sdk';
import type { IntegrationsService } from '../../../../../services/IntegrationsService';
import WorkspaceIntegrationCard, { type WorkspacePanelAccount } from './WorkspaceIntegrationCard';
import { useIntegrationCalendars } from './useIntegrationCalendars';

function mockService() {
  return {
    listIntegrationCalendars: vi.fn<IntegrationsService['listIntegrationCalendars']>(),
    setPreferredIntegrationCalendar: vi.fn<IntegrationsService['setPreferredIntegrationCalendar']>().mockResolvedValue(undefined),
  };
}

let service = mockService();
let theme: 'light' | 'dark' = 'light';
vi.mock('../../../../../hooks/useServices', () => ({ useServices: () => ({ integrationsService: service }) }));
vi.mock('../../../../../hooks/useTheme', () => ({ useTheme: () => ({ theme }) }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });

  return { promise, resolve, reject };
}

const calendar = (id: string): IntegrationCalendarSummary => ({ id, name: `Calendar ${id}`, primary: false, canWrite: true });

function panel(provider: 'google' | 'microsoft', reconnectRequired = false) {
  const account: WorkspacePanelAccount<'calendar.read', 'calendar'> = {
    providerAccountId: 'account', providerAccountUsername: 'fixture@example.test',
    enabledCapabilities: ['calendar.read'], grantedCapabilities: ['calendar.read'],
    isDefaultFor: [], reconnectRequired, preferredCalendarId: 'saved',
  };
  const actions = {
    accounts: [account],
    busy: false, loading: false, authorizationAvailable: true, unverifiedAccountIds: [],
    connect: vi.fn(), save: vi.fn(), setDefault: vi.fn(), disconnect: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn().mockResolvedValue(undefined),
  };
  const card = (onManage?: () => void) => (
    <WorkspaceIntegrationCard
      definition={{
        provider, label: provider, description: 'Fixture provider',
        permissions: [{ id: 'calendar.read', name: 'Read calendar', description: 'Read test calendar' }],
        services: [{ id: 'calendar', label: 'Calendar' }],
      }}
      actions={actions}
      onManage={onManage}
    />
  );
  const { rerender } = render(card());

  return {
    ...actions,
    showCatalog: () => rerender(card(vi.fn())),
    showDetails: () => rerender(card()),
  };
}

beforeEach(() => {
  service = mockService();
  theme = 'light';
});

describe('workspace permission drafts', () => {
  it.each(['google', 'microsoft'] as const)('keeps %s consent and privacy controls separate from existing account access', async provider => {
    service.listIntegrationCalendars.mockResolvedValue({ calendars: [calendar('saved')] });
    const actions = panel(provider);
    await screen.findByRole('option', { name: 'Calendar saved' });

    expect(screen.getByText(/Every email send and calendar change requires approval/)).toBeVisible();
    fireEvent.click(screen.getByText('Data and privacy details'));
    expect(screen.getByText(/Provider credentials remain on the server/)).toBeVisible();

    fireEvent.click(screen.getByText('Connect another account'));
    const choices = within(screen.getByRole('group', { name: 'Access to request' }));
    const permission = choices.getByRole('checkbox', { name: 'Read calendar' });
    const next = screen.getByRole('button', { name: `Continue to ${provider}` });
    expect(permission).not.toBeChecked();
    expect(permission).toHaveAccessibleDescription('Read test calendar');
    expect(next).toBeDisabled();

    fireEvent.click(permission);
    expect(next).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save permissions' })).toBeDisabled();

    fireEvent.click(next);
    expect(actions.connect).toHaveBeenCalledWith(['calendar.read']);
    expect(actions.save).not.toHaveBeenCalled();
  });

  it.each(['google', 'microsoft'] as const)('can disable all %s access without reconnecting an expired grant', provider => {
    const actions = panel(provider, true);
    const account = within(screen.getByRole('article', { name: `${provider} account fixture@example.test` }));

    fireEvent.click(account.getByRole('checkbox', { name: 'Read calendar' }));

    const save = account.getByRole('button', { name: 'Save permissions' });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    expect(actions.save).toHaveBeenCalledWith('account', []);
    expect(actions.connect).not.toHaveBeenCalled();
    expect(service.listIntegrationCalendars).not.toHaveBeenCalled();
  });

  it.each(['google', 'microsoft'] as const)('shows incomplete %s calendar data alongside usable choices', async provider => {
    service.listIntegrationCalendars.mockResolvedValue({ calendars: [calendar('saved')], incomplete: true, notice: 'Some calendars are unavailable.' });
    panel(provider);
    expect(await screen.findByRole('option', { name: 'Calendar saved' })).toBeVisible();
    expect(screen.getByText('Some calendars are unavailable.')).toBeVisible();
  });

  it.each(['google', 'microsoft'] as const)('offers an account refresh in the %s detail view', async provider => {
    service.listIntegrationCalendars.mockResolvedValue({ calendars: [calendar('saved')] });
    const actions = panel(provider);

    await screen.findByRole('option', { name: 'Calendar saved' });
    const refresh = screen.getByRole('button', { name: `Refresh ${provider} accounts` });
    expect(refresh).toBeEnabled();

    fireEvent.click(refresh);
    expect(actions.refresh).toHaveBeenCalledOnce();
  });

  it.each([
    { provider: 'google' as const, mail: 'gmail', mailLabel: 'Gmail', files: 'drive', fileLabel: 'Google Drive' },
    { provider: 'microsoft' as const, mail: 'outlook', mailLabel: 'Outlook', files: 'onedrive', fileLabel: 'OneDrive' },
  ])('groups every $provider permission without changing saved access or hiding account actions', ({ provider, mail, mailLabel, files, fileLabel }) => {
    service.listIntegrationCalendars.mockResolvedValue({ calendars: [] });
    const permissions = [
      { id: `${mail}.read`, name: 'Read mail', description: 'Search and read messages' },
      { id: `${mail}.send`, name: 'Send mail', description: 'Send after approval' },
      { id: `${files}.read`, name: 'Read files', description: 'Search and download files' },
      { id: 'calendar.read', name: 'Read calendar', description: 'Read events' },
      { id: 'calendar.write', name: 'Change calendar', description: 'Change events after approval' },
      { id: 'future.read', name: 'Future access', description: 'An additional service' },
    ];
    const account: WorkspacePanelAccount<string, string> = {
      providerAccountId: 'grouped', providerAccountUsername: 'grouped@example.test',
      enabledCapabilities: [`${mail}.read`, `${files}.read`, 'calendar.read'],
      grantedCapabilities: permissions.map(permission => permission.id),
      isDefaultFor: [], reconnectRequired: false,
    };
    const actions = {
      accounts: [account], busy: false, loading: false, authorizationAvailable: true, unverifiedAccountIds: [],
      connect: vi.fn(), save: vi.fn(), setDefault: vi.fn(), disconnect: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
    };
    render(<WorkspaceIntegrationCard definition={{
      provider,
      label: provider,
      description: 'Synthetic provider',
      permissions,
      services: [{ id: mail, label: mailLabel }, { id: files, label: fileLabel }, { id: 'calendar', label: 'Calendar' }],
    }} actions={actions} />);
    const view = within(screen.getByRole('article', { name: `${provider} account grouped@example.test` }));

    for (const [group, names] of [
      [mailLabel, ['Read mail', 'Send mail']], [fileLabel, ['Read files']],
      ['Calendar', ['Read calendar', 'Change calendar']], ['Other access', ['Future access']],
    ] as const) {
      const choices = within(view.getByRole('group', { name: group }));

      for (const name of names) expect(choices.getByRole('checkbox', { name })).toBeEnabled();
    }

    expect(view.getAllByRole('checkbox')).toHaveLength(permissions.length);
    expect(view.getByText(`Saved access: 3 enabled · 6 granted by ${provider}`)).toBeVisible();
    expect(view.getByRole('button', { name: `Use for ${mailLabel}` })).toBeEnabled();
    expect(view.getByRole('button', { name: `Use for ${fileLabel}` })).toBeEnabled();
    expect(view.getByRole('button', { name: 'Use for Calendar' })).toBeEnabled();
    expect(view.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
    expect(view.getByRole('button', { name: 'Disconnect' })).toBeEnabled();

    fireEvent.click(view.getByRole('checkbox', { name: 'Send mail' }));

    expect(view.getByText(`Saved access: 3 enabled · 6 granted by ${provider}`)).toBeVisible();
    expect(view.getByRole('button', { name: `Use for ${mailLabel}` })).toBeDisabled();
    fireEvent.click(view.getByRole('button', { name: 'Save permissions' }));

    expect(actions.save).toHaveBeenCalledWith('grouped', [...account.enabledCapabilities, `${mail}.send`]);
  });

  it.each(['google', 'microsoft'] as const)('retains unsaved %s permissions when another account becomes the default', async provider => {
    service.listIntegrationCalendars.mockResolvedValue({ calendars: [] });
    type Capability = 'calendar.read' | 'calendar.write';
    const makeAccount = (id: string): WorkspacePanelAccount<Capability, 'calendar'> => ({
      providerAccountId: id, providerAccountUsername: `${id}@example.test`,
      enabledCapabilities: ['calendar.read'], grantedCapabilities: ['calendar.read', 'calendar.write'],
      isDefaultFor: [], reconnectRequired: false,
    });
    const accounts = [makeAccount('one'), makeAccount('two')];
    const definition = {
      provider, label: provider, description: 'Fixture provider',
      permissions: [
        { id: 'calendar.read' as const, name: 'Read calendar', description: 'Read test calendar' },
        { id: 'calendar.write' as const, name: 'Change calendar', description: 'Change test calendar' },
      ],
      services: [{ id: 'calendar' as const, label: 'Calendar' }],
    };
    const actions = {
      accounts, busy: false, loading: false, authorizationAvailable: true, unverifiedAccountIds: [],
      connect: vi.fn(), save: vi.fn(), setDefault: vi.fn(), disconnect: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
    };
    const { rerender } = render(<WorkspaceIntegrationCard definition={definition} actions={actions} />);
    const first = within(screen.getByLabelText(`${provider} account one@example.test`));

    await waitFor(() => expect(service.listIntegrationCalendars).toHaveBeenCalledTimes(2));

    fireEvent.click(first.getByRole('checkbox', { name: 'Change calendar' }));

    expect(first.getByRole('button', { name: 'Use for Calendar' })).toBeDisabled();

    // A normal account refresh returns new arrays, even for unchanged permissions.
    const refreshed = accounts.map(account => ({
      ...account, enabledCapabilities: [...account.enabledCapabilities],
      isDefaultFor: account.providerAccountId === 'two' ? ['calendar' as const] : [],
    }));
    rerender(<WorkspaceIntegrationCard definition={definition} actions={{ ...actions, accounts: refreshed }} />);

    expect(first.getByRole('checkbox', { name: 'Change calendar' })).toBeChecked();
    expect(first.getByRole('button', { name: 'Save permissions' })).toBeEnabled();
    expect(first.getByRole('button', { name: 'Use for Calendar' })).toBeDisabled();
    fireEvent.click(first.getByRole('button', { name: 'Cancel changes' }));

    expect(first.getByRole('checkbox', { name: 'Change calendar' })).not.toBeChecked();
    expect(first.getByRole('button', { name: 'Use for Calendar' })).toBeEnabled();

    const saved = refreshed.map((account): WorkspacePanelAccount<Capability, 'calendar'> => ({
      ...account, enabledCapabilities: ['calendar.read', 'calendar.write'],
    }));
    rerender(<WorkspaceIntegrationCard definition={definition} actions={{ ...actions, accounts: saved }} />);

    expect(first.getByRole('checkbox', { name: 'Change calendar' })).toBeChecked();
    expect(first.queryByRole('button', { name: 'Cancel changes' })).not.toBeInTheDocument();
    expect(actions.save).not.toHaveBeenCalled();
  });
});

describe('workspace disconnect confirmation', () => {
  it.each(['google', 'microsoft'] as const)('closes the %s dialog on navigation and preserves the draft', async provider => {
    service.listIntegrationCalendars.mockResolvedValue({ calendars: [calendar('saved')] });
    const actions = panel(provider);
    await screen.findByRole('option', { name: 'Calendar saved' });

    const account = within(screen.getByRole('article'));
    fireEvent.click(account.getByRole('checkbox', { name: 'Read calendar' }));
    fireEvent.click(account.getByRole('button', { name: 'Disconnect' }));
    const dialog = await screen.findByRole('dialog', { name: `Disconnect ${provider} account?` });

    actions.showCatalog();
    expect(dialog).not.toBeInTheDocument();

    actions.showDetails();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(screen.getByRole('article')).getByRole('checkbox', { name: 'Read calendar' })).not.toBeChecked();
    expect(actions.disconnect).not.toHaveBeenCalled();
    expect(actions.save).not.toHaveBeenCalled();
  });

  for (const provider of ['google', 'microsoft'] as const) {
    it.each(['light', 'dark'] as const)(`uses the current %s theme for the ${provider} confirmation`, async currentTheme => {
      theme = currentTheme;
      service.listIntegrationCalendars.mockResolvedValue({ calendars: [calendar('saved')] });
      const actions = panel(provider);

      await screen.findByRole('option', { name: 'Calendar saved' });

      fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));

      const dialog = await screen.findByRole('dialog', { name: `Disconnect ${provider} account?` });

      expect(dialog).toHaveClass('settings-nested-modal', currentTheme);
      expect(dialog).toHaveAccessibleDescription(/fixture@example.test/);
      expect(actions.disconnect).not.toHaveBeenCalled();
    });
  }
});

describe('workspace calendar loading recovery', () => {
  it.each(['google', 'microsoft'] as const)(
    'retries a transient %s load without reconnecting or losing the saved selection',
    async provider => {
      const retry = deferred<IntegrationCalendars>();
      service.listIntegrationCalendars.mockRejectedValueOnce(new Error('cache busy')).mockReturnValueOnce(retry.promise);
      const actions = panel(provider);

      fireEvent.click(await screen.findByRole('button', { name: 'Retry calendars' }));

      expect(screen.getByRole('combobox', { name: 'Preferred calendar' })).toHaveValue('saved');
      expect(screen.getByRole('combobox', { name: 'Preferred calendar' })).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent('Loading calendars');
      expect(service.listIntegrationCalendars).toHaveBeenCalledTimes(2);
      expect(service.listIntegrationCalendars).toHaveBeenLastCalledWith(provider, 'account', undefined);

      await act(async () => retry.resolve({ calendars: [calendar('saved')] }));

      expect(screen.getByRole('combobox', { name: 'Preferred calendar' })).toHaveValue('saved');
      expect(screen.getByRole('option', { name: 'Calendar saved' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Retry calendars' })).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(actions.connect).not.toHaveBeenCalled();
      expect(actions.refresh).not.toHaveBeenCalled();
      expect(service.setPreferredIntegrationCalendar).not.toHaveBeenCalled();
    }
  );

  it('coalesces Strict Mode initial reads and blocks duplicate retry requests before a render', async () => {
    const initial = deferred<IntegrationCalendars>();
    const retry = deferred<IntegrationCalendars>();
    service.listIntegrationCalendars.mockReturnValueOnce(initial.promise).mockReturnValueOnce(retry.promise);
    const { result } = renderHook(() => useIntegrationCalendars('microsoft', 'account', 'saved'), { wrapper: StrictMode });

    expect(service.listIntegrationCalendars).toHaveBeenCalledTimes(1);

    await act(async () => initial.reject(new Error('busy')));

    expect(result.current.error).toContain('could not be loaded');

    act(() => {
      void result.current.retry();
      void result.current.retry();
    });

    expect(service.listIntegrationCalendars).toHaveBeenCalledTimes(2);
    expect(result.current.loading).toBe(true);

    await act(async () => retry.resolve({ calendars: [calendar('saved')] }));

    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeUndefined();
  });

  it('retries the failed page while retaining options and an unsaved calendar choice', async () => {
    service.listIntegrationCalendars.mockResolvedValueOnce({
      calendars: [calendar('saved'), calendar('local')], nextPageToken: 'page/a'
    })
      .mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValueOnce({ calendars: [calendar('saved'), calendar('next')] });
    panel('microsoft');

    await screen.findByRole('option', { name: 'Calendar local' });

    fireEvent.change(screen.getByRole('combobox', { name: 'Preferred calendar' }), { target: { value: 'local' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load more calendars' }));

    const retry = await screen.findByRole('button', { name: 'Retry calendars' });

    expect(screen.getByRole('combobox', { name: 'Preferred calendar' })).toHaveValue('local');
    expect(screen.getByRole('option', { name: 'Calendar saved' })).toBeInTheDocument();
    fireEvent.click(retry);

    await screen.findByRole('option', { name: 'Calendar next' });

    expect(service.listIntegrationCalendars.mock.calls.slice(1)).toEqual([
      ['microsoft', 'account', 'page/a'], ['microsoft', 'account', 'page/a'],
    ]);
    expect(screen.getAllByRole('option', { name: 'Calendar saved' })).toHaveLength(1);
    expect(screen.getByRole('combobox', { name: 'Preferred calendar' })).toHaveValue('local');
  });

  it.each(['success', 'failure'] as const)('ignores stale paginated %s after the provider/account changes', async outcome => {
    const previousPage = deferred<IntegrationCalendars>();
    const currentAccount = deferred<IntegrationCalendars>();
    service.listIntegrationCalendars.mockResolvedValueOnce({ calendars: [calendar('one')], nextPageToken: 'old-page' })
      .mockReturnValueOnce(previousPage.promise).mockReturnValueOnce(currentAccount.promise);
    const { result, rerender } = renderHook(
      ({ provider, accountId, preferred }) => useIntegrationCalendars(provider, accountId, preferred), {
      initialProps: { provider: 'google' as 'google' | 'microsoft', accountId: 'one', preferred: 'one' },
    });

    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => { void result.current.loadMore(); });
    rerender({ provider: 'microsoft', accountId: 'two', preferred: 'two' });

    await act(async () => {
      if (outcome === 'success') previousPage.resolve({ calendars: [calendar('stale')], nextPageToken: 'stale-page' });
      else previousPage.reject(new Error('old account failed'));
    });

    expect(result.current.loading).toBe(true);
    expect(result.current.error).toBeUndefined();
    expect(result.current.calendars).toEqual([]);
    expect(result.current.selected).toBe('two');

    await act(async () => currentAccount.resolve({ calendars: [calendar('two')] }));

    expect(result.current.calendars).toEqual([calendar('two')]);
    expect(result.current.nextPage).toBeUndefined();
    expect(result.current.loading).toBe(false);
  });
});
