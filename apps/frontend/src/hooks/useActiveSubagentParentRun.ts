import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunDto } from '@gaia-framework/browser-sdk';
import { useServices } from './useServices';
import { SUBAGENT_ACTIVITY_EVENT } from '../services/SubagentsService';
import { createSubagentRefreshScheduler } from '../utils/subagentRefresh';
import { isAuthenticationRequired, SUBAGENT_AUTHENTICATION_RETRY_EVENT } from '../utils/authenticationRequired';

/** Mutation authority comes from current server state, independently of local pending Run state. */
export function useActiveSubagentParentRun(conversationId: string | undefined, preferredRunId: string | undefined, enabled: boolean) {
  const { subagentsService } = useServices();
  const [snapshot, setSnapshot] = useState<{ conversationId: string; preferredRunId?: string; run?: RunDto; error?: string; authenticationRequired?: boolean }>();
  const authPause = useRef({ conversationId, paused: false });
  if (authPause.current.conversationId !== conversationId) authPause.current = { conversationId, paused: false };
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { authPause.current.paused = false; setAttempt(value => value + 1); }, []);
  useEffect(() => {
    const retrySession = (event: Event) => {
      if ((event as CustomEvent<string | undefined>).detail === conversationId && authPause.current.paused) retry();
    };
    window.addEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, retrySession);
    return () => window.removeEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, retrySession);
  }, [conversationId, retry]);

  useEffect(() => {
    if (!conversationId || !enabled || !subagentsService) {
      setSnapshot(undefined);
      return;
    }
    const controller = new AbortController();
    let disposed = false;
    let inFlight = false;
    let queued = false;
    const refresh = () => {
      if (disposed || authPause.current.paused) return;
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      void subagentsService.findActiveParentRun(conversationId, preferredRunId, controller.signal).then(run => {
        if (!disposed) setSnapshot({ conversationId, preferredRunId, run });
      }).catch(error => {
        // An unavailable/stale read must never leave old mutation authority enabled.
        if (!disposed) {
          const authenticationRequired = isAuthenticationRequired(error);
          authPause.current.paused = authenticationRequired;
          setSnapshot({ conversationId, preferredRunId, authenticationRequired, error: 'Unable to verify the active parent task. Refresh before sending a follow-up.' });
        }
      }).finally(() => {
        inFlight = false;
        if (!disposed && queued) {
          queued = false;
          refresh();
        }
      });
    };
    const scheduler = createSubagentRefreshScheduler(refresh, 5000);
    const refreshImmediately = () => scheduler.immediate();
    refreshImmediately();
    const timer = window.setInterval(scheduler.schedule, 5000);
    window.addEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    window.addEventListener('online', refreshImmediately);
    window.addEventListener('focus', refreshImmediately);
    return () => {
      disposed = true;
      controller.abort();
      scheduler.dispose();
      window.clearInterval(timer);
      window.removeEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
      window.removeEventListener('online', refreshImmediately);
      window.removeEventListener('focus', refreshImmediately);
    };
  }, [conversationId, preferredRunId, enabled, subagentsService, attempt]);
  const current = enabled && snapshot && snapshot.conversationId === conversationId && snapshot.preferredRunId === preferredRunId ? snapshot : undefined;
  return { run: current?.run, error: current?.error, authenticationRequired: current?.authenticationRequired || authPause.current.paused, retry };
}
