import type { Watcher, WatcherCheck } from '../../watchers/domain/Watcher.js';
import { iso, type Candidate } from './Insight.js';

// Only compare fixed, specific Watcher reasons. Arbitrary errors, generic
// failures and provider text must never be used as a cause or echoed as proof.
const knownReasons = new Map([
  ['the watcher model is unavailable', 'model unavailable'],
  ["the watcher's assistant is unavailable", 'assistant unavailable'],
  ['the bound source registration changed', 'source registration changed'],
  ['the bound resource changed', 'bound resource changed'],
  ['the source function is no longer registered', 'source function unregistered'],
  ['the device no longer advertises this event', 'device event unavailable'],
  ["the watcher's arguments do not match the current function schema", 'function arguments changed'],
]);

function cause(summary: string | null) {
  return knownReasons.get(summary?.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '') ?? '');
}

export function checkWatcherHistory(watcher: Watcher, since: number, now: number): boolean {
  const updated = Date.parse(watcher.updatedAt);
  if (!(updated >= since && updated <= now)) return false;
  if (watcher.status === 'needs_attention') return true;
  return watcher.status === 'active' && !!watcher.schedule && watcher.lastError === 'Watcher check could not complete';
}

function independentFailures(watcher: Watcher, history: WatcherCheck[], since: number) {
  if (!watcher.schedule) return;
  const current = history.filter((x) => x.watcherId === watcher.id && x.revision === watcher.revision);
  if (current.some((x) => !Number.isFinite(Date.parse(x.scheduledAt)))) return;
  current.sort((a, b) => Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt));
  const latest = current.slice(0, 3);
  if (new Set(latest.map((x) => x.id)).size !== 3) return;
  const spacing = 'intervalSeconds' in watcher.schedule ? watcher.schedule.intervalSeconds * 1000 : 1;
  if (!(spacing > 0)) return;
  let next = Infinity;
  for (const check of latest) {
    const scheduled = Date.parse(check.scheduledAt);
    const completed = Date.parse(check.completedAt ?? '');
    if (!check.id || check.status !== 'failed' || check.priorCheckId !== watcher.lastGoodCheckId) return;
    if (!(scheduled >= since && completed >= scheduled && completed < next)) return;
    if (next - scheduled < spacing) return;
    next = scheduled;
  }
  if (Date.parse(latest[0].completedAt!) !== Date.parse(watcher.updatedAt)) return;
  // A late success may have an earlier scheduled time than the newest failures.
  if (current.some((x) => x.status === 'completed' && Date.parse(x.completedAt ?? '') >= next)) return;
  return latest;
}

export function watcherFailure(
  item: Candidate,
  watcher: Watcher,
  history: WatcherCheck[],
  since: number,
): Candidate | undefined {
  // An edit between the owner's list and history reads invalidates the old item.
  if (history.some((x) => x.watcherId === watcher.id && x.revision > watcher.revision)) return;
  const checks = independentFailures(watcher, history, since);
  if (!checks) return watcher.status === 'needs_attention' ? item : undefined;
  const reason = cause(watcher.lastError);
  const matched = reason && checks.every((check) => cause(check.summary) === reason);
  return {
    ...item,
    kind: matched ? 'trend' : 'failure',
    title: 'Three scheduled Watcher checks failed',
    why: matched
      ? 'Each check reported the same issue: ' + reason + '.'
      : 'Three separate checks failed. A common cause has not been confirmed.',
    classification: watcher.status === 'active' ? 'suggestion' : item.classification,
    evidence: checks.map((check) => ({
      source: 'activity',
      label: 'Failed check · version ' + watcher.revision,
      excerpt: 'Scheduled for ' + iso(Date.parse(check.scheduledAt)) +
        ' · ' + (cause(check.summary) ?? 'Cause unconfirmed'),
      observedAt: check.completedAt!,
      conversationId: watcher.conversationId ?? undefined,
    })),
  };
}
