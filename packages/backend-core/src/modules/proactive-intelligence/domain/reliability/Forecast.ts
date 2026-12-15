import { day, type Candidate, type InsightSettings, type Preferences } from '../Insight.js';
import { canInterrupt, visible } from '../CategoryPolicy.js';
import { latestStarts } from './Planning.js';
import { pressing, priority, projectAllowed, type Alert } from './Policy.js';

interface Entry {
  candidate: Candidate;
  row: {
    id: string;
    alert?: Alert;
    seen: boolean;
    notified: number | null;
    reviewedDigest?: string | null;
    digest: string;
  };
}

// Counts and the earliest cooldown boundary are sufficient for sharing a
// budget. Never combine evidence, calendars or item identifiers across scopes.
export interface Capacity {
  slots: number;
  ordinary: number;
  next: number;
}
export const emptyCapacity = (): Capacity => ({ slots: 0, ordinary: 0, next: Infinity });
export function includeCapacity(current: Capacity, extra: Capacity) {
  current.slots += extra.slots;
  current.ordinary += extra.ordinary;
  current.next = Math.min(current.next, extra.next);
}

export function routineAllowance(limit: number, demand: Capacity, now: number, reserve = 0) {
  // A prediction needs an ordinary slot. An owner-protected deadline can
  // use the priority reserve, so only subtract it from the overall cap.
  return {
    limit: demand.next - now < 3_600_000 ? 0 : Math.max(0, limit - demand.slots),
    routineLimit: Math.max(0, limit - reserve - demand.ordinary),
  };
}

export function predictive(config: InsightSettings, p: Preferences) {
  return !!(
    p.enabled &&
    !p.paused &&
    !p.shadow &&
    p.level !== 'minimal' &&
    p.reliability?.planning &&
    p.reliability.predictiveAlerts &&
    config.enabled &&
    !config.shadow &&
    config.deliveryEnabled !== false &&
    config.notificationsEnabled !== false &&
    (canInterrupt(config, 'commitment') || canInterrupt(config, 'recommendation'))
  );
}

function nextAlert(entry: Entry, p: Preferences, latest: number, smart: boolean) {
  const { candidate: c, row } = entry;
  if (!projectAllowed(p, c) || c.covered || row.alert?.acknowledged || c.urgent) return;
  const due = Date.parse(c.confirmedDueAt!);
  if (Date.parse(p.focusUntil ?? '') >= due) return;
  // Owner protection reserves an exact alert, including after a read.
  // It must never turn into a prediction or an extra interruption.
  const exact = due - 30 * 60_000;
  if (row.alert?.protected) return row.alert.urgentAlerted ? undefined : exact;
  if (pressing(priority(p, c, row.alert))) return;
  if (row.seen || row.notified !== null || (smart && row.reviewedDigest === row.digest)) return;
  return Math.min(latest, exact);
}

// Entries must already be filtered for visibility, active state and mutes
// within a single destination. Recompute on every sweep and before delivery.
export function forecast(
  config: InsightSettings,
  p: Preferences,
  entries: Entry[],
  visibleItems: Candidate[],
  now: number,
  smart = false,
) {
  const starts = new Map<string, number>();
  const capacity = emptyCapacity();
  if (!predictive(config, p) || !p.reliability) return { starts, capacity };
  // Dismissing a meeting card does not cancel an accepted calendar event.
  // Recheck the bookings even if they are not eligible for interruptions.
  const items = entries
    .filter((entry) => entry.candidate.kind === 'commitment' && canInterrupt(config, 'commitment'))
    .map((entry) => entry.candidate);
  if (items.length && visible(config, 'meeting') && p.categories.includes('meeting'))
    items.push(...visibleItems.filter((item) => item.kind === 'meeting' && !item.historical));
  const windows = latestStarts(items, p.reliability, now);
  const counted = new Set<string>();
  const ordinary = new Set<string>();
  for (const entry of entries) {
    const { candidate, row } = entry;
    if (
      candidate.planStart !== undefined &&
      candidate.kind === 'recommendation' &&
      canInterrupt(config, 'recommendation')
    ) {
      if (
        !projectAllowed(p, candidate) ||
        row.alert?.acknowledged ||
        row.seen ||
        row.notified !== null ||
        (smart && row.reviewedDigest === row.digest)
      )
        continue;
      const at = candidate.planStart;
      starts.set(row.id, at);
      if (at > now && at < now + day) {
        counted.add(candidate.key);
        ordinary.add(candidate.key);
        capacity.next = Math.min(capacity.next, at);
      }
      continue;
    }
    const latest = windows.get(candidate);
    if (latest === undefined) continue;
    const start = nextAlert(entry, p, latest, smart);
    if (start === undefined || start >= now + day) continue;
    if (!row.alert?.protected) starts.set(row.id, start);
    if (start <= now) continue;
    const key = JSON.stringify([candidate.confirmedDueAt, candidate.summary.trim().toLowerCase()]);
    counted.add(key);
    if (!row.alert?.protected) ordinary.add(key);
    if (!row.alert?.protected || !p.reliability.bypassCooldown)
      capacity.next = Math.min(capacity.next, start);
  }
  capacity.slots = counted.size;
  capacity.ordinary = ordinary.size;
  return { starts, capacity };
}
