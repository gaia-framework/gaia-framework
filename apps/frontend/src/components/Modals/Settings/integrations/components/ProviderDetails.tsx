import { Button, Spinner } from 'react-bootstrap';
import { FiPlus } from 'react-icons/fi';
import type { AvailableIntegration, ConnectedAccount, ProviderInfo } from '../types';
import AccountsList from './AccountsList';
import GithubDiscoveryPanel from './GithubDiscoveryPanel';

interface Props {
  integration: AvailableIntegration;
  providerInfo: ProviderInfo;
  accounts: ConnectedAccount[];
  discoveryAccounts: ConnectedAccount[];
  actionLoading: string | null;
  onConnect(provider: string): void;
  onInstallApp(provider: string): void;
  onEnableGithubDiscovery(): void;
  onListInstallations(): void;
  onSetPrimary(provider: string, accountId: string): void;
  onRequestDisconnect(provider: string, accountId: string, username: string, authType?: string): void;
}

function accountHint(accounts: ConnectedAccount[], integration: AvailableIntegration, awaitingLink: boolean) {
  if (accounts.some(account => account.isPrimary)) {
    return 'GAIA uses your primary account unless you choose another.';
  }

  if (accounts.length === 1) return 'Set this account as primary so GAIA uses it by default.';
  if (accounts.length > 1) return 'Choose the account GAIA should use by default.';
  if (awaitingLink) return 'GitHub is authorized. Choose an installation to finish connecting.';
  if (integration.provider !== 'github' && integration.description) return integration.description;

  return 'No accounts connected.';
}

export default function ProviderDetails({
  integration, providerInfo, accounts, discoveryAccounts, actionLoading,
  onConnect, onInstallApp, onEnableGithubDiscovery, onListInstallations,
  onSetPrimary, onRequestDisconnect,
}: Readonly<Props>) {
  const { provider, enabled, supportsOAuthFlow, supportsAppInstallFlow, supportsAppOAuthFlow } = integration;
  const github = provider === 'github';
  const canAuthorize = !!(enabled && (supportsAppOAuthFlow ?? supportsAppInstallFlow));
  const canInstall = !!(enabled && supportsAppInstallFlow);
  const canConnect = enabled && supportsOAuthFlow !== false;
  const hasAppAccess = github && (discoveryAccounts.length > 0 || canAuthorize || canInstall);
  // Older catalogs can omit discovery support even with a saved authorization.
  const canList = supportsAppOAuthFlow !== false && discoveryAccounts.length > 0;
  const canLink = !!enabled && supportsAppOAuthFlow !== false && integration.supportsAppInstallationLink !== false;
  const emphasizeAppAccess = !canConnect || (canLink && (canAuthorize || canList));
  const setup = accounts.length === 0;
  const busy = !!actionLoading;
  const connectLoading = actionLoading === `connect-${provider}`;
  const connectButton = canConnect && (
    <Button
      size="sm"
      variant={hasAppAccess && (emphasizeAppAccess || !setup) ? 'outline-secondary' : 'primary'}
      disabled={busy}
      onClick={() => onConnect(provider)}
      aria-busy={connectLoading}
      aria-describedby={hasAppAccess ? 'github-oauth-description' : undefined}
    >
      {connectLoading ? <Spinner size="sm" animation="border" /> : <FiPlus aria-hidden="true" />}
      {hasAppAccess ? 'Connect via OAuth' : 'Connect account'}
    </Button>
  );

  return (
    <div className="provider-details">
      {!enabled && <p className="integration-hint">New connections are unavailable on this deployment.</p>}
      <section aria-labelledby="connected-accounts-title">
        <div className="integration-section-heading">
          <div>
            <h2 id="connected-accounts-title">
              {"Connected accounts"}
              <span className="integration-count">{accounts.length}</span>
            </h2>
            <p className="integration-hint">{accountHint(accounts, integration, canList && canLink)}</p>
          </div>
          {!hasAppAccess && connectButton}
        </div>
        {accounts.length > 0 && (
          <AccountsList
            accounts={accounts}
            actionLoading={actionLoading}
            onSetPrimary={onSetPrimary}
            onRequestDisconnect={onRequestDisconnect}
          />
        )}
      </section>

      {hasAppAccess && (
        <GithubDiscoveryPanel
          discoveryAccounts={discoveryAccounts}
          canInstall={canInstall}
          canList={canList}
          canLink={canLink}
          primaryAction={setup && emphasizeAppAccess}
          canAuthorize={canAuthorize}
          busy={busy}
          discoveryLoading={actionLoading === 'list-installations'}
          installAppLoading={actionLoading === 'install-app-github'}
          enableDiscoveryLoading={actionLoading === 'authorize-github'}
          onInstallApp={onInstallApp}
          onEnableGithubDiscovery={onEnableGithubDiscovery}
          onListInstallations={onListInstallations}
          onRequestDisconnect={onRequestDisconnect}
        />
      )}
      {hasAppAccess && canConnect && (
        <section aria-labelledby="github-oauth-title">
          <div className="integration-section-heading">
            <div>
              <h2 id="github-oauth-title">Direct connection (OAuth)</h2>
              <p id="github-oauth-description" className="integration-hint">
                Use your personal GitHub account without installing the app.
              </p>
            </div>
            {connectButton}
          </div>
        </section>
      )}

      {!github && canInstall && (
        <Button variant="outline-secondary" disabled={busy} onClick={() => onInstallApp(provider)}>
          Install {providerInfo.label} App
        </Button>
      )}
    </div>
  );
}
