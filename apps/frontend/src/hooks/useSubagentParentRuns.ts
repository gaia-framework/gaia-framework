import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunDto } from '@gaia-framework/browser-sdk';
import { useServices } from './useServices';
import { SUBAGENT_ACTIVITY_EVENT } from '../services/SubagentsService';
import { createSubagentRefreshScheduler } from '../utils/subagentRefresh';
import { isAuthenticationRequired, SUBAGENT_AUTHENTICATION_RETRY_EVENT } from '../utils/authenticationRequired';

/** Recover delegation anchors from canonical Runs, independently of message history DTOs. */
export function useSubagentParentRuns(conversationId?: string | null, activeRunId?: string, latestMessageSequence?: number | null) {
  const { subagentsService } = useServices();
  const [attempt, setAttempt] = useState(0);
  const [history, setHistory] = useState<{ conversationId: string; runs: RunDto[]; error?: string; authenticationRequired?: boolean }>();
  const authPause = useRef({ conversationId, paused: false });
  if (authPause.current.conversationId !== conversationId) authPause.current = { conversationId, paused: false };
  const retry = useCallback(() => { authPause.current.paused = false; setAttempt(value => value + 1); }, []);

  useEffect(() => {
    const retrySession = (event: Event) => {
      if ((event as CustomEvent<string | undefined>).detail === conversationId && authPause.current.paused) retry();
    };
    window.addEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, retrySession);
    return () => window.removeEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, retrySession);
  }, [conversationId, retry]);

  useEffect(() => {
    if (!conversationId || !subagentsService) return;
    const controller = new AbortController();
    let disposed = false;
    let loading = false;
    let queued = false;
    const refresh = () => {
      if (disposed || authPause.current.paused) return;
      if (loading) { queued = true; return; }
      loading = true;
      void subagentsService.listParentRuns(conversationId, controller.signal).then(runs => {
        if (!disposed) setHistory({ conversationId, runs });
      }).catch(error => {
        if (!disposed) {
          const authenticationRequired = isAuthenticationRequired(error);
          if (authenticationRequired) authPause.current.paused = true;
          setHistory(previous => ({
            conversationId,
            runs: previous?.conversationId === conversationId ? previous.runs : [],
            error: error instanceof Error ? error.message : 'Unable to recover subagent activity.',
            authenticationRequired,
          }));
        }
      }).finally(() => {
        loading = false;
        if (!disposed && queued) { queued = false; refresh(); }
      });
    };
    const scheduler = createSubagentRefreshScheduler(refresh, 5000);
    const refreshImmediately = () => scheduler.immediate();
    refreshImmediately();
    window.addEventListener('online', refreshImmediately);
    window.addEventListener('focus', refreshImmediately);
    window.addEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    return () => {
      disposed = true;
      controller.abort();
      scheduler.dispose();
      window.removeEventListener('online', refreshImmediately);
      window.removeEventListener('focus', refreshImmediately);
      window.removeEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    };
  }, [conversationId, activeRunId, latestMessageSequence, attempt, subagentsService]);

  const current = history?.conversationId === conversationId ? history : undefined;
  return { parentRuns: current?.runs ?? [], error: current?.error, authenticationRequired: current?.authenticationRequired, retry };
}
