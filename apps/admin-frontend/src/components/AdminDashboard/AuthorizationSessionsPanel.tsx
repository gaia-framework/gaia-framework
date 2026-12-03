import React, { useCallback, useEffect, useState } from 'react';
import { Alert } from 'react-bootstrap';
import { Button, CircularProgress } from '@mui/material';
import type { AuthorizationSessionSummary } from '../../services/AuthService';
import { useServices } from '../../hooks/useServices';
import logger from '../../utils/logger';
import AdminConfirmationDialog from './AdminConfirmationDialog';

interface AuthorizationSessionsPanelProps {
  onLogout: () => Promise<void> | void;
}

type SessionAction = { kind: 'session'; session: AuthorizationSessionSummary } | { kind: 'others' | 'all' };

const formatDate = (value: string) => new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
}).format(new Date(value));

const authenticationProviderLabel = (provider?: AuthorizationSessionSummary['authenticationProvider']): string | null => {
  if (provider === 'msentra') return 'Microsoft';
  if (provider === 'google') return 'Google';
  if (provider === 'apple') return 'Apple';
  if (provider === 'passkey') return 'passkey';
  if (provider === 'email') return 'email';
  return null;
};

const AuthorizationSessionsPanel: React.FC<AuthorizationSessionsPanelProps> = ({ onLogout }) => {
  const { authService } = useServices();
  const [sessions, setSessions] = useState<AuthorizationSessionSummary[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<SessionAction | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      setLoading(true);
      setSessions((await authService.listSessions()).sessions);
    } catch (loadError) {
      logger.error('Failed to load authorization sessions', { category: 'session_management' });
      setError(loadError instanceof Error ? loadError.message : 'Failed to load sessions.');
    } finally {
      setLoading(false);
    }
  }, [authService]);

  useEffect(() => {
    void load();
  }, [load]);

  const confirmSessionAction = async () => {
    if (!pendingAction || busy !== null) return;
    setBusy(pendingAction.kind);
    setError(null);
    try {
      if (pendingAction.kind === 'session') {
        await authService.revokeSession(pendingAction.session.id);
      } else if (pendingAction.kind === 'others') {
        await authService.revokeOtherSessions();
      } else {
        await authService.revokeAllSessions();
      }
      if (pendingAction.kind === 'all') await onLogout();
      else await load();
      setPendingAction(null);
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : 'Failed to sign out the selected sessions.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="admin-security-sessions-card" aria-labelledby="authorization-sessions-title">
      <div className="admin-security-sessions-card__header">
        <div>
          <div className="admin-security-identities-card__eyebrow">Authorization Sessions</div>
          <h3 id="authorization-sessions-title" className="admin-security-identities-card__title">Signed-In Devices</h3>
          <p className="admin-security-identities-card__copy">Review and revoke active browser, native, and command-line sessions.</p>
        </div>
        <div className="admin-security-sessions-card__actions">
          <Button variant="outlined" size="small" disabled={busy !== null || loading || !sessions.some(session => !session.current)} onClick={() => { setError(null); setPendingAction({ kind: 'others' }); }}>
            Sign Out Others
          </Button>
          <Button variant="contained" color="error" size="small" disabled={busy !== null || loading} onClick={() => { setError(null); setPendingAction({ kind: 'all' }); }}>
            {busy === 'all' ? <CircularProgress size={16} color="inherit" /> : 'Sign Out Everywhere'}
          </Button>
        </div>
      </div>
      {error && !pendingAction ? <Alert variant="danger">{error}<Button color="inherit" onClick={() => void load()} disabled={loading}>Retry</Button></Alert> : null}
      <p className="admin-security-sessions-count" role="status">{loading ? 'Loading sessions...' : `${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}`}</p>
      {!loading && !error && sessions.length === 0 && <p className="admin-security-identities-card__copy">No active sessions to show.</p>}
      <ul className="admin-security-sessions-list" tabIndex={sessions.length ? 0 : undefined} aria-label="Active authorization sessions" aria-busy={loading}>
        {sessions.map(session => (
          <li key={session.id} className="admin-security-session-row">
            <div className="admin-security-session-row__details">
              <strong>{session.clientLabel}{session.current ? ' (current)' : ''}</strong>
              <span>Last active {formatDate(session.lastUsedAt)}</span>
              <span>Expires {formatDate(session.expiresAt)}</span>
              {authenticationProviderLabel(session.authenticationProvider) ? (
                <span>Authenticated with {authenticationProviderLabel(session.authenticationProvider)}</span>
              ) : null}
            </div>
            {!session.current ? (
              <Button variant="outlined" color="error" size="small" disabled={busy !== null} onClick={() => { setError(null); setPendingAction({ kind: 'session', session }); }}>
                {busy === 'session' && pendingAction?.kind === 'session' && pendingAction.session.id === session.id ? <CircularProgress size={16} color="inherit" /> : 'Revoke'}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <AdminConfirmationDialog open={pendingAction !== null}
        title={pendingAction?.kind === 'all' ? 'Sign out everywhere' : pendingAction?.kind === 'others' ? 'Sign out other sessions' : 'Revoke session'}
        confirmLabel={pendingAction?.kind === 'all' ? 'Sign out everywhere' : pendingAction?.kind === 'others' ? 'Sign out others' : 'Revoke session'}
        busy={busy !== null} error={error} onCancel={() => setPendingAction(null)} onConfirm={() => void confirmSessionAction()}>
        {pendingAction?.kind === 'session'
          ? <>Sign out <strong>{pendingAction.session.clientLabel}</strong>, last active {formatDate(pendingAction.session.lastUsedAt)}? Your current session will stay signed in.</>
          : pendingAction?.kind === 'all'
            ? 'Sign out this administrator account on every device, including this browser? You will need to sign in again.'
            : 'Sign out all other sessions for this administrator account? This browser will stay signed in.'}
      </AdminConfirmationDialog>
    </section>
  );
};

export default AuthorizationSessionsPanel;
