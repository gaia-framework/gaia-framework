import { CodeGitHubSettings } from './CodeGitHubSettings';
import type { GitHubAppInstallation } from '@gaia-framework/core-sdk';
import { ApiClientError } from '@gaia-framework/browser-sdk';
import { toast } from 'react-toastify';
import { FiGrid } from 'react-icons/fi';
import UserMcpEndpoints from "./components/UserMcpEndpoints";
import PersonalMcpAccounts from './components/PersonalMcpAccounts';
import GoogleIntegrationCard from './components/GoogleIntegrationCard';
import MicrosoftIntegrationCard from './components/MicrosoftIntegrationCard';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Spinner } from 'react-bootstrap';
import { FaArrowLeft } from 'react-icons/fa';
import { useTheme } from '../../../../hooks/useTheme';
import { useServices } from '../../../../hooks/useServices';
import './IntegrationsSettings.css';
import '../../../Layout/WorkspacePage.css';
import logger from '../../../../utils/logger';
import { useLocation, useMatch, useNavigate } from 'react-router-dom';
import { integrationPath, integrationSettingsHash, type IntegrationDetailProvider } from './navigation';
import { consumeGithubSetup, githubSetupReturnUrl } from './githubSetup';
import ProviderDetails from './components/ProviderDetails';
import WorkspaceProviderSummary from './components/WorkspaceProviderSummary';
import DisconnectModal from './modals/DisconnectModal';
import GithubInstallationsModal from './modals/GithubInstallationsModal';
import { getProviderInfo } from './providerDisplay';
import type { AvailableIntegration, ConnectedAccount, DisconnectModalState } from './types';

function discoveryFailure(error: unknown) {
  const code = error instanceof ApiClientError ? error.code : undefined;
  if (code === 'integration_method_unavailable') {
    return 'Listing installations is unavailable on this server.';
  }

  if (code === 'no_app_oauth_credential' || code === 'no_refresh_token' || code === 'refresh_rejected') {
    return 'GitHub authorization is no longer valid. Reauthorize to list installations.';
  }

  return 'Couldn’t load GitHub installations. Try again in a moment.';
}

const IntegrationsSettings: React.FC = () => {
  const [mcpAccounts, setMcpAccounts] = useState<string[]>();
  const [mcpEndpoints, setMcpEndpoints] = useState<string[]>();
  const mcpAvailable = !!mcpAccounts?.length || !!mcpEndpoints?.length;
  const mcpLoading = !mcpAccounts || !mcpEndpoints;
  const { integrationsService } = useServices();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const detailProvider = useMatch('/integrations/:provider')?.params.provider ?? null;
  const mcpPage = detailProvider === 'mcp';
  const rootRef = useRef<HTMLElement>(null);
  const overviewScroll = useRef(0);
  const previousProvider = useRef<IntegrationDetailProvider | null | undefined>(undefined);
  const searchRef = useRef<HTMLInputElement>(null);

  const openProvider = (provider: IntegrationDetailProvider | null) => {
    if (!provider && location.state?.integrationOverview === true) {
      void navigate(-1);

      return;
    }

    if (!detailProvider) overviewScroll.current = rootRef.current?.scrollTop ?? 0;

    void navigate(
      { pathname: integrationPath(provider), search: location.search },
      { replace: !provider, state: provider ? { integrationOverview: true } : null },
    );
  };

  useLayoutEffect(() => {
    if (previousProvider.current === detailProvider) return;

    const root = rootRef.current;
    const focusTarget = detailProvider || previousProvider.current === undefined
      ? root?.querySelector<HTMLElement>('.integrations-title')
      : document.getElementById(`manage-${previousProvider.current}-integration`);
    focusTarget?.focus({ preventScroll: true });

    if (root) root.scrollTop = detailProvider ? 0 : overviewScroll.current;

    previousProvider.current = detailProvider;
  }, [detailProvider]);

  // Route changes must not restart an in-flight consent verification or reload permission drafts.
  const navigateRef = useRef(navigate);
  useLayoutEffect(() => { navigateRef.current = navigate; }, [navigate]);
  const replaceCallbackUrl = useCallback((url: URL) => {
    void navigateRef.current({ pathname: url.pathname, search: url.search }, { replace: true });
  }, []);

  const [catalog, setCatalog] = useState<{ available: AvailableIntegration[]; connected: ConnectedAccount[] }>();
  const [loadFailure, setLoadFailure] = useState<string>();
  const [query, setQuery] = useState('');
  const latestRequest = useRef(0);
  const connected = useMemo(() => catalog?.connected ?? [], [catalog]);
  const [loading, setLoading] = useState(true);

  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [disconnectModal, setDisconnectModal] = useState<DisconnectModalState | null>(null);

  const [discoveryInstallations, setDiscoveryInstallations] = useState<GitHubAppInstallation[]>([]);
  const [installationError, setInstallationError] = useState<string>();
  const [showDiscoveryModal, setShowDiscoveryModal] = useState(false);
  const [linkingInstallationId, setLinkingInstallationId] = useState<string | null>(null);
  const [integrationError, setIntegrationError] = useState<string | null>(null);
  const interactionVersion = useRef(0);
  const focusPrimaryAfterLink = useRef(false);
  const invalidateInteractions = useCallback(() => { interactionVersion.current++; }, []);

  useLayoutEffect(() => {
    setIntegrationError(null);
    setShowDiscoveryModal(false);
    setDisconnectModal(null);
    setActionLoading(current => current === 'list-installations' ? null : current);

    return invalidateInteractions;
  }, [detailProvider, invalidateInteractions]);

  const fetchIntegrations = useCallback(async (completedAction?: string) => {
    const request = ++latestRequest.current;
    setLoading(true);

    try {
      const [avail, conn] = await Promise.all([
        integrationsService.getAvailableIntegrations(),
        integrationsService.getConnectedIntegrations(),
      ]);

      if (request !== latestRequest.current) return;
      setCatalog({ available: avail, connected: conn });
      setLoadFailure(undefined);
      if (completedAction) toast.success(completedAction);
    } catch (error) {
      logger.error('Failed to fetch integrations:', error);
      if (request !== latestRequest.current) return;
      setLoadFailure(completedAction
        ? `${completedAction} Couldn’t refresh the account list. Retry to see the latest changes.`
        : 'Couldn’t load integrations.');
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [integrationsService]);

  const invalidateRequests = useCallback(() => { latestRequest.current++; }, []);

  useEffect(() => {
    void fetchIntegrations();
    return invalidateRequests;
  }, [fetchIntegrations, invalidateRequests]);

  const connectedByProvider = useMemo(() => {
    const grouped: Record<string, ConnectedAccount[]> = Object.create(null);

    for (const acc of connected) {
      const key = acc.provider;

      if (!grouped[key]) grouped[key] = [];

      grouped[key].push(acc);
    }

    for (const provider of Object.keys(grouped)) {
      grouped[provider].sort((a, b) => {
        const ap = a.isPrimary ? 1 : 0;
        const bp = b.isPrimary ? 1 : 0;
        if (ap !== bp) return bp - ap;

        return (a.providerAccountUsername ?? '').localeCompare(b.providerAccountUsername ?? '');
      });
    }

    return grouped;
  }, [connected]);

  const [workspaceAvailability, setWorkspaceAvailability] = useState<Record<string, boolean>>({});
  const reportWorkspaceAvailability = useCallback((id: string, visible: boolean) => {
    setWorkspaceAvailability(previous => previous[id] === visible ? previous : { ...previous, [id]: visible });
  }, []);

  const providers = useMemo(() => {
    const items = new Map<string, AvailableIntegration>();
    for (const item of catalog?.available ?? []) {
      if (item.enabled || connectedByProvider[item.provider]?.length) items.set(item.provider, item);
    }
    for (const account of connected) {
      if (!items.has(account.provider)) items.set(account.provider, { provider: account.provider, enabled: false });
    }
    for (const [id, visible] of Object.entries(workspaceAvailability)) {
      if (visible && !items.has(id)) items.set(id, { provider: id, enabled: false });
    }
    return Array.from(items.values());
  }, [catalog, connected, connectedByProvider, workspaceAvailability]);
  const normalizedQuery = query.trim().toLowerCase();
  const matches = (item: AvailableIntegration) =>
    [item.provider, item.name, item.description, item.provider === 'x' ? 'Twitter' : undefined, getProviderInfo(item.provider, item.name).label]
      .some(value => value?.toLowerCase().includes(normalizedQuery));
  const mcpMatches = mcpAvailable && ['MCP servers', 'Remote tools', ...(mcpAccounts ?? []), ...(mcpEndpoints ?? [])]
    .some(label => label.toLowerCase().includes(normalizedQuery));
  const selected = providers.find(item => item.provider === detailProvider);
  const githubAuthorized = connectedByProvider.github?.some(account => account.authType === 'app_oauth');
  const linking = detailProvider === 'github' && linkingInstallationId !== null;
  const blockedAction = loadFailure ? 'stale' : actionLoading;
  const canLinkGithub = selected?.provider === 'github' && !!selected.enabled
    && selected.supportsAppInstallationLink !== false && selected.supportsAppOAuthFlow !== false;
  const providerHeading = detailProvider ? getProviderInfo(detailProvider, selected?.name) : null;
  const HeadingIcon = providerHeading?.Icon ?? FiGrid;

  const startAuthorization = async (provider: string, action: 'connect' | 'install-app' | 'authorize') => {
    const redirectUri = `${window.location.origin}/${integrationSettingsHash(provider)}`;
    setIntegrationError(null);
    setActionLoading(`${action}-${provider}`);

    try {
      if (action === 'authorize') {
        const returnUrl = canLinkGithub && !githubAuthorized ? githubSetupReturnUrl(redirectUri) : redirectUri;
        await integrationsService.startGithubAppDiscovery(returnUrl);
      } else if (action === 'install-app') {
        await integrationsService.installApp(provider, redirectUri);
      } else {
        await integrationsService.connectIntegration(provider, redirectUri);
      }
    } catch {
      setIntegrationError('Could not start the connection. Try again.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSetPrimary = async (provider: string, accountId: string) => {
    const request = interactionVersion.current;
    setActionLoading(`primary-${provider}-${accountId}`);

    try {
      setIntegrationError(null);
      await integrationsService.setPrimaryIntegration(provider, accountId);
      await fetchIntegrations('Primary account updated.');
    } catch (error) {
      if (request !== interactionVersion.current) return;

      setIntegrationError(error instanceof ApiClientError && error.code === 'ambiguous_account'
        ? 'Two GitHub connections share this ID. Neither can be set as primary while both are connected.'
        : 'The primary account could not be changed. Try again.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleDisconnect = async (
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string,
    authType?: string
  ) => {
    const request = interactionVersion.current;
    setActionLoading(`disconnect-${provider}-${providerAccountId}-${authType}`);

    try {
      setIntegrationError(null);
      await integrationsService.disconnectIntegration(provider, providerAccountUsername, authType);
      await fetchIntegrations(authType === 'app_oauth' ? 'GitHub authorization removed.' : 'Account disconnected.');
    } catch {
      if (request !== interactionVersion.current) return;

      setIntegrationError('The account could not be disconnected. Check its status and try again.');
    } finally {
      setActionLoading(null);
      setDisconnectModal(null);
    }
  };

  const handleShowInstallations = useCallback(async () => {
    const request = ++interactionVersion.current;
    focusPrimaryAfterLink.current = false;
    setIntegrationError(null);
    setInstallationError(undefined);
    setActionLoading('list-installations');

    try {
      const installs = await integrationsService.getGithubAppInstallations();

      if (request !== interactionVersion.current) return;
      setDiscoveryInstallations(installs);
      setShowDiscoveryModal(true);
    } catch (e) {
      if (request !== interactionVersion.current) return;
      logger.error('Failed to fetch installations:', e);
      setIntegrationError(discoveryFailure(e));
    } finally {
      if (request === interactionVersion.current) setActionLoading(null);
    }
  }, [integrationsService]);

  useEffect(() => {
    if (loading) return;

    const setup = consumeGithubSetup(location.search);
    if (!setup) return;

    void navigate({ pathname: location.pathname, search: setup.cleanSearch, hash: location.hash }, {
      replace: true,
      state: location.state,
    });

    if (setup.requested && !loadFailure && canLinkGithub && githubAuthorized) {
      void handleShowInstallations();
    }
  }, [loading, location, navigate, loadFailure, canLinkGithub, githubAuthorized, handleShowInstallations]);

  const restoreInstallationFocus = () => {
    const page = rootRef.current;
    if (!page || previousProvider.current !== 'github') return;

    const primary = focusPrimaryAfterLink.current && page.querySelector<HTMLElement>('.integration-set-primary:enabled');
    const target = primary || page.querySelector<HTMLElement>('.integration-list-installations:enabled')
      || page.querySelector<HTMLElement>('.alert button:enabled');
    target?.focus();
  };

  const handleLinkInstallation = async (installationId: string, accountLogin: string, accountType?: string) => {
    const request = interactionVersion.current;
    setInstallationError(undefined);
    setLinkingInstallationId(installationId);

    try {
      await integrationsService.linkGithubAppInstallationById(installationId, accountLogin, accountType);
      await fetchIntegrations(`Linked the GitHub installation for ${accountLogin}.`);

      if (request !== interactionVersion.current) return;

      focusPrimaryAfterLink.current = !connectedByProvider.github?.some(account => account.authType !== 'app_oauth');
      setShowDiscoveryModal(false);
    } catch (e) {
      if (request !== interactionVersion.current) return;

      logger.error('Failed to link installation:', e);
      setInstallationError(`Could not link ${accountLogin}. Check your GitHub access and try again.`);
    } finally {
      setLinkingInstallationId(null);
    }
  };

  const disconnectProviderLabel = disconnectModal
    ? getProviderInfo(disconnectModal.provider, providers.find(item => item.provider === disconnectModal.provider)?.name).label
    : '';

  const disconnecting =
    !!disconnectModal &&
    actionLoading === `disconnect-${disconnectModal.provider}-${disconnectModal.providerAccountId}-${disconnectModal.authType}`;

  return (
    <main ref={rootRef} className={`integrations-settings-root integrations-page workspace-page-scroll ${theme}`} data-bs-theme={theme} aria-labelledby="integrations-heading">
      <div className="workspace-page-body">
      <header className="workspace-page-header">
        <div className="integrations-header__text">
          {!detailProvider && location.state?.fromSettings === true && (
            <Button variant="link" className="workspace-integrations-back" onClick={() => void navigate(-1)}>
              <FaArrowLeft aria-hidden="true" />
              Back to Settings
            </Button>
          )}
          {detailProvider && (
            <Button variant="link" className="workspace-integrations-back" aria-label="Back to integrations" onClick={() => openProvider(null)}>
              <FaArrowLeft aria-hidden="true" />
              Integrations
            </Button>
          )}
          <div className="workspace-heading">
            <span className="workspace-heading__icon" aria-hidden="true"><HeadingIcon /></span>
            <div>
              <h1 id="integrations-heading" tabIndex={-1} className="integrations-title">
                {providerHeading?.label ?? 'Integrations'}
              </h1>
              {!detailProvider && <p>Connect the services you want to use with GAIA.</p>}
            </div>
          </div>
        </div>
        {!detailProvider && <div className="workspace-page-actions">
          <Button variant="outline-secondary" onClick={() => void navigate('/desk')}>Desk</Button>
        </div>}
      </header>

      {integrationError ? (
        <Alert variant="danger" dismissible onClose={() => setIntegrationError(null)}>
          {integrationError}
        </Alert>
      ) : null}

      {loadFailure && <Alert variant="warning">
        {loadFailure}{' '}
        <Button variant="link" size="sm" disabled={loading} onClick={() => void fetchIntegrations()}>Retry</Button>
      </Alert>}
      {detailProvider === 'github' && !!connectedByProvider.github?.length && <CodeGitHubSettings />}
      {!detailProvider && (providers.length > 0 || mcpAvailable) && <label className="integration-search">
        {"Search integrations"}
        <input ref={searchRef} type="search" className="form-control" value={query} placeholder="Provider or service name"
          onChange={event => setQuery(event.target.value)} />
      </label>}
      {loading && !catalog && (
        <div className="integrations-loading">
          <Spinner animation="border" role="status" aria-label="Loading integrations" />
        </div>
      )}
      <div className={`integrations-grid ${detailProvider ? 'integration-detail gaia-themed-actions' : 'integration-catalog'}`}>
        {(['google', 'microsoft'] as const).map(id => {
          const item = providers.find(provider => provider.provider === id);
          if (!catalog && detailProvider !== id) return null;
          const Card = id === 'google' ? GoogleIntegrationCard : MicrosoftIntegrationCard;
          return <div key={id} hidden={detailProvider ? detailProvider !== id : !item || !matches(item)}>
            <Card onAvailability={reportWorkspaceAvailability} replaceCallbackUrl={replaceCallbackUrl} authorizationAvailable={!!item?.enabled}
              onManage={detailProvider === id ? undefined : () => openProvider(id)} />
          </div>;
        })}
        {catalog && !loadFailure && !detailProvider && !mcpLoading && !mcpAvailable && !providers.length && Object.keys(workspaceAvailability).length === 2 && (
          <output className="workspace-empty">
            <FiGrid aria-hidden="true" />
            No integrations enabled on this deployment.
          </output>
        )}
        {catalog && !detailProvider && (!!providers.length || mcpAvailable) && !mcpLoading && !mcpMatches && !providers.some(matches) && (
          <div>
            <output className="mb-1">No integrations match your search.</output>
            <Button variant="link" className="workspace-integrations-back m-0" onClick={() => {
              setQuery('');
              searchRef.current?.focus();
            }}>Clear search</Button>
          </div>
        )}
        {catalog && detailProvider && !mcpPage && detailProvider !== 'google' && detailProvider !== 'microsoft' && !selected && <output>This integration is unavailable.</output>}
        {providers.filter(item => item.provider !== 'google' && item.provider !== 'microsoft' && (detailProvider ? item.provider === detailProvider : matches(item))).map(integration => {
          const providerInfo = getProviderInfo(integration.provider, integration.name);
          const providerConnected = connectedByProvider[integration.provider] || [];

          // Normal accounts (exclude app_oauth “discovery credential”)
          const accounts = providerConnected.filter((acc) => acc.authType !== 'app_oauth');

          // GitHub-only discovery credentials
          const discoveryAccounts =
            integration.provider === 'github'
              ? providerConnected.filter((acc) => acc.authType === 'app_oauth')
              : [];

          if (!detailProvider) {
            return <WorkspaceProviderSummary key={integration.provider} provider={integration.provider}
              label={providerInfo.label} description={integration.description}
              accountCount={accounts.length} attentionCount={0} loading={false}
              status={!accounts.length && discoveryAccounts.length ? 'User authorized' : undefined}
              authorizationAvailable={!!integration.enabled}
              actionLabel={`View ${providerInfo.label}`}
              onManage={() => openProvider(integration.provider)} />;
          }

          return (
            <ProviderDetails
              key={integration.provider}
              integration={integration}
              providerInfo={providerInfo}
              accounts={accounts}
              discoveryAccounts={discoveryAccounts}
              actionLoading={linking ? 'link-installation' : blockedAction}
              onConnect={provider => startAuthorization(provider, 'connect')}
              onInstallApp={provider => startAuthorization(provider, 'install-app')}
              onEnableGithubDiscovery={() => startAuthorization('github', 'authorize')}
              onListInstallations={handleShowInstallations}
              onSetPrimary={handleSetPrimary}
              onRequestDisconnect={(
                provider,
                providerAccountId,
                providerAccountUsername,
                authType
              ) =>
                setDisconnectModal({ provider, providerAccountId, providerAccountUsername, authType })
              }
            />
          );
        })}
        {!detailProvider && mcpMatches && <WorkspaceProviderSummary provider="mcp" label="MCP servers"
          description="Connect accounts and manage remote tools" showStatus={false} accountCount={0} attentionCount={0}
          loading={false} authorizationAvailable actionLabel="Manage MCP servers" onManage={() => openProvider('mcp')} />}
        {(!detailProvider || mcpPage) && <>
          <PersonalMcpAccounts visible={mcpPage} onCatalog={setMcpAccounts} onCallback={replaceCallbackUrl} />
          <UserMcpEndpoints visible={mcpPage} onCatalog={setMcpEndpoints} />
        </>}
        {mcpPage && !mcpAvailable && <output>{mcpLoading ? 'Loading MCP servers…' : 'No personal MCP servers are available on this deployment.'}</output>}
      </div>

      <DisconnectModal
        state={disconnectModal}
        providerLabel={disconnectProviderLabel}
        disconnecting={disconnecting}
        onClose={() => setDisconnectModal(null)}
        onConfirm={(provider, providerAccountId, providerAccountUsername, authType) => handleDisconnect(provider, providerAccountId, providerAccountUsername, authType)}
      />

      <GithubInstallationsModal
        show={showDiscoveryModal}
        installations={discoveryInstallations}
        error={installationError}
        connected={connected}
        linkingInstallationId={linkingInstallationId}
        canLink={canLinkGithub}
        onInstall={selected?.enabled && selected.supportsAppInstallFlow ? () => {
          setShowDiscoveryModal(false);
          void startAuthorization('github', 'install-app');
        } : undefined}
        onExited={restoreInstallationFocus}
        onClose={() => setShowDiscoveryModal(false)}
        onLink={handleLinkInstallation}
      />
      </div>
    </main>
  );
};

export default IntegrationsSettings;
