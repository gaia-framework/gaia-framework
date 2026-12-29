import { Button, Spinner } from 'react-bootstrap';
import { FiKey, FiList, FiPlus, FiRefreshCw, FiUnlock } from 'react-icons/fi';
import type { ConnectedAccount } from '../types';
import DisconnectButton from './DisconnectButton';

interface Props {
  discoveryAccounts: ConnectedAccount[];
  canInstall: boolean;
  canList: boolean;
  canLink: boolean;
  primaryAction: boolean;
  canAuthorize: boolean;
  busy: boolean;
  discoveryLoading: boolean;
  enableDiscoveryLoading: boolean;
  installAppLoading: boolean;
  onInstallApp(provider: string): void;
  onEnableGithubDiscovery(): void;
  onListInstallations(): void;
  onRequestDisconnect(provider: string, accountId: string, username: string, authType?: string): void;
}

function authorizationHelp(authorized: boolean, canAuthorize: boolean, canList: boolean, canLink: boolean) {
  if (authorized && !canList) return 'Listing installations is unavailable on this server.';
  if (!authorized && !canAuthorize) return 'Install the GitHub App to connect selected repositories.';
  if (!canLink) return 'You can view installations. Linking is disabled on this server.';
  if (!authorized) return 'Authorize GAIA to find existing installations, then choose which ones to link.';

  return null;
}

export default function GithubDiscoveryPanel({
  discoveryAccounts, canInstall, canList, canLink, primaryAction, canAuthorize, busy,
  discoveryLoading, enableDiscoveryLoading,
  installAppLoading, onInstallApp, onEnableGithubDiscovery, onListInstallations, onRequestDisconnect,
}: Readonly<Props>) {
  const authorized = discoveryAccounts.length > 0;
  const help = authorizationHelp(authorized, canAuthorize, canList, canLink);
  const reauthorize = canAuthorize && (
    <Button
      size="sm"
      variant="link"
      className="integration-authorize"
      disabled={busy}
      onClick={onEnableGithubDiscovery}
      aria-busy={enableDiscoveryLoading}
    >
      {enableDiscoveryLoading ? <Spinner size="sm" animation="border" /> : <FiRefreshCw aria-hidden="true" />}
      Reauthorize
    </Button>
  );

  return (
    <section aria-labelledby="github-app-title">
      <div className="integration-section-heading">
        <div>
          <h2 id="github-app-title">GitHub App access</h2>
          {help && <p id="github-app-description" className="integration-hint">{help}</p>}
          {authorized && (
            <ul className="integration-grants" aria-label="GitHub user authorizations">
              {discoveryAccounts.map(account => (
                <li key={account.providerAccountId ?? account.providerAccountUsername} className="integration-grant">
                  <div className="integration-grant-user">
                    <FiKey aria-hidden="true" />
                    <span>Authorized as <strong>{account.providerAccountUsername || 'Unknown'}</strong></span>
                  </div>
                  <div className="integration-grant-actions">
                    {discoveryAccounts.length === 1 && reauthorize}
                    <DisconnectButton account={account} disabled={busy} onRequest={onRequestDisconnect} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {discoveryAccounts.length > 1 && reauthorize}
        </div>
        <div className="integration-actions">
          {canList && (
            <Button
              className="integration-list-installations"
              size="sm"
              variant={primaryAction ? 'primary' : 'outline-secondary'}
              onClick={() => { if (!busy) onListInstallations(); }}
              aria-disabled={busy}
              disabled={busy && !discoveryLoading}
              aria-busy={discoveryLoading}
              aria-describedby={help ? 'github-app-description' : undefined}
            >
              {discoveryLoading ? <Spinner size="sm" animation="border" /> : <FiList aria-hidden="true" />}
              {discoveryLoading ? 'Loading…' : 'List installations'}
            </Button>
          )}
          {canAuthorize && !authorized && (
            <Button
              size="sm"
              variant={primaryAction ? 'primary' : 'outline-secondary'}
              disabled={busy}
              onClick={onEnableGithubDiscovery}
              aria-busy={enableDiscoveryLoading}
              aria-describedby="github-app-description"
            >
              {enableDiscoveryLoading ? <Spinner size="sm" animation="border" /> : <FiUnlock aria-hidden="true" />}
              Authorize GitHub App
            </Button>
          )}
          {canInstall && (
            <Button
              size="sm"
              variant={primaryAction && !canAuthorize && !authorized ? 'primary' : 'outline-secondary'}
              disabled={busy}
              onClick={() => onInstallApp('github')}
              aria-busy={installAppLoading}
            >
              {installAppLoading ? <Spinner size="sm" animation="border" /> : <FiPlus aria-hidden="true" />}
              Install App
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
