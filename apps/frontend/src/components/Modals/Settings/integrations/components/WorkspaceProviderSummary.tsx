import { Alert, Button } from 'react-bootstrap';
import { FaChevronRight } from 'react-icons/fa';
import type { CSSProperties } from 'react';
import { getProviderInfo } from '../providerDisplay';

export interface WorkspaceProviderSummaryProps {
  provider: string;
  label: string;
  description?: string;
  actionLabel?: string;
  status?: string;
  disabled?: boolean;
  showStatus?: boolean;
  reconnectRequired?: boolean;
  accountCount: number;
  attentionCount: number;
  loading: boolean;
  authorizationAvailable: boolean;
  error?: string;
  notice?: string;
  onManage(): void;
}

export default function WorkspaceProviderSummary(props: WorkspaceProviderSummaryProps) {
  const {
    provider, label, description, actionLabel, status, disabled, reconnectRequired, accountCount, attentionCount,
    loading, authorizationAvailable, error, notice, onManage,
  } = props;
  const { Icon, color } = getProviderInfo(provider);

  let connectionStatus = status ?? (accountCount ? `${accountCount} ${accountCount === 1 ? 'account' : 'accounts'}` : 'Not connected');
  if (attentionCount) connectionStatus = 'Needs attention';
  if (reconnectRequired) connectionStatus = 'Reconnect needed';
  if (error) connectionStatus = 'Status unavailable';
  if (loading) connectionStatus = 'Loading accounts…';

  return (
    <section className="provider-card" style={{ '--brand': color } as CSSProperties} aria-label={`${label} integration summary`}>
      <header className="provider-card__header workspace-provider-header">
        <div className="provider-identity">
          <div className="provider-logo" aria-hidden="true"><Icon /></div>
          <div className="provider-identity__text">
            <div className="provider-name-row">
              <h5 className="provider-name mb-0">{label}</h5>
              {props.showStatus !== false && <span className="provider-chip">{connectionStatus}</span>}
            </div>
            {description && <p className="provider-description">{description}</p>}
          </div>
        </div>
        <div className="provider-actions workspace-provider-actions">
          <Button id={`manage-${provider}-integration`} variant="link" className="catalog-open" size="sm" onClick={onManage} disabled={disabled}>
            <span className="visually-hidden">{actionLabel ?? (accountCount > 0 || error || !authorizationAvailable ? `Manage ${label}` : `Connect ${label}`)}</span>
            <FaChevronRight aria-hidden="true" />
          </Button>
        </div>
      </header>
      {(!authorizationAvailable || error || notice) && (
        <div className="provider-card__body workspace-provider-notices">
          {!authorizationAvailable && <p className="google-muted mb-0">New authorization is unavailable. Existing connections can still be managed.</p>}
          {error && <Alert variant="warning" className="mb-0">{error}</Alert>}
          {notice && <Alert variant="info" className="mb-0">{notice}</Alert>}
        </div>
      )}
    </section>
  );
}
