import React from 'react';
import type { AvailableIntegration, ConnectedAccount } from '../types';
import AccountsList from './AccountsList';
import GithubDiscoveryPanel from './GithubDiscoveryPanel';

type Props = {
  integration: AvailableIntegration;

  accounts: ConnectedAccount[];
  discoveryAccounts: ConnectedAccount[];

  discoveryLoading: boolean;
  actionLoading: string | null;

  onListInstallations: () => void;

  onSetPrimary: (provider: string, accountId: string) => void;
  onRequestDisconnect: (provider: string, accountId: string, username: string, authType?: string) => void;
};

const ProviderBody: React.FC<Props> = ({
  integration,
  accounts,
  discoveryAccounts,
  discoveryLoading,
  actionLoading,
  onListInstallations,
  onSetPrimary,
  onRequestDisconnect,
}) => {
  return (
    <div className="provider-card__body">
      {integration.provider === 'github' && discoveryAccounts.length > 0 ? (
        <GithubDiscoveryPanel
          discoveryAccounts={discoveryAccounts}
          discoveryLoading={discoveryLoading}
          onListInstallations={onListInstallations}
          onRequestDisconnect={onRequestDisconnect}
        />
      ) : null}

      {accounts.length === 0 ? <p className="provider-description">No accounts connected.</p> : (
        <AccountsList
          accounts={accounts}
          actionLoading={actionLoading}
          onSetPrimary={onSetPrimary}
          onRequestDisconnect={onRequestDisconnect}
        />
      )}
    </div>
  );
};

export default ProviderBody;
