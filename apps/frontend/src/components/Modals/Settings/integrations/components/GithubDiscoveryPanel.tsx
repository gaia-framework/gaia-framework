import React from 'react';
import { Button, Spinner } from 'react-bootstrap';
import { FaLink, FaUnlink } from 'react-icons/fa';
import type { ConnectedAccount } from '../types';
import { getInitials } from '../utils';

type Props = {
  discoveryAccounts: ConnectedAccount[];
  discoveryLoading: boolean;
  onListInstallations: () => void;
  onRequestDisconnect: (provider: string, accountId: string, username: string, authType?: string) => void; // <-- Add this
};

const GithubDiscoveryPanel: React.FC<Props> = ({
  discoveryAccounts,
  discoveryLoading,
  onListInstallations,
  onRequestDisconnect
}) => {
  return (
    <div className="discovery-panel" aria-label="GitHub user authorization">
      <div className="discovery-panel__top">
        <div className="discovery-panel__title">
          <FaLink aria-hidden="true" />
          <span>GitHub User Authorization</span>
        </div>
        <div className="discovery-panel__subtitle">Installations and repositories available to this GitHub user.</div>
      </div>

      <div className="discovery-panel__list">
        {discoveryAccounts.map((acc) => {
          const username = acc.providerAccountUsername || 'Unknown';
          const providerAccountId = acc.providerAccountId || username;

          return (
            <div key={providerAccountId} className="discovery-panel__row">
              <div className="discovery-panel__account">
                <div className="discovery-panel__avatar" aria-hidden="true">
                  {getInitials(username)}
                </div>
                <div className="discovery-panel__accountText">
                  <div className="discovery-panel__username" title={username}>
                    {username}
                  </div>
                  <div className="discovery-panel__meta">
                    <span className="provider-chip provider-chip--oauth provider-chip--oauth-inline">
                      <FaLink aria-hidden="true" /> User authorization
                    </span>
                  </div>
                </div>
              </div>

              <Button
                className="provider-connect-btn provider-connect-btn--secondary"
                size="sm"
                disabled={discoveryLoading}
                onClick={onListInstallations}
              >
                {discoveryLoading ? (
                  <>
                    <Spinner size="sm" animation="border" className="me-2" />
                    Loading…
                  </>
                ) : (
                  'List installations'
                )}
              </Button>
              {}
              <Button
                  className="icon-btn icon-btn--danger"
                  variant="outline-danger"
                  size="sm"
                  title="Disconnect"
                  aria-label={`Disconnect ${username}`}
                  onClick={() =>
                    onRequestDisconnect(acc.provider, providerAccountId, username, acc.authType)
                  }
                >
                  <FaUnlink />
                </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default GithubDiscoveryPanel;
