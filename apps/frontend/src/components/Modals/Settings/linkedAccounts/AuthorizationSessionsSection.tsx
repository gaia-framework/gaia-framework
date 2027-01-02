import { useCallback, useEffect, useId, useMemo, useRef, type ReactNode, useState } from 'react';
import { Button, Modal, Spinner } from 'react-bootstrap';
import { FaDesktop, FaMobileAlt, FaTerminal } from 'react-icons/fa';
import type { AuthorizationSessionSummary } from '../../../../services/AuthService';
import { useAuth } from '../../../../hooks';
import { useTheme } from '../../../../hooks/useTheme';
import { useServices } from '../../../../hooks/useServices';

const formatTimestamp = (value: string): string => new Intl.DateTimeFormat(undefined, {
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

const ClientIcon = ({ clientId }: { clientId: string }) => {
  if (clientId === 'gaia-ios' || clientId === 'gaia-android') return <FaMobileAlt aria-hidden="true" />;
  if (clientId.includes('cli')) return <FaTerminal aria-hidden="true" />;
  return <FaDesktop aria-hidden="true" />;
};

export const AuthorizationSessionsSection = () => {
  const { authService } = useServices();
  const { theme } = useTheme();
  const noticeRef = useRef<HTMLDivElement>(null);
  const confirmTitleId = useId();
  const confirmDescriptionId = useId();
  const { logout } = useAuth();
  const [sessions, setSessions] = useState<AuthorizationSessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [bulkAction, setBulkAction] = useState<'others' | 'all' | null>(null);
  const [confirmOthers, setConfirmOthers] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await authService.listSessions();
      setSessions(result.sessions);
    } catch (cause) {
      setLoadError(cause instanceof Error && cause.message ? cause.message : 'Could not load signed-in sessions.');
    } finally {
      setLoading(false);
    }
  }, [authService]);

  useEffect(() => { void load(); }, [load]);

  const otherSessions = useMemo(() => sessions.filter(session => !session.current), [sessions]);
  const groups = useMemo(() => {
    const byClient = new Map<string, AuthorizationSessionSummary[]>();
    for (const session of otherSessions) {
      const group = byClient.get(session.clientId);
      if (group) group.push(session);
      else byClient.set(session.clientId, [session]);
    }
    return byClient;
  }, [otherSessions]);

  const revokeSession = async (sessionId: string) => {
    setPendingSessionId(sessionId);
    setError(null);
    try {
      await authService.revokeSession(sessionId);
      setSessions(current => current.filter(session => session.id !== sessionId));
      setNotice('Session revoked.');
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : 'Could not revoke the session.');
    } finally {
      setPendingSessionId(null);
    }
  };

  const dismissConfirmOthers = () => {
    if (bulkAction) return;
    setConfirmOthers(false);
    setError(null);
  };

  const revokeOthers = async () => {
    setBulkAction('others');
    setError(null);
    try {
      await authService.revokeOtherSessions();
      setSessions(current => current.filter(session => session.current));
      setConfirmOthers(false);
      setNotice('Other sessions signed out. You’re still signed in here.');
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : 'Could not revoke other sessions.');
    } finally {
      setBulkAction(null);
    }
  };

  const revokeAll = async () => {
    setBulkAction('all');
    setError(null);
    try {
      await authService.revokeAllSessions();
      await logout();
    } catch (revokeError) {
      setError(revokeError instanceof Error
        ? revokeError.message
        : 'Could not revoke all sessions. A recent sign-in may be required.');
      setBulkAction(null);
      setConfirmAll(false);
    }
  };

  const renderSession = (session: AuthorizationSessionSummary) => (
    <article className="authorization-session-row" key={session.id}>
      <div className="authorization-session-icon"><ClientIcon clientId={session.clientId} /></div>
      <div className="authorization-session-copy">
        <div className="authorization-session-title">
          {session.clientLabel}
          {session.current ? <span className="authorization-session-current">Current</span> : null}
        </div>
        <div className="authorization-session-meta">
          Signed in {formatTimestamp(session.createdAt)} · Last active {formatTimestamp(session.lastUsedAt)} · Expires by {formatTimestamp(session.expiresAt)}
        </div>
        {authenticationProviderLabel(session.authenticationProvider) ? (
          <div className="authorization-session-meta">Authenticated with {authenticationProviderLabel(session.authenticationProvider)}</div>
        ) : null}
      </div>
      {!session.current ? (
        <Button size="sm" variant="outline-danger" disabled={pendingSessionId !== null || bulkAction !== null}
          onClick={() => void revokeSession(session.id)}>
          {pendingSessionId === session.id ? <Spinner size="sm" animation="border" /> : 'Revoke'}
        </Button>
      ) : null}
    </article>
  );

  return (
    <section className="linked-accounts-section authorization-sessions-section">
      <div className="linked-accounts-section-header authorization-sessions-header">
        <div>
          <h6 className="linked-accounts-section-title">Signed-in sessions</h6>
          <p className="linked-accounts-section-copy">Each sign-in can create a session, even on the same device. Revoke any sign-ins you don’t recognize.</p>
        </div>
        <Button size="sm" variant="outline-secondary"
          disabled={loading || bulkAction !== null || pendingSessionId !== null || otherSessions.length === 0}
          onClick={() => { setError(null); setNotice(null); setConfirmAll(false); setConfirmOthers(true); }}>
          Sign out all other sessions
        </Button>
      </div>

      {error && !confirmOthers ? <div className="authorization-sessions-notice authorization-sessions-notice--error" role="alert">{error}</div> : null}
      {notice ? <div ref={noticeRef} tabIndex={-1} className="authorization-sessions-notice" role="status">{notice}</div> : null}

      {loading ? (
        <div className="authorization-sessions-loading"><Spinner animation="border" size="sm" /> Loading sessions...</div>
      ) : loadError ? (
        <div className="authorization-sessions-notice authorization-sessions-notice--error" role="alert">
          {loadError} <Button size="sm" variant="link" onClick={() => void load()}>Try again</Button>
        </div>
      ) : (
        <>
          {sessions.length === 0 && <p>No signed-in sessions.</p>}
          {sessions.some(session => session.current) && (
            <div className="authorization-sessions-list">{sessions.filter(session => session.current).map(renderSession)}</div>
          )}
          {Array.from(groups, ([id, members]) => (
            <ClientSessions key={id} sessions={members} renderSession={renderSession} />
          ))}
        </>
      )}

      <Modal show={confirmOthers} centered className={`settings-nested-modal ${theme}`} data-bs-theme={theme}
        aria-labelledby={confirmTitleId} aria-describedby={confirmDescriptionId}
        onHide={dismissConfirmOthers}
        onExited={() => { if (otherSessions.length === 0) noticeRef.current?.focus(); }}>
        <Modal.Header closeButton={!bulkAction}>
          <Modal.Title id={confirmTitleId}>
            Sign out {otherSessions.length} other {otherSessions.length === 1 ? 'session' : 'sessions'}?
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p id={confirmDescriptionId} className="mb-0">You’ll stay signed in here. You’ll need to sign in again wherever you used those sessions. GAIA Code devices they approved will disconnect.</p>
          {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}
        </Modal.Body>
        <Modal.Footer>
          <Button autoFocus variant="secondary" disabled={bulkAction !== null}
            onClick={dismissConfirmOthers}>Cancel</Button>
          <Button variant="danger" disabled={bulkAction !== null} onClick={() => void revokeOthers()}>
            {bulkAction === 'others' ? 'Signing out…' : 'Sign out other sessions'}
          </Button>
        </Modal.Footer>
      </Modal>

      <div className="authorization-sessions-danger">
        {!confirmAll ? (
          <Button size="sm" variant="outline-danger" disabled={bulkAction !== null || pendingSessionId !== null} onClick={() => setConfirmAll(true)}>
            Sign out everywhere
          </Button>
        ) : (
          <div className="authorization-sessions-confirm" role="alert">
            <span>This revokes every session, including this one. All paired GAIA Code devices will disconnect.</span>
            <Button size="sm" variant="outline-secondary" disabled={bulkAction !== null} onClick={() => setConfirmAll(false)}>Cancel</Button>
            <Button size="sm" variant="danger" disabled={bulkAction !== null || pendingSessionId !== null} onClick={() => void revokeAll()}>
              {bulkAction === 'all' ? <Spinner size="sm" animation="border" /> : 'Confirm'}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
};

function ClientSessions({ sessions, renderSession }: Readonly<{
  sessions: AuthorizationSessionSummary[];
  renderSession: (session: AuthorizationSessionSummary) => ReactNode;
}>) {
  const [visible, setVisible] = useState(0);
  const listId = useId();
  const batch = 10;
  const next = Math.min(batch, sessions.length - visible);
  return (
    <div>
      <button type="button" className="authorization-sessions-disclosure"
        aria-expanded={visible > 0} aria-controls={listId}
        onClick={() => setVisible(visible ? 0 : batch)}>
        <span>{sessions[0].clientLabel}</span>
        <span className="authorization-sessions-disclosure__count">
          {sessions.length} other {sessions.length === 1 ? 'session' : 'sessions'} <span aria-hidden="true">{visible ? '▴' : '▾'}</span>
        </span>
      </button>
      <div id={listId} hidden={!visible}>
        <div className="authorization-sessions-list">{sessions.slice(0, visible).map(renderSession)}</div>
        {next > 0 && <Button size="sm" variant="link" onClick={() => setVisible(count => count + batch)}>Show {next} more</Button>}
      </div>
    </div>
  );
}
