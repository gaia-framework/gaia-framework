import { useEffect, useRef, useState } from 'react';
import type { RunDto } from '@gaia-framework/browser-sdk';
import type { PendingConversationRun } from '../contexts/RunActivityContext';
import type { RunChatService } from '../services/RunChatService';

const isActive = (run: RunDto) => run.status === 'queued' || run.status === 'running';
interface RunCache {
  conversationId: string;
  service: RunChatService;
  runs: Map<string, RunDto>;
  unresolvedIds: Set<string>;
  hydrated: boolean;
}

function activeRunIds(cache: RunCache, pendingId?: string): string[] {
  const ids = new Set([...cache.runs.values()].filter(isActive).map(run => run.id));
  cache.unresolvedIds.forEach(id => ids.add(id));
  if (pendingId && !cache.runs.has(pendingId)) ids.add(pendingId);
  return [...ids];
}

async function refreshActiveRuns(cache: RunCache, pendingId: string | undefined, signal: AbortSignal): Promise<RunDto[]> {
  const results = await Promise.allSettled(activeRunIds(cache, pendingId).map(id => cache.service.getConversationRun(id, signal)));
  return results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
}

/** Hydrate history once, then refresh individual active Runs using persisted timestamps. */
export function useConversationRuns(conversationId: string | null | undefined, service: RunChatService | undefined,
  pending?: PendingConversationRun): RunDto[] {
  const [snapshot, setSnapshot] = useState<{ conversationId: string; runs: RunDto[] }>();
  const cacheRef = useRef<RunCache | undefined>(undefined);
  useEffect(() => {
    if (!conversationId || !service || typeof service.listConversationRuns !== 'function') return;
    const previous = cacheRef.current;
    const cache: RunCache = previous?.conversationId === conversationId && previous.service === service
      ? previous : { conversationId, service, runs: new Map(), unresolvedIds: new Set(), hydrated: false };
    if (pending?.runId && !cache.runs.has(pending.runId)) cache.unresolvedIds.add(pending.runId);
    cacheRef.current = cache;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let hydrateAfterFlight = false;
    let hydrationRetryDelay = 2000;
    const refresh = async (hydrate = false) => {
      clearTimeout(timeout);
      if (controller.signal.aborted) return;
      if (inFlight) {
        hydrateAfterFlight ||= hydrate;
        return;
      }
      if (!document.hidden) {
        inFlight = true;
        try {
          const runs = hydrate
            ? await service.listConversationRuns(conversationId, controller.signal)
            : await refreshActiveRuns(cache, pending?.runId, controller.signal);
          if (controller.signal.aborted) return;
          if (hydrate) {
            cache.hydrated = true;
            hydrationRetryDelay = 2000;
          }
          runs.filter(run => run.conversationId === conversationId).forEach(run => {
            cache.runs.set(run.id, run);
            cache.unresolvedIds.delete(run.id);
          });
          setSnapshot({ conversationId, runs: [...cache.runs.values()] });
        } catch {
          // Timing is supplementary: a failed refresh must never interrupt the message stream.
        } finally {
          inFlight = false;
        }
      }
      if (controller.signal.aborted) return;
      if (hydrateAfterFlight) {
        hydrateAfterFlight = false;
        void refresh(true);
      } else if (!cache.hydrated) {
        timeout = setTimeout(() => { void refresh(true); }, hydrationRetryDelay);
        hydrationRetryDelay = Math.min(hydrationRetryDelay * 2, 30_000);
      } else if (activeRunIds(cache, pending?.runId).length > 0) {
        timeout = setTimeout(() => { void refresh(); }, 2000);
      }
    };
    const onVisible = () => { void refresh(true); };
    void refresh(!cache.hydrated || Boolean(pending?.runId && !cache.runs.has(pending.runId)));
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      controller.abort();
      clearTimeout(timeout);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [conversationId, service, pending?.runId, pending?.statusDetail, pending?.recoveryState, pending?.pendingApproval?.approvalRequestId]);
  return snapshot && snapshot.conversationId === conversationId ? snapshot.runs : [];
}
