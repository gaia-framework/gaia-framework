import React from 'react';
import { Button, Spinner } from 'react-bootstrap';
import { FaLink, FaPlug, FaStar, FaUnlink, FaUser } from 'react-icons/fa';
import type { ConnectedAccount } from '../types';
import { formatConnectedAtFull, formatConnectedAtShort, getInitials } from '../utils';

type Props = {
  acc: ConnectedAccount;
  actionLoading: string | null;

  onSetPrimary: (provider: string, accountId: string) => void;
  onRequestDisconnect: (provider: string, accountId: string, username: string, authType?: string) => void;
};

const AccountTile: React.FC<Props> = ({ acc, actionLoading, onSetPrimary, onRequestDisconnect }) => {
  const username = acc.providerAccountUsername || 'Unknown';
  const providerAccountId = acc.providerAccountId!;
  const isPrimary = !!acc.isPrimary;
  const isAppInstall = acc.authType === 'app_installation';

  const primaryLoading = actionLoading === `primary-${acc.provider}-${providerAccountId}`;
  const disconnectLoading = actionLoading === `disconnect-${acc.provider}-${providerAccountId}-${acc.authType}`;
  
  const scopes = acc.scopes || [];
  const visibleScopes = scopes.slice(0, 3);
  const extraScopeCount = Math.max(0, scopes.length - visibleScopes.length);

  const connectedShort = formatConnectedAtShort(acc.createdAt);
  const connectedFull = formatConnectedAtFull(acc.createdAt);

  return (
    <div className={`account-tile ${isPrimary ? 'is-primary' : ''}`}>
      <div className="account-left">
        <div className="account-avatar" aria-hidden="true">
          <span className="account-avatar__initials">{getInitials(username)}</span>
        </div>

        <div className="account-details">
          <div className="account-topline">
            <div className="account-username">
              <FaUser className="account-username__icon" aria-hidden="true" />
              <span className="account-username__text" title={username}>
                {username}
              </span>

              {acc.metadata?.accountType && (
                <span
                  className="provider-chip provider-chip--account-type"
                  style={{ marginLeft: 8 }}
                  title={acc.metadata.accountType === 'Organization' ? 'Organization account' : 'Personal account'}
                >
                  {acc.metadata.accountType === 'Organization' ? 'Org' : 'Personal'}
                </span>
              )}

              {isAppInstall ? (
                <span className="provider-chip provider-chip--app-install" style={{ marginLeft: 8 }}>
                  <FaPlug aria-hidden="true" /> App Installation
                </span>
              ) : (
                <span className="provider-chip provider-chip--oauth" style={{ marginLeft: 8 }}>
                  <FaLink aria-hidden="true" /> OAuth
                </span>
              )}
            </div>

            {isPrimary ? (
              <span className="primary-pill" title="Primary account">
                <FaStar aria-hidden="true" /> Primary
              </span>
            ) : null}
          </div>

          <div className="account-meta">
            <span className="account-meta__item" title={connectedFull || undefined}>
              Connected {connectedShort}
            </span>

            {scopes.length > 0 ? (
              <span className="scopes-row" aria-label="Scopes">
                {visibleScopes.map((scope) => (
                  <span key={scope} className="scope-pill" title={scope}>
                    {scope}
                  </span>
                ))}
                {extraScopeCount > 0 ? (
                  <span className="scope-pill scope-pill--more" title={scopes.join(', ')}>
                    +{extraScopeCount} more
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="account-actions">
        {!isPrimary && (
          <Button
            className="icon-btn icon-btn--primary"
            variant="outline-secondary"
            size="sm"
            disabled={primaryLoading || disconnectLoading}
            onClick={() => onSetPrimary(acc.provider, providerAccountId)}
            aria-label={`Set ${username} as primary`}
            title="Set as primary"
          >
            {primaryLoading ? <Spinner size="sm" animation="border" /> : <FaStar />}
          </Button>
        )}

        <Button
          className="icon-btn icon-btn--danger"
          variant="outline-danger"
          size="sm"
          disabled={disconnectLoading}
          onClick={() => onRequestDisconnect(acc.provider, providerAccountId, username, acc.authType)}
          aria-label={`Disconnect ${username}`}
          title="Disconnect"
        >
          {disconnectLoading ? <Spinner size="sm" animation="border" /> : <FaUnlink />}
        </Button>
      </div>
    </div>
  );
};

export default AccountTile;
