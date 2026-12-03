import React from 'react';
import type { AvailableIntegration, ConnectedAccount, ProviderInfo } from '../types';
import ProviderBody from './ProviderBody';
import ProviderHeader from './ProviderHeader';

type Props = {
  integration: AvailableIntegration;
  providerInfo: ProviderInfo;
  brandStyle: React.CSSProperties;

  accounts: ConnectedAccount[];
  discoveryAccounts: ConnectedAccount[];
  primary?: ConnectedAccount;

  showInstallApp: boolean;

  connectLoading: boolean;
  installAppLoading: boolean;
  enableDiscoveryLoading: boolean;
  discoveryLoading: boolean;
  actionLoading: string | null;

  onConnect: (provider: string) => void;
  onInstallApp: (provider: string) => void;
  onEnableGithubDiscovery: () => void;
  onListInstallations: () => void;

  onSetPrimary: (provider: string, accountId: string) => void;
  onRequestDisconnect: (provider: string, accountId: string, username: string, authType?: string) => void;
};

const ProviderCard: React.FC<Props> = ({
  integration,
  providerInfo,
  brandStyle,
  accounts,
  discoveryAccounts,
  primary,
  showInstallApp,
  connectLoading,
  installAppLoading,
  enableDiscoveryLoading,
  discoveryLoading,
  actionLoading,
  onConnect,
  onInstallApp,
  onEnableGithubDiscovery,
  onListInstallations,
  onSetPrimary,
  onRequestDisconnect,
}) => {
  return (
    <section
      className="provider-card"
      style={brandStyle}
      aria-label={`${providerInfo.label} integration`}
    >
      <ProviderHeader
        integration={integration}
        providerInfo={providerInfo}
        accounts={accounts}
        primary={primary}
        discoveryEnabled={integration.provider === 'github' && discoveryAccounts.length > 0}
        showInstallApp={showInstallApp}
        connectLoading={connectLoading}
        installAppLoading={installAppLoading}
        enableDiscoveryLoading={enableDiscoveryLoading}
        onConnect={onConnect}
        onInstallApp={onInstallApp}
        onEnableGithubDiscovery={onEnableGithubDiscovery}
      />

      <ProviderBody
        integration={integration}
        accounts={accounts}
        discoveryAccounts={discoveryAccounts}
        discoveryLoading={discoveryLoading}
        actionLoading={actionLoading}
        onListInstallations={onListInstallations}
        onSetPrimary={onSetPrimary}
        onRequestDisconnect={onRequestDisconnect}
      />
    </section>
  );
};

export default ProviderCard;
