import { Button, Spinner } from 'react-bootstrap';
import { FaStar } from 'react-icons/fa';
import { FiStar } from 'react-icons/fi';
import InstallationIcon from './InstallationIcon';
import type { ConnectedAccount } from '../types';
import { connectionLabel, formatConnectedAtFull, formatConnectedAtShort, getInitials } from '../utils';
import DisconnectButton from './DisconnectButton';

interface Props {
  acc: ConnectedAccount;
  onlyAccount: boolean;
  actionLoading: string | null;
  onSetPrimary(provider: string, accountId: string): void;
  onRequestDisconnect(provider: string, accountId: string, username: string, authType?: string): void;
}

export default function AccountRow({ acc, onlyAccount, actionLoading, onSetPrimary, onRequestDisconnect }: Readonly<Props>) {
  const username = acc.providerAccountUsername || 'Unknown';
  const { provider, providerAccountId, authType, createdAt, isPrimary } = acc;
  const primaryLoading = actionLoading === `primary-${provider}-${providerAccountId}`;
  const connectedAt = formatConnectedAtFull(createdAt);
  const accountType = acc.metadata?.accountType;
  const label = connectionLabel(authType);

  return (
    <li className="integration-row">
      <div className="integration-identity">
        {authType === 'app_installation'
          ? <InstallationIcon accountType={accountType} />
          : <span className="integration-avatar" aria-hidden="true">{getInitials(username)}</span>}
        <div>
          <div className="integration-account-name">
            <strong>{username}</strong>
            {isPrimary && <span className="integration-default"><FaStar aria-hidden="true" /> Primary</span>}
          </div>
          <div className="integration-meta">
            <span>
              {label}
              {accountType === 'Organization' && ' · Organization'}
              {accountType === 'User' && ' · Personal'}
            </span>
            {connectedAt && <span className="integration-date" title={connectedAt}>Connected {formatConnectedAtShort(createdAt)}</span>}
          </div>
          {!!acc.scopes?.length && (
            <details className="integration-scopes">
              <summary>Permissions ({acc.scopes.length})</summary>
              <ul>{acc.scopes.map(scope => <li key={scope}>{scope}</li>)}</ul>
            </details>
          )}
        </div>
      </div>
      <div className="integration-actions">
        {!isPrimary && (
          <Button
            className="integration-set-primary"
            variant={onlyAccount && provider === 'github' ? 'primary' : 'outline-secondary'}
            size="sm"
            disabled={!!actionLoading || !providerAccountId}
            aria-busy={primaryLoading}
            aria-label={`Set as primary: ${username} (${label})`}
            onClick={() => providerAccountId && onSetPrimary(provider, providerAccountId)}
          >
            {primaryLoading ? <Spinner size="sm" animation="border" /> : <FiStar aria-hidden="true" />}
            Set as primary
          </Button>
        )}
        <DisconnectButton account={acc} disabled={!!actionLoading} onRequest={onRequestDisconnect} />
      </div>
    </li>
  );
}
