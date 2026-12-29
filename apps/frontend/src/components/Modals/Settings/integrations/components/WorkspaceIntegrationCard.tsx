import { type Ref, useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { FiAlertCircle, FiCheckCircle, FiChevronDown, FiRefreshCw, FiShield, FiStar } from 'react-icons/fi';
import { useServices } from '../../../../../hooks/useServices';
import { useTheme } from '../../../../../hooks/useTheme';
import { useIntegrationCalendars } from './useIntegrationCalendars';
import WorkspaceProviderSummary from './WorkspaceProviderSummary';
import '../styles/workspace-detail.css';

export interface WorkspacePanelAccount<C extends string, S extends string> {
  providerAccountId: string;
  providerAccountUsername: string;
  email?: string;
  displayName?: string;
  enabledCapabilities: C[];
  grantedCapabilities: C[];
  isDefaultFor: S[];
  reconnectRequired: boolean;
  revocationPending?: boolean;
  preferredCalendarId?: string;
}

interface PanelActions<C extends string, S extends string, A extends WorkspacePanelAccount<C, S>> {
  accounts: A[];
  busy: boolean;
  loading: boolean;
  error?: string;
  notice?: string;
  authorizationAvailable: boolean;
  unverifiedAccountIds: string[];
  connect(value: C[], id?: string): Promise<void> | undefined;
  save(id: string, value: C[]): Promise<void> | undefined;
  setDefault(service: S, id: string): Promise<void> | undefined;
  disconnect(id: string): Promise<void>;
  refresh(): Promise<void>;
}

export interface WorkspacePanelDefinition<C extends string, S extends string> {
  provider: 'google' | 'microsoft';
  label: string;
  description: string;
  services: { id: S; label: string }[];
  permissions: { id: C; name: string; description: string }[];
}

function PermissionChoices<C extends string>({ value, onChange, disabled, prefix, permissions, services, granted, label, fieldsetRef }: Readonly<{
  value: C[];
  onChange(value: C[]): void;
  disabled: boolean;
  prefix: string;
  fieldsetRef?: Ref<HTMLFieldSetElement>;
  permissions: WorkspacePanelDefinition<C, string>['permissions'];
  services: WorkspacePanelDefinition<C, string>['services'];
  granted?: C[];
  label: string;
}>) {
  const groups = services.map(service => ({
    id: service.id,
    label: service.label,
    permissions: permissions.filter(permission => permission.id.startsWith(`${service.id}.`)),
  })).filter(group => group.permissions.length > 0);
  const groupedIds = new Set(groups.flatMap(group => group.permissions.map(permission => permission.id)));
  const remaining = permissions.filter(permission => !groupedIds.has(permission.id));

  if (remaining.length > 0) groups.push({ id: 'other', label: 'Other access', permissions: remaining });

  return (
    <fieldset ref={fieldsetRef} id={`${prefix}-permissions`} disabled={disabled} className="workspace-permissions">
      <legend className="visually-hidden">{granted ? 'Enabled for GAIA' : 'Access to request'}</legend>
      <div className="workspace-permission-grid">
        {groups.map(group => <fieldset key={group.id} className="workspace-permission-group">
          <legend>{group.label}</legend>
          <div className="workspace-permission-options">
            {group.permissions.map(permission => {
              const id = `${prefix}-${permission.id}`;

              return (
                <label key={id} htmlFor={id} className="workspace-permission">
                  <input
                    id={id}
                    type="checkbox"
                    checked={value.includes(permission.id)}
                    aria-labelledby={`${id}-name`}
                    aria-describedby={`${id}-description${granted ? ` ${id}-grant` : ''}`}
                    onChange={event => onChange(event.target.checked ? [...value, permission.id] : value.filter(item => item !== permission.id))}
                  />
                  <span className="workspace-permission-copy">
                    <span id={`${id}-name`} className="fw-semibold">{permission.name}</span>
                    <span id={`${id}-description`} className="google-muted">{permission.description}</span>
                    {granted && (
                      <span id={`${id}-grant`} className="workspace-permission-grant">
                        {granted.includes(permission.id) ? `Permission granted by ${label}` : `${label} permission required`}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>)}
      </div>
    </fieldset>
  );
}

function PreferredCalendar({ provider, account, disabled, onSaved }: Readonly<{
  provider: 'google' | 'microsoft';
  account: WorkspacePanelAccount<string, string>;
  disabled: boolean;
  onSaved(): Promise<void>;
}>) {
  const { integrationsService } = useServices();
  const { calendars, selected, setSelected, loading, error: loadError, notice, nextPage, retry, loadMore } =
    useIntegrationCalendars(provider, account.providerAccountId, account.preferredCalendarId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  async function save() {
    setSaving(true);
    setError(undefined);

    try {
      await integrationsService.setPreferredIntegrationCalendar(provider, account.providerAccountId, selected);
      await onSaved();
    } catch {
      setError('The preferred calendar could not be saved. Check its permissions and try again.');
    } finally {
      setSaving(false);
    }
  }

  const id = `${provider}-${account.providerAccountId}-calendar`;

  return (
    <div className="workspace-calendar-choice" aria-busy={loading}>
      <Form.Label htmlFor={id} className="fw-semibold">Preferred calendar</Form.Label>
      {(error || loadError) && <Alert variant="warning">{error || loadError}</Alert>}
      {notice && <output className="d-block mb-3">{notice}</output>}
      {loading && <p className="google-muted" role="status">Loading calendars...</p>}
      <Form.Select id={id} value={selected} disabled={disabled || loading || saving} onChange={event => setSelected(event.target.value)}>
        <option value="">Choose a calendar</option>
        {selected && !calendars.some(calendar => calendar.id === selected)
          && <option value={selected}>{selected} (selected calendar; details unavailable)</option>}
        {calendars.map(calendar => <option key={calendar.id} value={calendar.id}>{calendar.name}{calendar.primary ? ' (primary)' : ''}{calendar.canWrite ? '' : ' (read only)'}</option>)}
      </Form.Select>
      <p className="google-muted mt-2">Used when a calendar tool does not specify a calendar. Read-only calendars cannot receive changes.</p>
      <div className="d-flex flex-wrap gap-2">
        <Button variant="outline-secondary" disabled={disabled || loading || saving || !selected || selected === account.preferredCalendarId} onClick={() => void save()}>Save preferred calendar</Button>
        {loadError && <Button variant="outline-secondary" disabled={disabled || loading || saving} onClick={() => void retry()}>Retry calendars</Button>}
        {nextPage && <Button variant="outline-secondary" disabled={disabled || loading || saving} onClick={() => void loadMore()}>Load more calendars</Button>}
      </div>
    </div>
  );
}

function sameCapabilities<C extends string>(left: C[], right: C[]): boolean {
  return left.length === right.length && left.every(capability => right.includes(capability));
}

function AccountPanel<C extends string, S extends string, A extends WorkspacePanelAccount<C, S>>({ account, actions, definition, onDisconnect }: Readonly<{
  account: A;
  actions: PanelActions<C, S, A>;
  definition: WorkspacePanelDefinition<C, S>;
  onDisconnect(): void;
}>) {
  const [selected, setSelected] = useState(account.enabledCapabilities);
  const permissionsRef = useRef<HTMLFieldSetElement>(null);
  const permissionPrefix = `${definition.provider}-${account.providerAccountId}`;
  const savedCapabilities = useRef(account.enabledCapabilities);
  useEffect(() => {
    if (sameCapabilities(savedCapabilities.current, account.enabledCapabilities)) return;

    savedCapabilities.current = account.enabledCapabilities;
    setSelected(account.enabledCapabilities);
  }, [account.enabledCapabilities]);
  const missing = selected.filter(item => !account.grantedCapabilities.includes(item));
  const changed = !sameCapabilities(selected, account.enabledCapabilities);
  const needsConsent = selected.length > 0 && (account.reconnectRequired || missing.length > 0);
  const unverified = actions.unverifiedAccountIds.includes(account.providerAccountId);
  const disabled = !actions.authorizationAvailable || actions.busy || !!account.revocationPending || unverified;
  const missingSavedPermission = account.enabledCapabilities.some(item => !account.grantedCapabilities.includes(item));
  const accountStatus = unverified ? 'Status unconfirmed'
    : account.revocationPending ? 'Disconnect pending'
      : account.reconnectRequired ? 'Reconnect required'
        : missingSavedPermission ? 'Permission needed' : 'Connected';
  function reviewPermissions() {
    const group = permissionsRef.current;
    group?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus({ preventScroll: true });
    group?.scrollIntoView({ block: 'start' });
  }

  const eligible = (service: string) => !account.reconnectRequired
    && account.enabledCapabilities.some(item => item.startsWith(`${service}.`) && account.grantedCapabilities.includes(item));

  return (
    <article className="workspace-account" aria-label={`${definition.label} account ${account.email || account.providerAccountUsername}`}>
      <header className="workspace-account-header">
        <div className="workspace-account-identity">
          <h3 className="h6 text-break mb-1">{account.email || account.providerAccountUsername}</h3>
          {account.displayName && <p className="google-muted mb-0">{account.displayName}</p>}
        </div>
        {accountStatus === 'Connected' ? (
          <span className="integration-default"><FiCheckCircle aria-hidden="true" /> {accountStatus}</span>
        ) : (
          <span className="workspace-status-warning"><FiAlertCircle aria-hidden="true" /> {accountStatus}</span>
        )}
      </header>
      <p className="google-muted workspace-account-summary">Saved access: {account.enabledCapabilities.length} enabled · {account.grantedCapabilities.length} granted by {definition.label}</p>
      {unverified ? <Alert variant="warning">Account status could not be confirmed. Refresh account status before changing this account. You can still disconnect.</Alert>
        : account.revocationPending ? <Alert variant="warning">Access is disabled. {definition.label} has not confirmed revocation; retry Disconnect to finish.</Alert>
          : account.reconnectRequired && <Alert variant="warning" className="d-flex align-items-center justify-content-between flex-wrap gap-2">
            <span>Reconnect this account to restore access.</span>
            {actions.authorizationAvailable && <Button variant="outline-secondary" size="sm" disabled={actions.busy}
              aria-controls={`${permissionPrefix}-permissions`} onClick={reviewPermissions}>Review permissions</Button>}
          </Alert>}
      <p className="google-muted">Choose what GAIA can use for this account, then save your changes.</p>
      <PermissionChoices
        value={selected}
        onChange={setSelected}
        disabled={disabled}
        prefix={permissionPrefix}
        fieldsetRef={permissionsRef}
        permissions={definition.permissions}
        services={definition.services}
        granted={account.grantedCapabilities}
        label={definition.label}
      />
      {missing.length > 0 && (
        <Alert variant="warning">
          Additional {definition.label} permission is needed for {missing.map(item => definition.permissions.find(permission => permission.id === item)?.description).join('; ')}.
        </Alert>
      )}
      <div className="workspace-account-actions">
        <div className="d-flex flex-wrap gap-2 align-items-center">
          <Button
            disabled={disabled || (!needsConsent && !changed)}
            onClick={() => void (needsConsent
              ? actions.connect(selected, account.providerAccountId)
              : actions.save(account.providerAccountId, selected))}
          >
            {needsConsent ? `Continue to ${definition.label}` : 'Save permissions'}
          </Button>
          {changed && (
            <>
              <Button variant="outline-secondary" disabled={actions.busy} onClick={() => setSelected(account.enabledCapabilities)}>
                Cancel changes
              </Button>
              <span className="google-muted">Save or cancel permission changes before choosing a default.</span>
            </>
          )}
        </div>
        <div className="workspace-account-defaults">
          <h4 className="h6 fw-semibold mb-3">Default account</h4>
          <div className="workspace-default-services">
            {definition.services.map(service => <div key={service.id} className="workspace-default-service">
              <span className="fw-semibold">{service.label}</span>
              {account.isDefaultFor.includes(service.id)
                ? <span className="integration-default"><FiStar aria-hidden="true" /> Default for {service.label}</span>
                : <Button size="sm" variant="outline-secondary" disabled={disabled || changed || !eligible(service.id)} onClick={() => void actions.setDefault(service.id, account.providerAccountId)}>Use for {service.label}</Button>}
            </div>)}
          </div>
        </div>
        {eligible('calendar') && <PreferredCalendar provider={definition.provider} account={account} disabled={disabled || changed} onSaved={actions.refresh} />}
        <div className="workspace-account-maintenance">
          {!needsConsent && <Button variant="outline-secondary" disabled={disabled || selected.length === 0} onClick={() => void actions.connect(selected, account.providerAccountId)}>Reconnect</Button>}
          <Button variant="outline-danger" disabled={actions.busy} onClick={onDisconnect}>{account.revocationPending ? 'Retry disconnect' : 'Disconnect'}</Button>
        </div>
      </div>
    </article>
  );
}

export default function WorkspaceIntegrationCard<C extends string, S extends string, A extends WorkspacePanelAccount<C, S>>({ definition, actions, onManage, onAvailability }: Readonly<{
  definition: WorkspacePanelDefinition<C, S>;
  actions: PanelActions<C, S, A>;
  onManage?(): void;
  onAvailability?(provider: string, visible: boolean): void;
}>) {
  const { theme } = useTheme();
  const [selected, setSelected] = useState<C[]>([]);
  const [disconnect, setDisconnect] = useState<A>();
  const detailOpen = !onManage;
  const [detailVisited, setDetailVisited] = useState(detailOpen);

  useEffect(() => {
    if (detailOpen) {
      setDetailVisited(true);
    } else {
      setDisconnect(undefined);
    }
  }, [detailOpen]);

  useEffect(() => {
    if (!actions.loading) {
      onAvailability?.(definition.provider, actions.accounts.length > 0 || !!actions.error || !!actions.notice);
    }
  }, [definition.provider, actions.loading, actions.accounts.length, actions.error, actions.notice, onAvailability]);

  const attentionCount = actions.accounts.filter(account => account.reconnectRequired || account.revocationPending
    || actions.unverifiedAccountIds.includes(account.providerAccountId)
    || account.enabledCapabilities.some(capability => !account.grantedCapabilities.includes(capability))).length;

  const reconnectRequired = actions.authorizationAvailable && actions.accounts.some(account => account.reconnectRequired && !account.revocationPending);

  return (
    <>
      {onManage && <WorkspaceProviderSummary
        provider={definition.provider} label={definition.label} description={definition.services.map(service => service.label).join(', ')}
        reconnectRequired={reconnectRequired}
        actionLabel={reconnectRequired ? `Reconnect ${definition.label}` : undefined}
        accountCount={actions.accounts.length} attentionCount={attentionCount} loading={actions.loading}
        authorizationAvailable={actions.authorizationAvailable} error={actions.error} notice={actions.notice} onManage={onManage}
      />}
      <div hidden={!!onManage}>
        {(detailOpen || detailVisited) && <section className="workspace-integration gaia-themed-actions" aria-label={`${definition.label} integrations`}>
          <header className="integration-section-heading">
            <div>
              <h2>
                Accounts and permissions
                {!actions.loading && !actions.error && (
                  <span className="integration-count">
                    {actions.accounts.length}
                    <span className="visually-hidden">{actions.accounts.length === 1 ? ' account' : ' accounts'}</span>
                  </span>
                )}
              </h2>
              <p className="integration-hint">{definition.description}</p>
            </div>
            <Button
              variant="outline-secondary"
              size="sm"
              aria-label={`Refresh ${definition.label} accounts`}
              disabled={actions.busy || actions.loading}
              onClick={() => void actions.refresh()}
            >
              <FiRefreshCw aria-hidden="true" />
              Refresh accounts
            </Button>
          </header>
          {!actions.authorizationAvailable && <Alert variant="warning">{definition.label} integration is unavailable. Existing accounts can still be viewed or disconnected.</Alert>}
          <div className="workspace-privacy">
            <FiShield aria-hidden="true" />
            <div>
              <p>Requested content is shared with your selected AI provider and kept in chat history. Existing memory settings apply. Every email send and calendar change requires approval.</p>
              <details>
                <summary>Data and privacy details <FiChevronDown aria-hidden="true" /></summary>
                <p>Content may be saved or recalled according to your memory and conversation recall settings. GAIA does not automatically archive or index your mailbox, files or calendars.</p>
                <p>Provider credentials remain on the server. Disconnecting removes future GAIA access without deleting existing history or saved memories.</p>
                {definition.provider === 'google' ? <p>Google revocation may also revoke other grants within this GAIA Google project.</p> : <p>Disconnecting does not revoke all Microsoft consent grants. You can manage those separately in your Microsoft account or organization.</p>}
              </details>
            </div>
          </div>
          {actions.error && <Alert variant="danger">{actions.error}</Alert>}
          {actions.notice && <Alert variant="info">{actions.notice}</Alert>}
          {actions.loading ? (
            <Spinner animation="border" aria-label={`Loading ${definition.label} connections`} />
          ) : actions.accounts.map(account => (
            <AccountPanel
              key={account.providerAccountId}
              account={account}
              actions={actions}
              definition={definition}
              onDisconnect={() => setDisconnect(account)}
            />
          ))}
          <details className="workspace-new-account" open={actions.accounts.length === 0 || undefined}>
            <summary>
              {actions.accounts.length === 0 ? `Connect a ${definition.label} account` : 'Connect another account'}
              <FiChevronDown aria-hidden="true" />
            </summary>
            <p className="google-muted" id={`new-${definition.provider}-permissions-help`}>Choose at least one permission to continue. These choices apply only to the account you connect next.</p>
            <PermissionChoices
              value={selected}
              onChange={setSelected}
              disabled={!actions.authorizationAvailable || actions.busy || actions.loading}
              prefix={`new-${definition.provider}`}
              permissions={definition.permissions}
              services={definition.services}
              label={definition.label}
            />
            <Button
              aria-describedby={`new-${definition.provider}-permissions-help`}
              disabled={!actions.authorizationAvailable || actions.busy || actions.loading || selected.length === 0}
              onClick={() => void actions.connect(selected)}
            >
              Continue to {definition.label}
            </Button>
          </details>
          {detailOpen && (
            <Modal
              show={!!disconnect}
              onHide={() => !actions.busy && setDisconnect(undefined)}
              centered
              data-bs-theme={theme}
              className={`settings-nested-modal ${theme}`}
              aria-labelledby={`${definition.provider}-disconnect-title`}
              aria-describedby={`${definition.provider}-disconnect-description`}
            >
              <Modal.Header closeButton={!actions.busy}>
                <Modal.Title id={`${definition.provider}-disconnect-title`}>Disconnect {definition.label} account?</Modal.Title>
              </Modal.Header>
              <Modal.Body id={`${definition.provider}-disconnect-description`}>
                Remove access for {disconnect?.email || disconnect?.providerAccountUsername}?{' '}
                {definition.provider === 'google'
                  ? 'Google revocation may also revoke other grants within this GAIA Google project.'
                  : 'GAIA removes its stored credentials. Microsoft consent grants can be managed separately in your account or organization.'}{' '}
                Disconnecting does not delete existing conversation history or saved memories.
              </Modal.Body>
              <Modal.Footer>
                <Button variant="secondary" disabled={actions.busy} onClick={() => setDisconnect(undefined)}>Cancel</Button>
                <Button
                  variant="danger"
                  disabled={actions.busy || !disconnect}
                  onClick={() => {
                    if (disconnect) void actions.disconnect(disconnect.providerAccountId).then(() => setDisconnect(undefined));
                  }}
                >
                  Disconnect account
                </Button>
              </Modal.Footer>
            </Modal>
          )}
        </section>}
      </div>
    </>
  );
}
