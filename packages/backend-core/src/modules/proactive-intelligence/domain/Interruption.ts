import { projectAllowed, pressing, timed, priority, type Alert } from './reliability/Policy.js';
import { canInterrupt, deliveryOpen } from './CategoryPolicy.js';
import type { Candidate, InsightSettings, Preferences, Scope } from './Insight.js';
import { quiet, isBriefingSlot } from './Timing.js';
import { routineAllowance, type Capacity } from './reliability/Forecast.js';
import { prefersBriefing, type Continuity } from './continuity/Continuity.js';

export type Interruptions = {
  count: number;
  ordinaryCount?: number;
  last: number | null;
  briefed: boolean;
  reserved: Set<string>;
  forecast?: Capacity;
};
interface Entry {
  candidate: Candidate;
  reviewed?: boolean;
  plannedStart?: number;
  waitForBriefing?: boolean;
  row: {
    alert?: Alert;
    id: string;
    state: string;
    seen: boolean;
    notified: number | null;
    snooze: number | null;
  };
}

const labels = {
  off: 'Insights is turned off.',
  paused: 'Checks are paused.',
  shadow: 'Preview only is on. Checks continue privately.',
  focus: 'You paused interruptions for a focus period.',
  busy: 'Waiting for an active call, meeting or busy device to clear.',
  unknown: 'Waiting until your availability can be verified.',
  access: 'No sources are selected.',
  private: 'Project and assistant updates stay in their own inbox.',
  operator: 'Alerts are paused by the server.',
  channel: 'No available alert channel is enabled.',
  budget: 'The interruption limit has been reached.',
  cooldown: 'An interruption was reserved in the past hour.',
  quiet: 'Quiet hours are in effect.',
  empty: 'No current items qualify for an alert.',
  acknowledged: 'Already acknowledged on a device',
  protected: 'Protected until the last 30 minutes before the deadline',
  reserved: 'Remaining capacity is reserved for urgent and critical alerts',
  forecast: 'Saving alert capacity for an upcoming deadline.',
  planned: 'Waiting until the estimated time to start this commitment.',
  topicBriefing: 'You chose to receive these updates in your briefing.',
  snoozed: 'Snoozed until later',
  muted: 'Category muted',
  read: 'Already read',
  reviewed: 'Already reviewed on one of your devices',
  sent: 'Already offered or reserved',
  imported: 'Earlier commitments stay in the inbox',
  suggestion: 'Suggestions stay in the inbox',
  category: 'Category limited to the inbox by the server',
  timing: 'Waiting for a briefing or an eligible time',
  voice: 'Voice requires an eligible active call and a time-sensitive commitment',
  briefing: 'Today’s briefing has already been reserved',
  unavailable: 'GAIA could not check existing reminders and Watchers',
  covered: 'Already covered by a scheduled reminder or Watcher',
};
type Code = keyof typeof labels;

export function holdForBriefing(
  config: InsightSettings,
  p: Preferences,
  continuity: Continuity | undefined,
  entry: Entry,
  briefing: boolean,
  plannedStart?: number,
) {
  if (
    briefing ||
    plannedStart !== undefined ||
    !p.briefingTime ||
    !p.personalize ||
    config.personalizationEnabled === false
  )
    return false;
  if (entry.row.alert?.protected || pressing(priority(p, entry.candidate, entry.row.alert))) return false;
  return prefersBriefing(continuity, entry.candidate);
}

export function allowsNotification(c: Candidate, p: Preferences, briefing: boolean) {
  return (
    !c.covered &&
    !c.historical &&
    c.classification !== 'suggestion' &&
    (briefing ||
      (c.planStart === undefined && p.level !== 'minimal' && (c.urgent || p.level === 'proactive')))
  );
}
export function allowsSpeech(c: Candidate, p: Preferences) {
  return (
    p.level !== 'minimal' &&
    c.kind === 'commitment' &&
    c.urgent &&
    !c.covered &&
    !c.historical &&
    c.classification !== 'suggestion'
  );
}
function deployment(c: InsightSettings, p: Preferences, s: Scope): Code | undefined {
  if (!c.enabled || !p.enabled) return 'off';
  if (p.paused) return 'paused';
  if (c.shadow || p.shadow) return 'shadow';
  if (!projectAllowed(p, s)) return 'private';
  if (!p.sources.length) return 'access';
  if (!deliveryOpen(c)) return 'operator';
}
function channel(c: InsightSettings, p: Preferences) {
  return (p.toast || p.push) && c.notificationsEnabled !== false;
}
function policy(c: InsightSettings, p: Preferences, log: Interruptions, now: number) {
  const reasons: Code[] = [];
  if (!channel(c, p) && !(p.voice && c.voiceEnabled !== false && canInterrupt(c, 'commitment')))
    reasons.push('channel');
  if (quiet(p, now)) reasons.push('quiet');
  if (log.count >= Math.min(p.dailyLimit, c.dailyNotificationLimit)) reasons.push('budget');
  if (log.last !== null && now - log.last < 3600000) reasons.push('cooldown');
  return reasons;
}

function withheld(
  c: InsightSettings,
  p: Preferences,
  entry: Entry,
  log: Interruptions,
  now: number,
): Code | undefined {
  const { candidate: item, row } = entry;
  if (row.state === 'snoozed' && (row.snooze ?? 0) > now) return 'snoozed';
  if (row.alert?.acknowledged) return 'acknowledged';
  if (row.alert?.protected && !item.urgent) return 'protected';
  const critical = priority(p, item, row.alert) === 'critical';
  const due = critical && timed(item) && item.urgent && !row.alert?.urgentAlerted;
  const r = p.reliability;
  const attempts = row.alert?.attempts ?? 0;
  const again =
    critical &&
    r?.retryLimit &&
    attempts &&
    attempts <= r.retryLimit &&
    row.notified !== null &&
    now - row.notified >= r.retryMinutes * 60000;
  if (!due && !again) {
    if (row.notified !== null || (log.reserved.has('alert:' + row.id) && !isBriefingSlot(p, now)))
      return 'sent';
    if (row.seen) return 'read';
    if (entry.reviewed) return 'reviewed';
  }
  if (item.historical) return 'imported';
  if (item.classification === 'suggestion') return 'suggestion';
  if (item.covered === 'unknown') return 'unavailable';
  if (item.covered) return 'covered';
  const limit = Math.min(p.dailyLimit, c.dailyNotificationLimit);
  if (
    !pressing(priority(p, item, row.alert)) &&
    r?.reserve &&
    (log.ordinaryCount ?? log.count) >= limit - r.reserve &&
    log.count < limit
  )
    return 'reserved';
  return timingReason(c, p, entry, log, now, critical);
}
function timingReason(
  c: InsightSettings,
  p: Preferences,
  entry: Entry,
  log: Interruptions,
  now: number,
  critical: boolean,
): Code | undefined {
  const item = entry.candidate;
  if (!canInterrupt(c, item.kind)) return 'category';
  if (!channel(c, p)) return p.voice && c.voiceEnabled !== false ? 'voice' : undefined;
  const briefing = isBriefingSlot(p, now);
  if (critical && p.level !== 'minimal') return;
  if (entry.plannedStart !== undefined) return entry.plannedStart > now ? 'planned' : undefined;
  if (entry.waitForBriefing) return 'topicBriefing';
  if (briefing && log.briefed) return 'briefing';
  if (!allowsNotification(item, p, briefing)) return 'timing';
  const limit = Math.min(p.dailyLimit, c.dailyNotificationLimit);
  if (log.forecast && !item.urgent && log.count < limit) {
    const budget = routineAllowance(limit, log.forecast, now, p.reliability?.reserve);
    if (log.count >= budget.limit || (log.ordinaryCount ?? log.count) >= budget.routineLimit)
      return 'forecast';
  }
}

function exception(code: Code, p: Preferences, entry: Entry) {
  const level = priority(p, entry.candidate, entry.row.alert);
  if (code === 'cooldown') return pressing(level) && p.reliability?.bypassCooldown;
  if (code === 'busy') return (level === 'important' || pressing(level)) && p.reliability?.allowBusy;
  if (code === 'quiet') return level === 'critical' && p.reliability?.criticalQuiet;
  return false;
}

export function explain(
  c: InsightSettings,
  p: Preferences,
  s: Scope,
  entries: Entry[],
  allowed: Set<string>,
  log: Interruptions,
  now: number,
  hold?: 'focus' | 'busy' | 'unknown',
) {
  const counts = new Map<Code, number>();
  const blocked = deployment(c, p, s);
  const global = blocked ? [blocked] : policy(c, p, log, now);
  if (!blocked && hold) global.push(hold);
  if (!entries.length || blocked) for (const reason of global) counts.set(reason, 0);
  let eligible = 0;
  for (const entry of blocked ? [] : entries) {
    if (!['active', 'snoozed'].includes(entry.row.state)) continue;
    const applicable = global.filter((code) => !exception(code, p, entry));
    for (const code of applicable) if (!counts.has(code)) counts.set(code, 0);
    const reason = withheld(c, p, entry, log, now) ?? (allowed.has(entry.row.id) ? undefined : 'muted');
    if (reason) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    else if (!applicable.length) eligible++;
  }
  if (counts.size + eligible === 0) counts.set('empty', 0);
  const reasons = Array.from(counts, ([code, count]) => ({ code, label: labels[code], count }));
  return { reasons, eligible };
}
