import React from 'react';
import { FaLink, FaStar, FaUnlink } from 'react-icons/fa';
import type { AvailableIntegration, ConnectedAccount, ProviderInfo } from '../types';
import ProviderActions from './ProviderActions';

type Props = {
  integration: AvailableIntegration;
  providerInfo: ProviderInfo;
  accounts: ConnectedAccount[];
  primary?: ConnectedAccount;

  discoveryEnabled: boolean;

  showInstallApp: boolean;
  connectLoading: boolean;
  installAppLoading: boolean;
  enableDiscoveryLoading: boolean;

  onConnect: (provider: string) => void;
  onInstallApp: (provider: string) => void;
  onEnableGithubDiscovery: () => void;
};

const ProviderHeader: React.FC<Props> = ({
  integration,
  providerInfo,
  accounts,
  primary,
  discoveryEnabled,
  showInstallApp,
  connectLoading,
  installAppLoading,
  enableDiscoveryLoading,
  onConnect,
  onInstallApp,
  onEnableGithubDiscovery,
}) => {
  const ProviderIcon = providerInfo.Icon;

  return (
    <header className="provider-card__header">
      <div className="provider-identity">
        <div className="provider-logo" aria-hidden="true">
          <ProviderIcon />
        </div>

        <div className="provider-identity__text">
          <div className="provider-name-row">
            <span className="provider-name">Connected accounts</span>

            <span className="provider-chip" title="Connected accounts">
              {accounts.length} {accounts.length === 1 ? 'account' : 'accounts'}
            </span>

            {accounts.length > 0 ? (
              primary?.providerAccountUsername ? (
                <span className="provider-chip provider-chip--primary" title="Primary account">
                  <FaStar aria-hidden="true" /> {primary.providerAccountUsername}
                </span>
              ) : (
                <span className="provider-chip" title="Primary account">
                  <FaStar aria-hidden="true" /> No primary
                </span>
              )
            ) : (
              <span className="provider-chip" title="Connection status">
                <FaUnlink aria-hidden="true" /> Not connected
              </span>
            )}

            {integration.provider === 'github' && discoveryEnabled ? (
              <span className="provider-chip provider-chip--discovery" title="GitHub user authorization active">
                <FaLink aria-hidden="true" /> User authorized
              </span>
            ) : null}
          </div>

          <p className="provider-description">
            {integration.provider === 'github'
              ? 'Connect a personal account, install the GitHub App on a repository, or authorize GitHub to find existing installations.'
              : integration.description}
          </p>

          {integration.enabled ? <ProviderActions
            provider={integration.provider}
            showInstallApp={showInstallApp}
            showConnect={integration.supportsOAuthFlow !== false}
            showAppAuthorization={integration.supportsAppOAuthFlow ?? showInstallApp}
            connectLoading={connectLoading}
            installAppLoading={installAppLoading}
            enableDiscoveryLoading={enableDiscoveryLoading}
            onConnect={onConnect}
            onInstallApp={onInstallApp}
            onEnableGithubDiscovery={onEnableGithubDiscovery}
          /> : <p className="provider-description">New connections are unavailable on this deployment.</p>}
        </div>
      </div>
    </header>
  );
};

export default ProviderHeader;
