import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '@gaia-framework/browser-sdk';
import type { IntegrationsService } from '../../../../services/IntegrationsService';
import SettingsController from '../SettingsController';
import IntegrationsSettings from './IntegrationsSettings';
import type { ConnectedAccount } from './types';

const identity = { provider: 'github', providerAccountUsername: 'River', providerAccountId: '17' };
const personal = { ...identity, authType: 'oauth', isPrimary: true };
const installation = { ...identity, authType: 'app_installation', providerAccountId: '42' };
const authorization = { ...identity, authType: 'app_oauth' };
const connections = [personal, installation, authorization];

function mockService() {
  return {
    getAvailableIntegrations: vi.fn<IntegrationsService['getAvailableIntegrations']>().mockResolvedValue([{
      provider: 'github', enabled: true, supportsOAuthFlow: true, supportsAppInstallFlow: true,
      supportsAppOAuthFlow: true, supportsAppInstallationLink: true,
    }]),
    getConnectedIntegrations: vi.fn<IntegrationsService['getConnectedIntegrations']>(),
    getGithubAppInstallations: vi.fn<IntegrationsService['getGithubAppInstallations']>(),
    linkGithubAppInstallationById: vi.fn<IntegrationsService['linkGithubAppInstallationById']>().mockResolvedValue(undefined),
    setPrimaryIntegration: vi.fn<IntegrationsService['setPrimaryIntegration']>().mockResolvedValue(undefined),
    disconnectIntegration: vi.fn<IntegrationsService['disconnectIntegration']>().mockResolvedValue(undefined),
    connectIntegration: vi.fn<IntegrationsService['connectIntegration']>().mockResolvedValue(undefined),
    installApp: vi.fn<IntegrationsService['installApp']>().mockResolvedValue(undefined),
    startGithubAppDiscovery: vi.fn<IntegrationsService['startGithubAppDiscovery']>().mockResolvedValue(undefined),
  };
}

let service = mockService();
vi.mock('../../../../hooks/useServices', () => ({ useServices: () => ({ integrationsService: service }) }));
vi.mock('../../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('./components/GoogleIntegrationCard', () => ({ default: () => null }));
vi.mock('./components/MicrosoftIntegrationCard', () => ({ default: () => null }));

beforeEach(() => {
  service = mockService();
});

function renderSettings(accounts: ConnectedAccount[] = connections, route = '/integrations/github') {
  service.getConnectedIntegrations.mockResolvedValue(accounts);
  render(<MemoryRouter initialEntries={[route]}><IntegrationsSettings /></MemoryRouter>);
  return userEvent.setup();
}

async function beginAppSetup() {
  service.getConnectedIntegrations.mockResolvedValue([]);
  const view = render(<MemoryRouter initialEntries={['/integrations/github']}><IntegrationsSettings /></MemoryRouter>);
  await userEvent.click(await screen.findByRole('button', { name: 'Authorize GitHub App' }));
  const [redirectUri] = service.startGithubAppDiscovery.mock.calls[0];
  view.unmount();

  return new URL(redirectUri!);
}

function RouteProbe() {
  const location = useLocation();

  return <span>{location.pathname}{location.search}</span>;
}

describe('first GitHub App authorization', () => {
  it('opens the chooser once, preserves other query parameters and lets the user decide which account is primary', async () => {
    const user = userEvent.setup();
    const redirect = await beginAppSetup();
    expect(redirect.origin).toBe(window.location.origin);
    expect(redirect.pathname).toBe('/');
    expect(redirect.hash).toBe('#settings/integrations/github');
    redirect.searchParams.set('view', 'mine');
    const route = `${redirect.pathname}${redirect.search}${redirect.hash}`;
    service.getConnectedIntegrations.mockResolvedValue([authorization]);
    service.getGithubAppInstallations.mockResolvedValue([{ id: 42, accountId: 17, accountLogin: 'River', accountType: 'User' }]);

    const view = render(
      <StrictMode>
        <MemoryRouter initialEntries={[route]}>
          <RouteProbe />
          <Routes>
            <Route path="/" element={<SettingsController />} />
            <Route path="/integrations/:provider" element={<IntegrationsSettings />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    );
    const dialog = await screen.findByRole('dialog', { name: 'GitHub App installations' });
    expect(await screen.findByText('/integrations/github?view=mine')).toBeInTheDocument();
    expect(service.getGithubAppInstallations).toHaveBeenCalledOnce();
    expect(service.linkGithubAppInstallationById).not.toHaveBeenCalled();

    service.getConnectedIntegrations.mockResolvedValue([authorization, installation]);
    await user.click(within(dialog).getByRole('button', { name: 'Link River' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(service.linkGithubAppInstallationById).toHaveBeenCalledExactlyOnceWith('42', 'River', 'User');
    const primary = screen.getByRole('button', { name: /Set as primary/ });
    expect(primary).toHaveFocus();
    expect(service.setPrimaryIntegration).not.toHaveBeenCalled();
    const primaryInstallation: ConnectedAccount = { ...installation, isPrimary: true };
    service.getConnectedIntegrations.mockResolvedValue([authorization, primaryInstallation]);
    await user.click(primary);
    expect(await screen.findByText('Primary')).toBeVisible();
    expect(service.setPrimaryIntegration).toHaveBeenCalledExactlyOnceWith('github', '42');

    view.unmount();
    renderSettings([authorization], `/integrations/github${redirect.search}`);
    expect(await screen.findByRole('button', { name: 'List installations' })).toBeEnabled();
    expect(service.getGithubAppInstallations).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('lets the user dismiss the automatic picker and select an installation later', async () => {
    const redirect = await beginAppSetup();
    service.getGithubAppInstallations.mockResolvedValue([{ id: 42, accountId: 17, accountLogin: 'River' }]);
    const user = renderSettings([authorization], `/integrations/github${redirect.search}`);
    const dialog = await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    const list = screen.getByRole('button', { name: 'List installations' });
    expect(list).toHaveFocus();
    expect(service.linkGithubAppInstallationById).not.toHaveBeenCalled();
    expect(service.setPrimaryIntegration).not.toHaveBeenCalled();
    await user.click(list);
    expect(await screen.findByRole('button', { name: 'Link River' })).toBeEnabled();
    expect(service.getGithubAppInstallations).toHaveBeenCalledTimes(2);
  });

  it.each([
    { reason: 'no app authorization', accounts: [personal], capabilities: {} },
    { reason: 'linking disabled', accounts: [authorization], capabilities: { supportsAppInstallationLink: false } },
    { reason: 'discovery disabled', accounts: [authorization], capabilities: { supportsAppOAuthFlow: false } },
    { reason: 'provider disabled', accounts: [authorization], capabilities: { enabled: false } },
  ])('skips automatic listing with $reason', async ({ accounts, capabilities }) => {
    const redirect = await beginAppSetup();
    service.getAvailableIntegrations.mockResolvedValue([{ provider: 'github', enabled: true, ...capabilities }]);
    renderSettings(accounts, `/integrations/github${redirect.search}`);

    expect(await screen.findByRole('heading', { name: /Connected accounts/ })).toBeVisible();
    expect(service.getGithubAppInstallations).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps manual listing available when tab storage is blocked', async () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    try {
      expect((await beginAppSetup()).search).toBe('');
    } finally {
      blocked.mockRestore();
    }

    const user = renderSettings([authorization]);
    service.getGithubAppInstallations.mockResolvedValue([]);
    await user.click(await screen.findByRole('button', { name: 'List installations' }));
    const modal = await screen.findByRole('dialog');
    await user.click(within(modal).getByRole('button', { name: 'Install App' }));
    expect(service.installApp).toHaveBeenCalledExactlyOnceWith('github', `${window.location.origin}/#settings/integrations/github`);
  });
});

describe('GitHub integration management', () => {
  it('counts personal and installed accounts separately from the same user’s app authorization', async () => {
    const user = renderSettings(connections, '/integrations');
    const summary = within(await screen.findByRole('region', { name: 'GitHub integration summary' }));
    expect(summary.getByText('2 accounts')).toBeVisible();
    await user.click(summary.getByRole('button', { name: 'View GitHub' }));

    expect(screen.getByRole('heading', { name: /^Connected accounts\s*2$/ })).toBeVisible();
    const accounts = within(screen.getByRole('list', { name: 'Connected accounts' }));
    expect(accounts.getAllByText('River')).toHaveLength(2);
    expect(accounts.getByText('OAuth account')).toBeVisible();
    expect(accounts.getByText('App installation')).toBeVisible();
    const grants = within(screen.getByRole('list', { name: 'GitHub user authorizations' }));
    expect(grants.getByText('River')).toBeVisible();
    expect(grants.queryByRole('button', { name: /Set as primary/ })).not.toBeInTheDocument();

    const updated = [{ ...personal, isPrimary: false }, { ...installation, isPrimary: true }, authorization];
    service.getConnectedIntegrations.mockResolvedValue(updated);
    await user.click(accounts.getByRole('button', { name: 'Set as primary: River (App installation)' }));
    expect(service.setPrimaryIntegration).toHaveBeenCalledExactlyOnceWith('github', '42');
    expect(await accounts.findByRole('button', { name: 'Set as primary: River (OAuth account)' })).toBeEnabled();
    expect(accounts.queryByRole('button', { name: 'Set as primary: River (App installation)' })).not.toBeInTheDocument();
  });

  it('explains a conflicting GitHub ID without marking either account primary', async () => {
    const user = renderSettings([
      { ...personal, isPrimary: false },
      { ...installation, providerAccountId: personal.providerAccountId },
      authorization,
    ]);
    service.setPrimaryIntegration.mockRejectedValue(new ApiClientError('Request failed', { code: 'ambiguous_account' }));

    await user.click(await screen.findByRole('button', { name: 'Set as primary: River (OAuth account)' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Neither can be set as primary/);
    expect(screen.queryByText('Primary')).not.toBeInTheDocument();
    expect(service.disconnectIntegration).not.toHaveBeenCalled();
  });

  it('shows authorization without a connected account and keeps each redirect on the GitHub detail page', async () => {
    const user = renderSettings([authorization], '/integrations');
    expect(await screen.findByText('User authorized')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'View GitHub' }));
    expect(screen.getByRole('heading', { name: /^Connected accounts\s*0$/ })).toBeVisible();
    expect(screen.getByText(/Choose an installation to finish/)).toBeVisible();
    expect(service.getGithubAppInstallations).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'List installations' })).toHaveClass('btn-primary');

    const redirect = `${window.location.origin}/#settings/integrations/github`;
    await user.click(screen.getByRole('button', { name: 'Connect via OAuth' }));
    expect(service.connectIntegration).toHaveBeenCalledExactlyOnceWith('github', redirect);
    await user.click(screen.getByRole('button', { name: 'Install App' }));
    expect(service.installApp).toHaveBeenCalledExactlyOnceWith('github', redirect);
    await user.click(screen.getByRole('button', { name: 'Reauthorize' }));
    expect(service.startGithubAppDiscovery).toHaveBeenCalledExactlyOnceWith(redirect);
  });

  it('leaves the GitHub authorization intact when disconnect is cancelled', async () => {
    const user = renderSettings();
    const remove = await screen.findByRole('button', { name: 'Remove authorization for River' });
    expect(remove).toHaveTextContent('Remove authorization');
    await user.click(remove);
    const dialog = await screen.findByRole('dialog', { name: 'Remove GitHub authorization?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(service.disconnectIntegration).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'List installations' })).toBeEnabled();
  });

  it.each([
    { label: 'OAuth account', authType: 'oauth' },
    { label: 'App installation', authType: 'app_installation' },
    { label: 'User authorization', authType: 'app_oauth' },
  ])('confirms and disconnects only the selected $label for a shared login', async ({ label, authType }) => {
    const user = renderSettings();
    const grant = authType === 'app_oauth';
    const name = grant ? 'Remove authorization for River' : `Disconnect ${label} for River`;
    await user.click(await screen.findByRole('button', { name }));
    const dialog = await screen.findByRole('dialog', { name: grant ? 'Remove GitHub authorization?' : 'Disconnect account?' });
    expect(dialog).toHaveTextContent(`River · GitHub · ${label}`);
    if (authType === 'app_oauth') {
      expect(dialog).toHaveTextContent(/lose access to repositories/);
      expect(dialog).toHaveTextContent(/disconnect and relink affected installations/);
    }
    expect(service.disconnectIntegration).not.toHaveBeenCalled();

    service.getConnectedIntegrations.mockResolvedValue(connections.filter(account => account.authType !== authType));
    await user.click(within(dialog).getByRole('button', { name: grant ? 'Remove authorization' : 'Disconnect' }));
    expect(service.disconnectIntegration).toHaveBeenCalledExactlyOnceWith('github', 'River', authType);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^(Disconnect .*|Remove authorization) for River/ })).toHaveLength(2);
    if (authType === 'app_oauth') {
      expect(screen.queryByRole('button', { name: 'List installations' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Authorize GitHub App' })).toBeEnabled();
    }
  });

  it('recognizes linked installations by installation ID and refreshes the accounts after linking', async () => {
    service.getGithubAppInstallations.mockResolvedValue([
      { id: 42, accountId: 17, accountLogin: 'River', accountType: 'User' },
      { id: 17, accountId: 99, accountLogin: 'Workshop', accountType: 'Organization' },
    ]);
    const user = renderSettings();
    await user.click(await screen.findByRole('button', { name: 'List installations' }));
    const dialog = await screen.findByRole('dialog', { name: 'GitHub App installations' });
    expect(service.getGithubAppInstallations).toHaveBeenCalledExactlyOnceWith();
    expect(within(dialog).getByText('Linked')).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: 'Link River' })).not.toBeInTheDocument();

    const workshop = { ...installation, providerAccountId: '17', providerAccountUsername: 'Workshop' };
    service.getConnectedIntegrations.mockResolvedValue([...connections, workshop]);
    await user.click(within(dialog).getByRole('button', { name: 'Link Workshop' }));
    expect(service.linkGithubAppInstallationById).toHaveBeenCalledExactlyOnceWith('17', 'Workshop', 'Organization');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: /^Connected accounts\s*3$/ })).toBeVisible();
    expect(within(screen.getByRole('list', { name: 'Connected accounts' })).getByText('Workshop')).toBeVisible();
  });

  it('offers a single linked installation as the next primary without selecting it automatically', async () => {
    renderSettings([authorization, installation]);
    const button = await screen.findByRole('button', { name: /Set as primary/ });
    expect(button).toHaveClass('btn-primary');
    expect(screen.getByRole('button', { name: 'List installations' })).toHaveClass('btn-outline-secondary');
    expect(screen.queryByText('Primary')).not.toBeInTheDocument();
    expect(service.setPrimaryIntegration).not.toHaveBeenCalled();
  });

  it.each([true, false])('respects explicit discovery opt-out when provider enabled is %s', async enabled => {
    service.getAvailableIntegrations.mockResolvedValue([{ provider: 'github', enabled, supportsAppOAuthFlow: false }]);
    renderSettings([authorization]);
    expect(await screen.findByRole('button', { name: 'Remove authorization for River' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'List installations' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reauthorize' })).not.toBeInTheDocument();
  });

  it('returns focus to the list action after closing the picker', async () => {
    service.getGithubAppInstallations.mockResolvedValue([]);
    const user = renderSettings();
    const list = await screen.findByRole('button', { name: 'List installations' });
    await user.click(list);
    expect(await screen.findByText(/No installations available/)).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(list).toHaveFocus());
  });

  it('discards a late installation list when the user returns to the overview', async () => {
    let finish!: () => void;
    service.getGithubAppInstallations.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve([]);
    }));
    const user = renderSettings();
    await user.click(await screen.findByRole('button', { name: 'List installations' }));
    await user.click(screen.getByRole('button', { name: 'Back to integrations' }));
    await act(async () => finish());

    expect(screen.getByRole('button', { name: 'View GitHub' })).toBeEnabled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('prevents duplicate links and refreshes the saved account after navigating away during a link', async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    service.getConnectedIntegrations.mockResolvedValue([authorization]);
    service.getGithubAppInstallations.mockResolvedValue([{ id: 42, accountId: 17, accountLogin: 'River' }]);
    service.linkGithubAppInstallationById.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const router = createMemoryRouter([{ path: '*', element: <IntegrationsSettings /> }], {
      initialEntries: ['/integrations', '/integrations/github'],
    });
    render(<RouterProvider router={router} />);

    await user.click(await screen.findByRole('button', { name: 'List installations' }));
    await user.click(await screen.findByRole('button', { name: 'Link River' }));
    await act(async () => { await router.navigate(-1); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(await screen.findByRole('button', { name: 'View GitHub' }));
    expect(screen.getByRole('button', { name: 'List installations' })).toBeDisabled();

    service.getConnectedIntegrations.mockResolvedValue([authorization, installation]);
    await act(async () => finish());
    expect(await screen.findByRole('heading', { name: /^Connected accounts\s*1$/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'List installations' })).toBeEnabled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(service.linkGithubAppInstallationById).toHaveBeenCalledOnce();
  });

  it('filters long lists without losing linked status, and clears search on reopen', async () => {
    service.getGithubAppInstallations.mockResolvedValue(Array.from({ length: 8 }, (_, index) => ({
      id: 42 + index, accountId: 17 + index, accountLogin: index ? `Studio-${index}` : 'River',
    })));
    const user = renderSettings();
    await user.click(await screen.findByRole('button', { name: 'List installations' }));
    const search = await screen.findByRole('searchbox', { name: 'Search installations' });
    await user.type(search, 'rivER');
    expect(screen.getByText('Linked')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Link Studio-1' })).not.toBeInTheDocument();
    await user.type(search, '99');
    expect(screen.getByText('No accounts match your search.')).toBeVisible();

    await user.click(screen.getByText('Close'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'List installations' }));
    expect(await screen.findByRole('button', { name: 'Link Studio-1' })).toBeEnabled();
    expect(screen.getByRole('searchbox')).toHaveValue('');
  });

  it('confirms that all installations are already linked', async () => {
    service.getGithubAppInstallations.mockResolvedValue([{ id: 42, accountId: 17, accountLogin: 'River' }]);
    const user = renderSettings();
    await user.click(await screen.findByRole('button', { name: 'List installations' }));
    expect(await screen.findByRole('dialog')).toHaveAccessibleDescription('All available installations are linked to GAIA.');
    expect(screen.queryByRole('button', { name: 'Link River' })).not.toBeInTheDocument();
  });

  it.each([
    ['refresh_rejected', /Reauthorize/],
    ['integration_method_unavailable', /unavailable on this server/],
    ['fetch_installations_failed', /Try again in a moment/],
  ] as const)('shows an actionable discovery failure for %s', async (code, message) => {
    service.getGithubAppInstallations.mockRejectedValue(new ApiClientError('Request failed', { code }));
    const user = renderSettings();
    await user.click(await screen.findByRole('button', { name: 'List installations' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'List installations' })).toBeEnabled();
  });

  it('protects a successful link while retrying a failed catalog refresh', async () => {
    service.getGithubAppInstallations.mockResolvedValue([{ id: 42, accountId: 17, accountLogin: 'River' }]);
    const user = renderSettings([authorization]);
    await user.click(await screen.findByRole('button', { name: 'List installations' }));
    service.getConnectedIntegrations.mockRejectedValueOnce(new Error('Offline'));
    await user.click(await screen.findByRole('button', { name: 'Link River' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('alert')).toHaveTextContent(/Linked the GitHub installation for River/);
    expect(screen.getByRole('button', { name: 'List installations' })).toBeDisabled();

    service.getConnectedIntegrations.mockResolvedValue([authorization, installation]);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: /^Connected accounts\s*1$/ })).toBeVisible();
    expect(service.linkGithubAppInstallationById).toHaveBeenCalledOnce();
  });
});
