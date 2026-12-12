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
import ProviderCard from './components/ProviderCard';
import WorkspaceProviderSummary from './components/WorkspaceProviderSummary';
import DisconnectModal from './modals/DisconnectModal';
import GithubInstallationsModal from './modals/GithubInstallationsModal';
import { getProviderInfo } from './providerDisplay';
import type { AvailableIntegration, ConnectedAccount, DisconnectModalState } from './types';
import { getBrandChipColor } from './utils';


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
  const [loadFailed, setLoadFailed] = useState(false);
  const [query, setQuery] = useState('');
  const latestRequest = useRef(0);
  const connected = useMemo(() => catalog?.connected ?? [], [catalog]);
  const [loading, setLoading] = useState(true);

  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [disconnectModal, setDisconnectModal] = useState<DisconnectModalState | null>(null);
  const [linkAppLoading, setLinkAppLoading] = useState<string | null>(null);

  const [discoveryInstallations, setDiscoveryInstallations] = useState<any[]>([]);
  const [installationError, setInstallationError] = useState<string>();
  const [showDiscoveryModal, setShowDiscoveryModal] = useState(false);
  const [discoveryLoading, setDiscoveryLoading] = useState(false);
  const [linkingInstallationId, setLinkingInstallationId] = useState<string | null>(null);
  const [integrationError, setIntegrationError] = useState<string | null>(null);

  const fetchIntegrations = useCallback(async () => {
    const request = ++latestRequest.current;
    setLoading(true);

    try {
      const [avail, conn] = await Promise.all([
        integrationsService.getAvailableIntegrations(),
        integrationsService.getConnectedIntegrations(),
      ]);

      if (request !== latestRequest.current) return;
      setCatalog({ available: avail, connected: conn });
      setLoadFailed(false);
    } catch (error) {
      logger.error('Failed to fetch integrations:', error);
      if (request === latestRequest.current) setLoadFailed(true);
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [integrationsService]);

  useEffect(() => {
    void fetchIntegrations();
    return () => { latestRequest.current++; };
  }, [fetchIntegrations]);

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
      if (item.enabled) items.set(item.provider, item);
    }
    for (const account of connected) {
      if (!items.has(account.provider)) items.set(account.provider, { provider: account.provider, enabled: false });
    }
    for (const [id, visible] of Object.entries(workspaceAvailability)) {
      if (visible && !items.has(id)) items.set(id, { provider: id, enabled: false });
    }
    return Array.from(items.values());
  }, [catalog, connected, workspaceAvailability]);
  const normalizedQuery = query.trim().toLowerCase();
  const matches = (item: AvailableIntegration) =>
    [item.provider, item.name, item.description, item.provider === 'x' ? 'Twitter' : undefined, getProviderInfo(item.provider, item.name).label]
      .some(value => value?.toLowerCase().includes(normalizedQuery));
  const mcpMatches = mcpAvailable && ['MCP servers', 'Remote tools', ...(mcpAccounts ?? []), ...(mcpEndpoints ?? [])]
    .some(label => label.toLowerCase().includes(normalizedQuery));
  const selected = providers.find(item => item.provider === detailProvider);

  const handleConnect = async (provider: string) => {
    setActionLoading(`connect-${provider}`);

    try {
      await integrationsService.connectIntegration(provider, `${window.location.origin}/${integrationSettingsHash(provider)}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleInstallApp = async (provider: string) => {
    setActionLoading(`install-app-${provider}`);

    try {
      await integrationsService.installApp(provider, `${window.location.origin}/${integrationSettingsHash(provider)}`);
      // Redirect occurs here
    } finally {
      setActionLoading(null);
    }
  };

  const handleEnableGithubDiscovery = async () => {
    setIntegrationError(null);
    setLinkAppLoading('github');

    try {
      await integrationsService.startGithubAppDiscovery(`${window.location.origin}/${integrationSettingsHash('github')}`);
      // Redirect occurs here
    } finally {
      setLinkAppLoading(null);
    }
  };

  const handleSetPrimary = async (provider: string, accountId: string) => {
    setActionLoading(`primary-${provider}-${accountId}`);

    try {
      setIntegrationError(null);
      await integrationsService.setPrimaryIntegration(provider, accountId);
      await fetchIntegrations();
    } catch {
      setIntegrationError('The primary account could not be changed. Try again.');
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
    setActionLoading(`disconnect-${provider}-${providerAccountId}-${authType}`);

    try {
      setIntegrationError(null);
      await integrationsService.disconnectIntegration(provider, providerAccountUsername, authType);
      await fetchIntegrations();
    } catch {
      setIntegrationError('The account could not be disconnected. Check its status and try again.');
    } finally {
      setActionLoading(null);
      setDisconnectModal(null);
    }
  };

  const handleShowInstallations = async () => {
    setIntegrationError(null);
    setInstallationError(undefined);
    setDiscoveryLoading(true);

    try {
      const installs = await integrationsService.getGithubAppInstallations();

      setDiscoveryInstallations(installs);
      setShowDiscoveryModal(true);
    } catch (e) {
      logger.error('Failed to fetch installations:', e);
      setIntegrationError('GitHub authorization is unavailable. Authorize GitHub again and retry.');
    } finally {
      setDiscoveryLoading(false);
    }
  };

  const handleLinkInstallation = async (installationId: string, accountLogin: string, accountType?: string) => {
    setInstallationError(undefined);
    setLinkingInstallationId(installationId);

    try {
      await integrationsService.linkGithubAppInstallationById(installationId, accountLogin, accountType);
      await fetchIntegrations();

      setShowDiscoveryModal(false);
    } catch (e) {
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
            <span className="workspace-heading__icon" aria-hidden="true"><FiGrid /></span>
            <div>
              <h1 id="integrations-heading" tabIndex={-1} className="integrations-title">
                {detailProvider ? getProviderInfo(detailProvider, selected?.name).label : 'Integrations'}
              </h1>
              {!detailProvider && <p>Connect the services you want to use with GAIA.</p>}
            </div>
          </div>
        </div>
      </header>

      {integrationError ? (
        <Alert variant="danger" dismissible onClose={() => setIntegrationError(null)}>
          {integrationError}
        </Alert>
      ) : null}

      {loadFailed && <Alert variant="warning">
        Couldn’t load integrations.{catalog && ' Showing the last available list.'}{' '}
        <Button variant="link" size="sm" disabled={loading} onClick={() => void fetchIntegrations()}>Retry</Button>
      </Alert>}
      {!detailProvider && (providers.length > 0 || mcpAvailable) && <label className="integration-search">
        Search integrations
        <input ref={searchRef} type="search" className="form-control" value={query} placeholder="Provider or service name"
          onChange={event => setQuery(event.target.value)} />
      </label>}
      {loading && !catalog && (
        <div className="integrations-loading">
          <Spinner animation="border" role="status" aria-label="Loading integrations" />
        </div>
      )}
      <div className={`integrations-grid ${detailProvider ? 'integration-detail' : 'integration-catalog'}`}>
        {(['google', 'microsoft'] as const).map(id => {
          const item = providers.find(provider => provider.provider === id);
          if (!catalog && detailProvider !== id) return null;
          const Card = id === 'google' ? GoogleIntegrationCard : MicrosoftIntegrationCard;
          return <div key={id} hidden={detailProvider ? detailProvider !== id : !item || !matches(item)}>
            <Card onAvailability={reportWorkspaceAvailability} replaceCallbackUrl={replaceCallbackUrl} authorizationAvailable={!!item?.enabled}
              onManage={detailProvider === id ? undefined : () => openProvider(id)} />
          </div>;
        })}
        {catalog && !loadFailed && !detailProvider && !mcpLoading && !mcpAvailable && !providers.length && Object.keys(workspaceAvailability).length === 2 && (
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

          const connectLoading = actionLoading === `connect-${integration.provider}`;
          const installAppLoading = actionLoading === `install-app-${integration.provider}`;

          const brandChip = getBrandChipColor(providerInfo.color, theme);

          const brandStyle = {
            '--brand': providerInfo.color,
            '--brand-chip': brandChip,
          } as React.CSSProperties;

          const showInstallApp = !!integration.supportsAppInstallFlow;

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
            <ProviderCard
              key={integration.provider}
              integration={integration}
              providerInfo={providerInfo}
              brandStyle={brandStyle}
              primary={accounts.find(account => account.isPrimary)}
              accounts={accounts}
              discoveryAccounts={discoveryAccounts}
              showInstallApp={showInstallApp}
              connectLoading={connectLoading}
              installAppLoading={installAppLoading}
              enableDiscoveryLoading={linkAppLoading === 'github'}
              discoveryLoading={discoveryLoading}
              actionLoading={actionLoading}
              onConnect={handleConnect}
              onInstallApp={handleInstallApp}
              onEnableGithubDiscovery={handleEnableGithubDiscovery}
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
        canLink={catalog?.available.some(integration => integration.provider === 'github'
          && integration.enabled && integration.supportsAppInstallationLink !== false) ?? false}
        onClose={() => setShowDiscoveryModal(false)}
        onLink={handleLinkInstallation}
      />
      </div>
    </main>
  );
};

export default IntegrationsSettings;
