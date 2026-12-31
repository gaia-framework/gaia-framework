import type { PendingConversationRun } from '../../../contexts/RunActivityContext';
import type { RunPause, RunProgress } from '../../../services/RunChatService';
import type { CompanionPreferences } from '../../../types';

type Phase = Exclude<RunProgress['state'], 'started'> | 'approval' | 'cancelling' | 'detached' | 'restoring';

export type Work = {
  runId: string;
  conversationId: string;
  started: number;
  ended?: number;
  notifiedAt?: number;
  relaxedAt?: number;
  closing?: boolean;
  phase: Phase;
  expressive: boolean;
  shown?: boolean;
  dismissed?: boolean;
};

export type ActivityOptions = Pick<CompanionPreferences, 'text' | 'background'>;

const backgroundDelay = 3000;
const finishDuration = 6500;
export const collapseMs = 440;

// Give each queued outcome its own reading time, even if an approval or
// voice call held the slot. Avoid resurfacing stale outcomes on a later visit.
function backgroundEnd(work: Work, ended: number) {
  return work.notifiedAt === undefined ? ended + 60000 : work.notifiedAt + finishDuration;
}

function inlineEnd(work: Work, ended: number) {
  // A quiet response can settle promptly. Give gestures already in motion
  // time to finish, with a bounded fallback for an offscreen or stalled rig.
  if (work.phase !== 'completed' || !work.expressive) return ended + 1250;
  const deadline = ended + 3600;
  return work.relaxedAt === undefined ? deadline : Math.min(deadline, work.relaxedAt + 1050 + collapseMs);
}

export function recordProgress(previous: Map<string, Work>, event: RunProgress, now: number, expressive: boolean) {
  const work = previous.get(event.runId);
  if (event.state === 'started') {
    if (work?.ended !== undefined || work?.dismissed) return previous;
    const next = new Map(previous);
    // A new turn replaces the previous acknowledgement in the same chat.
    for (const [id, old] of next) if (old.conversationId === event.conversationId) next.delete(id);
    return next.set(event.runId, {
      runId: event.runId, conversationId: event.conversationId, phase: 'working', started: now,
      // Registration can already have painted the slot before the stream starts.
      shown: work?.shown, expressive: expressive && event.hasText,
    });
  }
  if (!work || work.ended !== undefined || work.phase === event.state) return previous;
  const terminal = event.state === 'completed' || event.state === 'failed' || event.state === 'cancelled';
  return new Map(previous).set(event.runId, { ...work, phase: event.state, ended: terminal ? now : undefined });
}

/** The pending collection owns liveness and approvals. Removal alone does
 * not indicate success. Recovery never authorizes sending an old message. */
export function reconcileWork(previous: Map<string, Work>, pending: Map<string, PendingConversationRun>, now: number,
  pause?: (runId: string) => RunPause | undefined) {
  const next = new Map(previous);
  for (const [id, work] of previous) {
    if (work.ended !== undefined ? now >= backgroundEnd(work, work.ended) : pending.get(work.conversationId)?.runId !== id)
      next.delete(id);
  }
  for (const item of pending.values()) {
    if (!next.has(item.runId) && item.recoveryState === 'attached') {
      next.set(item.runId, { conversationId: item.conversationId, runId: item.runId,
        started: Date.parse(item.createdAt) || now, phase: pause?.(item.runId) ?? 'working', expressive: false });
    }
  }
  return next;
}

export function visibleWork(records: Map<string, Work>, pending: Map<string, PendingConversationRun>,
  options: ActivityOptions, route: string | undefined, now: number) {
  const items: Work[] = [];
  let nextAt = Infinity;
  let chat: Work | undefined;
  for (const entry of records.values()) {
    const current = entry.conversationId === route;
    const run = pending.get(entry.conversationId);
    const work = { ...entry };
    // Inline replaces the progress row from the first paint. Only a new
    // background window waits, never a character moving between surfaces.
    const delay = current || entry.shown ? 0 : backgroundDelay;
    if (entry.ended !== undefined) {
      const expires = current ? inlineEnd(entry, entry.ended) : backgroundEnd(entry, entry.ended);
      if (now >= expires) continue;
      const collapseAt = expires - collapseMs;
      work.closing = current && now >= collapseAt;
      nextAt = Math.min(nextAt, current && !work.closing ? collapseAt : expires);
      // Never introduce a character after the answer is already in the chat.
      if (!entry.shown && (current || entry.ended - entry.started < delay)) continue;
    } else {
      if (run?.runId !== entry.runId) continue;
      if (run.statusDetail === 'cancelling') work.phase = 'cancelling';
      else if (run.pendingApproval) work.phase = 'approval';
      else if (run.recoveryState !== 'attached') work.phase = run.recoveryState;
    }
    if (entry.dismissed || (current ? options.text === 'off' : options.background === 'off')) continue;
    if (work.phase !== 'approval' && work.phase !== 'waiting_for_budget' && work.phase !== 'waiting_for_recovery') {
      if (!current && options.background === 'important' && !entry.ended) continue;
      if (delay && now < entry.started + delay) {
        nextAt = Math.min(nextAt, entry.started + delay);
        continue;
      }
    }
    if (current) chat = work;
    else items.push(work);
  }
  const priority = (work: Work) => {
    if (work.phase === 'approval') return 0;
    if (work.phase === 'waiting_for_budget' || work.phase === 'waiting_for_recovery') return 1;
    if (work.ended) return 2;
    return 3;
  };
  items.sort((a, b) => priority(a) - priority(b) || b.started - a.started);
  return { chat, items, nextAt };
}
