import { currentLink, matchesGoal, type Goal } from '../continuity/Continuity.js';
import { day, sameDestination, type Candidate, type Preferences, type Scope } from '../Insight.js';
import type { Statement } from '../MemoryRules.js';
import { typicalDay, type WorkShift } from './WorkSchedule.js';
import { timed, type Policy } from './Policy.js';

const minute = 60_000;
type Interval = { start: number; end: number };
type Deadline = { item: Candidate; due: number; effort: number };

// Only explicit, dated first-person accounts of the same activity can replace the default.
// No inference from the gap between a promise and the time it was marked done.
function completion(record: Statement, now: number, since: number, extended: boolean, dayMinutes: number) {
  if (record.basis !== 'episode' || !record.messageId || !record.conversationId) return;
  if (!(record.observed < now && record.observed >= Math.max(since, now - 180 * day))) return;
  const match =
    /^it took me (\d{1,3}) (minutes?|hours?|working days?) to ([\p{L}\p{N} '-]{5,100})[.!]?$/iu.exec(
      record.quote.trim().toLowerCase(),
    );
  if (!match) return;
  const minutes =
    Number(match[1]) * (match[2].startsWith('working') ? dayMinutes : match[2].startsWith('hour') ? 60 : 1);
  const activity = match[3].trim();
  if (!extended && match[2].startsWith('working')) return;
  if (minutes < 1 || minutes > (extended ? 4800 : 480) || activity.split(' ').length < 3) return;
  return { minutes, activity, id: record.conversationId + '/' + record.messageId };
}

function activityOf(item: Candidate) {
  // Require the entire verb phrase up to an explicit time marker, not a keyword overlap.
  const phrase = /^i(?:['’]ll| will| need to| have to) (.+)$/u.exec(item.summary.trim().toLowerCase())?.[1];
  if (!phrase) return;
  const when = phrase.search(
    / (?:today|tomorrow|(?:by|before|at|on) (?:today|tomorrow|\d{4}-\d\d-\d\d|\d{1,2}:\d\d|\d{1,2} ?[ap]m))\b/u,
  );
  if (when > 0) return phrase.slice(0, when);
}

export function durations(
  records: Statement[],
  now: number,
  since: number,
  extended = false,
  shifts?: WorkShift[],
) {
  const dayMinutes = extended ? typicalDay(shifts) : 0;
  const samples = new Map<string, Map<string, number>>();
  for (const record of records) {
    const result = completion(record, now, since, extended, dayMinutes);
    if (!result) continue;
    const entries = samples.get(result.activity) ?? new Map<string, number>();
    entries.set(result.id, result.minutes);
    samples.set(result.activity, entries);
  }
  return (label: string) => {
    const history = samples.get(label.trim().toLowerCase().replace(/[.!]$/, ''));
    if (!history || history.size < 3) return;
    const values = [...history.values()].sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    const minutes = Math.ceil((values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2);
    return { minutes, samples: history.size };
  };
}
export function estimateEffort(records: Statement[], now: number, scope: Scope, since: number) {
  const lookup = durations(records, now, since);
  return (item: Candidate): Candidate => {
    if (!timed(item) || !sameDestination(item, scope)) return item;
    const effortHistory = lookup(activityOf(item) ?? '');
    return effortHistory ? { ...item, effortHistory } : item;
  };
}

function meetings(items: Candidate[], travel: number, now: number) {
  const intervals: Interval[] = [];
  for (const item of items) {
    if (item.kind !== 'meeting' || item.classification !== 'verified' || !item.meetingEnd) continue;
    const event = Date.parse(item.expiresAt);
    const end = Date.parse(item.meetingEnd);
    if (end > now && end > event) intervals.push({ start: Math.max(now, event - travel * minute), end });
  }
  return intervals.sort((a, b) => a.start - b.start);
}

// Both meetings and their travel buffers can overlap. Advance past each occupied
// minute once. Any unrecorded commitments can only reduce this upper bound further.
function workWindow(intervals: Interval[], now: number, due: number, effort: number) {
  let cursor = now;
  let free = 0;
  let longest = 0;
  let latest: number | undefined;
  const gap = (end: number) => {
    const length = Math.max(0, end - cursor);
    free += length;
    longest = Math.max(longest, length);
    if (length >= effort * minute) latest = end - effort * minute;
  };
  for (const { start, end } of intervals) {
    if (start >= due) break;
    gap(start);
    cursor = Math.max(cursor, end);
  }
  gap(due);
  return { free: Math.floor(free / minute), longest: Math.floor(longest / minute), latest };
}

type WorkWindow = ReturnType<typeof workWindow>;

function windowNote(window: WorkWindow, effort: number, zone: string) {
  if (window.latest === undefined)
    return (
      'No uninterrupted ' +
      effort +
      '-minute window remains. The longest known opening is ' +
      window.longest +
      ' min.'
    );
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(window.latest);
  return 'Based on known bookings, start by ' + time + ' for ' + effort + ' uninterrupted minutes.';
}

function dependencies(items: Candidate[], p: Preferences, goals: Goal[]) {
  if (!p.investigate || !p.categories.includes('dependency')) return [];
  const tracked = new Set(
    items
      .filter(
        (item) =>
          item.kind === 'dependency' &&
          item.key.startsWith('goal:') &&
          item.investigation &&
          item.summary.startsWith('Next step: ') &&
          item.evidence.some((e) => p.sources.includes(e.source)),
      )
      .map((item) => item.key),
  );
  return goals.filter((goal) => goal.state === 'active' && tracked.has('goal:' + goal.id));
}

function describe(
  deadline: Deadline,
  free: number,
  count: number,
  total: number,
  goals: Goal[],
  source: { fingerprint?: string; digest?: string },
  hint?: string,
) {
  const { fingerprint, digest } = source;
  const { item, effort } = deadline;
  const parts: string[] = hint ? [hint] : [];
  if (total > free) {
    const quantity = count === 1 ? 'This commitment may need ' : count + ' commitments due by then may need ';
    parts.push(
      'At most ' +
        free +
        ' min remain before this deadline after known bookings. ' +
        quantity +
        total +
        ' min if still outstanding.',
    );
  }
  if (total > free || hint) {
    if (item.effortHistory)
      parts.push(
        'This estimate uses a median of ' +
          effort +
          ' min from ' +
          item.effortHistory.samples +
          ' past reports.',
      );
    else parts.push('Allowing your default of ' + effort + ' min for this commitment.');
  }
  const decision = (goal: Goal) => goal.links?.find((link) => link.fingerprint === fingerprint);
  if (goals.some((g) => currentLink(decision(g), digest)))
    parts.push('A goal you linked has an open step. Check whether it affects this deadline.');
  else if (goals.some((g) => !decision(g) && matchesGoal(g, item)))
    parts.push('A possibly related goal has an open step. Verify that it applies to this deadline.');
  return parts.join(' ');
}

function deadlineFor(item: Candidate, policy: Policy, now: number): Deadline[] {
  if (!timed(item)) return [];
  const due = Date.parse(item.confirmedDueAt!);
  if (!(due > now)) return [];
  return [{ item, due, effort: item.effortHistory?.minutes ?? policy.effortMinutes }];
}

function scopeWindows(items: Candidate[], policy: Policy, now: number) {
  const intervals = meetings(items, policy.travelMinutes, now);
  const records = items.flatMap((item) => deadlineFor(item, policy, now));
  const occupied = [...intervals];
  const scheduled = new Map<string, WorkWindow>();
  // Reserve each estimated block once, working back from later deadlines.
  // Rebuild from current evidence every time so moves and cancellations release time.
  return records
    .sort((a, b) => b.due - a.due || b.item.key.localeCompare(a.item.key))
    .map((record) => {
      const { item, due, effort } = record;
      const key = JSON.stringify([due, item.summary.trim().toLowerCase()]);
      const baseline = workWindow(intervals, now, due, effort);
      if (!policy.predictiveAlerts) return { ...record, window: baseline };
      const prior = scheduled.get(key);
      if (prior) return { ...record, window: prior };
      const window = workWindow(occupied, now, due, effort);
      // The cumulative deficit calculation already counts the other commitments.
      window.free = baseline.free;
      scheduled.set(key, window);
      if (window.latest !== undefined) {
        occupied.push({ start: window.latest, end: window.latest + effort * minute });
        occupied.sort((a, b) => a.start - b.start);
      }
      return { ...record, window };
    });
}

// The caller supplies a single authorized destination. Keep tentative times
// separate from both the candidate fingerprint and its confirmed deadline.
export function latestStarts(items: Candidate[], policy: Policy, now: number, unavailable = now) {
  const starts = new Map<Candidate, number>();
  for (const record of scopeWindows(items, policy, now))
    starts.set(record.item, record.window.latest ?? unavailable);
  return starts;
}

function planScope(
  items: Candidate[],
  p: Preferences,
  policy: Policy,
  now: number,
  goals: Goal[],
  fingerprint?: (item: Candidate) => string,
  digest?: (item: Candidate) => string,
) {
  const related = dependencies(items, p, goals);
  const deadlines = scopeWindows(items, policy, now).sort((a, b) => a.due - b.due);
  const notes = new Map<Candidate, string>();
  const counted = new Set<string>();
  let total = 0;
  let next = 0;
  for (const record of deadlines) {
    // Equal deadlines compete with each other regardless of collection order.
    while (next < deadlines.length && deadlines[next].due <= record.due) {
      const other = deadlines[next++];
      const key = JSON.stringify([other.due, other.item.summary.trim().toLowerCase()]);
      if (!counted.has(key)) total += other.effort;
      counted.add(key);
    }
    const combined = deadlines.length > 1 ? 'This estimate also allows for competing commitments. ' : '';
    const hint = policy.predictiveAlerts
      ? combined + windowNote(record.window, record.effort, p.timeZone)
      : undefined;
    const note = describe(
      record,
      record.window.free,
      counted.size,
      total,
      related,
      { fingerprint: fingerprint?.(record.item), digest: digest?.(record.item) },
      hint,
    );
    if (note) notes.set(record.item, note);
  }
  return notes;
}

/** Hints only. Never change the commitment, its classification, identity, urgency or actions. */
export function planDeadlines(
  candidates: Candidate[],
  p: Preferences,
  now: number,
  goals: Goal[],
  fingerprint?: (item: Candidate) => string,
  digest?: (item: Candidate) => string,
): Candidate[] {
  const policy = p.reliability;
  if (!policy?.planning || !p.enabled || p.paused) return candidates;
  const scopes = new Map<string, Candidate[]>();
  for (const item of candidates) {
    if (item.historical || item.classification === 'suggestion' || !p.categories.includes(item.kind))
      continue;
    if (!(Date.parse(item.verifiedAt) <= now && Date.parse(item.expiresAt) > now)) continue;
    const key = JSON.stringify([item.projectId, item.assistantId]);
    const items = scopes.get(key) ?? [];
    items.push(item);
    scopes.set(key, items);
  }
  const notes = new Map<Candidate, string>();
  for (const items of scopes.values()) {
    const local = goals.filter((goal) => sameDestination(goal, items[0]));
    for (const [item, note] of planScope(items, p, policy, now, local, fingerprint, digest))
      notes.set(item, note);
  }
  return candidates.map((item) => (notes.has(item) ? { ...item, planningNote: notes.get(item) } : item));
}
