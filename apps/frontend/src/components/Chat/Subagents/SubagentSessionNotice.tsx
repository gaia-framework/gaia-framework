import { useEffect, useRef, useState } from 'react';
import { Alert, Button } from 'react-bootstrap';
import { useServices } from '../../../hooks/useServices';
import { SUBAGENT_AUTHENTICATION_RETRY_EVENT } from '../../../utils/authenticationRequired';

export function SubagentSessionNotice({ conversationId, onRetry }: Readonly<{ conversationId?: string; onRetry: () => void }>) {
  const { authService } = useServices();
  const [retrying, setRetrying] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(true);
  const scope = useRef(conversationId);
  scope.current = conversationId;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const retry = async () => {
    if (pending.current) return;
    pending.current = true;
    setRetrying(true);
    setFailed(false);
    try {
      await authService.synchronizeBrowserSession();
      if (!mounted.current || scope.current !== conversationId) return;
      onRetry();
      window.dispatchEvent(new CustomEvent(SUBAGENT_AUTHENTICATION_RETRY_EVENT, { detail: conversationId }));
    } catch {
      if (mounted.current && scope.current === conversationId) setFailed(true);
    } finally {
      pending.current = false;
      if (mounted.current) setRetrying(false);
    }
  };

  const redirect = conversationId ? `/conversations/${encodeURIComponent(conversationId)}` : '/';
  return <Alert variant="warning" className="subagent-session-notice">
    <strong>Sign in again to refresh access.</strong>
    <p>Your saved history is still available. Sign in in the new tab, then retry here.</p>
    <a className="btn btn-outline-dark btn-sm" href={`/login?redirect=${encodeURIComponent(redirect)}`} target="_blank" rel="noopener">Sign in again</a>{' '}
    <Button variant="link" size="sm" disabled={retrying} aria-busy={retrying} onClick={() => void retry()}>Retry connection</Button>
    {failed && <p className="mb-0" role="status">Access is still unavailable. Finish signing in, then retry.</p>}
  </Alert>;
}
