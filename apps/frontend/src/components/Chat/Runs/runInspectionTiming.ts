import type { RunInspection } from '@gaia-framework/browser-sdk';

export function elapsed(begin: string, end?: string) {
  if (!end) return undefined;

  const ms = Date.parse(end) - Date.parse(begin);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

export function duration(ms?: number) {
  if (ms == null) return '—';
  if (ms < 1000) return ms.toLocaleString() + ' ms';

  const seconds = Math.round(ms / 10) / 100;

  if (seconds < 60) return seconds.toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' s';

  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours) return hours.toLocaleString() + 'h ' + (minutes % 60) + 'm';

  return minutes + 'm ' + Math.floor(seconds % 60) + 's';
}

/** Use the union of recorded waits. Other time can include queueing, retries and subagents. */
export function approvalTiming(run: RunInspection) {
  const total = elapsed(run.createdAt, run.completedAt);

  if (!total || run.gaps.includes('records_limited')) return undefined;

  const waits: Array<{ start: number; end: number }> = [];

  for (const event of run.timeline) {
    if (event.kind !== 'approval') continue;

    const start = elapsed(run.createdAt, event.at);
    const end = elapsed(run.createdAt, event.decidedAt);

    if (start == null || end == null || end < start || end > total) return undefined;

    waits.push({ start, end });
  }

  let last = 0;
  let waiting = 0;

  for (const { start, end } of waits.sort((a, b) => a.start - b.start)) {
    waiting += Math.max(0, end - Math.max(start, last));
    last = Math.max(last, end);
  }

  return waiting ? { waiting, other: total - waiting, total } : undefined;
}
