import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunDto, SubagentDto } from '@gaia-framework/browser-sdk';
import { useServices } from './useServices';
import { SUBAGENT_ACTIVITY_EVENT } from '../services/SubagentsService';
import type { ChatMessage } from '../types';
import type { SubagentTaskGroup } from '../components/Chat/Subagents/SubagentConversationContext';
import { createSubagentRefreshScheduler } from '../utils/subagentRefresh';
import { retainSubagentName } from '../components/Chat/Subagents/subagentPresentation';
import { isAuthenticationRequired, SUBAGENT_AUTHENTICATION_RETRY_EVENT } from '../utils/authenticationRequired';

type Activity = { workers: SubagentDto[]; error?: string; authenticationRequired?: boolean };

/** One bounded activity cache supplies both conversation and Run launchers. */
export function useSubagentTaskGroups(
  conversationId: string | undefined,
  parents: RunDto[],
  activeRunId: string | undefined,
  messages: ChatMessage[],
  titles?: Readonly<Record<string, string>>,
  enabled = true,
) {
  const { subagentsService } = useServices();
  const [cache, setCache] = useState<{ conversationId: string; rows: Record<string, Activity> }>();
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { authPause.current.paused = false; setAttempt(value => value + 1); }, []);
  const cacheRef = useRef(cache);
  const authPause = useRef({ conversationId, paused: false });
  if (authPause.current.conversationId !== conversationId) authPause.current = { conversationId, paused: false };
  cacheRef.current = cache;
  const ownedParents = parents.filter(run => run.conversationId === conversationId && !run.parentRunId && !run.subagentId);
  const parentIds = [...new Set([...(activeRunId ? [activeRunId] : []), ...ownedParents.map(run => run.id)])];
  const parentKey = parentIds.join('\n');
  const activeParentKey = ownedParents.filter(run => ['queued', 'running'].includes(run.status)).map(run => run.id).join('\n');

  useEffect(() => {
    const retrySession = (event: Event) => {
      if ((event as CustomEvent<string | undefined>).detail === conversationId && authPause.current.paused) retry();
    };
    window.addEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, retrySession);
    return () => window.removeEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, retrySession);
  }, [conversationId, retry]);

  useEffect(() => {
    if (!enabled || !conversationId || !subagentsService) return;
    const ids = parentKey ? parentKey.split('\n') : [];
    const activeParents = new Set(activeParentKey ? activeParentKey.split('\n') : []);
    const controller = new AbortController();
    let loading = false;
    let offset = 0;

    const refresh = async (selectedIds: string[]) => {
      if (loading || controller.signal.aborted || authPause.current.paused) return;
      loading = true;
      let next = 0;
      const results: Record<string, Activity> = {};
      const loadNext = async () => {
        while (next < selectedIds.length && !controller.signal.aborted && !authPause.current.paused) {
          const id = selectedIds[next++];
          try {
            results[id] = { workers: await subagentsService.listSubagents(id, controller.signal) };
          } catch (error) {
            const previous = cacheRef.current?.conversationId === conversationId ? cacheRef.current.rows[id] : undefined;
            const authenticationRequired = isAuthenticationRequired(error);
            if (authenticationRequired && !controller.signal.aborted) authPause.current.paused = true;
            results[id] = { workers: previous?.workers ?? [], authenticationRequired, error: error instanceof Error ? error.message : 'Unable to load task activity.' };
          }
        }
      };

      try {
        await Promise.all(Array.from({ length: Math.min(4, selectedIds.length) }, loadNext));
        if (!controller.signal.aborted) setCache(previous => {
          const retained = previous?.conversationId === conversationId ? previous.rows : {};
          // Run-derived approval state can change without advancing worker version fields.
          // Prefer a successful current-parent observation when those fields tie.
          return { conversationId, rows: mergeActivityRows(retained, results, ids, selectedIds, activeParents, activeRunId) };
        });
      } finally {
        loading = false;
      }
    };
    const refreshAll = () => { void refresh(ids); };
    const refreshActive = () => {
      const current = cacheRef.current?.conversationId === conversationId ? cacheRef.current.rows : {};
      const coveredParents = [...activeParents, ...(activeRunId ? [activeRunId] : [])];
      const settlingWorkers = new Set(coveredParents.flatMap(id => current[id]?.workers.map(worker => worker.id) ?? []));
      const pending = ids.filter(id => {
        if (id === activeRunId) return false;
        if (activeParents.has(id) || !current[id] || current[id].error) return true;
        // A retained worker can be busy under a newer parent; that does not reactivate old tasks.
        const settling = current[id].workers.filter(worker => worker.state === 'closing'
          || (worker.state === 'open' && worker.currentRunId && worker.currentRunStatus === 'running'
            && worker.currentRunStatusDetail === 'cancelling'));
        const unsettled = settling.some(worker => !settlingWorkers.has(worker.id));
        settling.forEach(worker => settlingWorkers.add(worker.id));
        return unsettled;
      });
      // Large histories must not multiply five-second polling into an unbounded request burst.
      const rotated = [...pending.slice(offset), ...pending.slice(0, offset)].slice(0, activeRunId ? 19 : 20);
      offset = pending.length ? (offset + rotated.length) % pending.length : 0;
      void refresh([...(activeRunId ? [activeRunId] : []), ...rotated]);
    };

    const scheduler = createSubagentRefreshScheduler(refreshActive, 5000);
    const refreshImmediately = () => scheduler.immediate(refreshAll);
    refreshImmediately();
    window.addEventListener('focus', refreshImmediately);
    window.addEventListener('online', refreshImmediately);
    window.addEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    const timer = window.setInterval(scheduler.schedule, 5000);
    return () => {
      controller.abort();
      scheduler.dispose();
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshImmediately);
      window.removeEventListener('online', refreshImmediately);
      window.removeEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    };
  }, [enabled, conversationId, parentKey, activeParentKey, activeRunId, attempt, subagentsService]);

  const current = cache && cache.conversationId === conversationId ? cache.rows : {};
  const groups: SubagentTaskGroup[] = ownedParents.map(run => ({ run, title: titles?.[run.id] || taskTitle(run, messages),
    workers: current[run.id]?.workers ?? [], error: current[run.id]?.error, authenticationRequired: current[run.id]?.authenticationRequired }));
  if (activeRunId && !groups.some(group => group.run.id === activeRunId)) {
    const run: RunDto = { id: activeRunId, conversationId: conversationId ?? '', status: 'running' };
    groups.unshift({ run, title: titles?.[run.id] || taskTitle(run, messages), workers: current[activeRunId]?.workers ?? [], error: current[activeRunId]?.error, authenticationRequired: current[activeRunId]?.authenticationRequired });
  }

  return { conversationId, groups, retry };
}

function mergeActivityRows(retained: Record<string, Activity>, results: Record<string, Activity>, ids: string[],
  selectedIds: string[], activeParents: Set<string>, activeRunId?: string): Record<string, Activity> {
  const priority = (id: string) => Number(activeParents.has(id)) + (id === activeRunId ? 2 : 0);
  const observed = [...selectedIds].sort((left, right) => priority(left) - priority(right));
  const workers = newestWorkers(retained, observed.flatMap(id => results[id] ? [results[id]] : []));
  // Drop parents outside the current bounded discovery window.
  return Object.fromEntries(ids.flatMap(id => {
    const activity = results[id] ?? retained[id];
    return activity ? [[id, { ...activity, workers: activity.workers.map(worker => workers.get(worker.id) ?? worker) }]] : [];
  }));
}

function newestWorkers(retained: Record<string, Activity>, results: Activity[]) {
  const workers = new Map<string, SubagentDto>();
  const candidates = [...Object.values(retained), ...results.filter(row => !row.error)].flatMap(row => row.workers);
  for (const candidate of candidates) {
    const previous = workers.get(candidate.id);
    if (!previous || candidate.revision > previous.revision
      || (candidate.revision === previous.revision && workerActivityVersion(candidate) >= workerActivityVersion(previous)))
      workers.set(candidate.id, retainSubagentName(candidate, previous));
  }
  return workers;
}

function workerActivityVersion(worker: SubagentDto) {
  return Math.max(Date.parse(worker.updatedAt ?? '') || 0, Date.parse(worker.lastActivityAt ?? '') || 0);
}

function taskTitle(run: RunDto, messages: ChatMessage[]): string {
  const trigger = messages.find(message => message.id === run.triggerMessageId);
  const task = trigger?.content.flatMap(item => item.type === 'text' ? [item.text] : []).join(' ').replace(/\s+/g, ' ').trim();
  if (task) return task.length > 112 ? `${task.slice(0, 109).trimEnd()}…` : task;
  return run.createdAt ? `Task from ${new Date(run.createdAt).toLocaleString()}` : 'Current task';
}
