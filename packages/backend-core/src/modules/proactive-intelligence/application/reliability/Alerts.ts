import type { Account, Item } from '../Ports.js';
import type { Match } from '../Selection.js';
import { iso, type Preferences } from '../../domain/Insight.js';
import {
  outcomes,
  priority,
  pressing,
  projectAllowed,
  timed,
  type Alert,
  type AlertEvent,
} from '../../domain/reliability/Policy.js';
import { quiet } from '../../domain/Timing.js';
import { allowsNotification } from '../../domain/Interruption.js';
import type { Reaction } from './Contract.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

export type PushStage = 'accepted' | 'failed' | 'unavailable' | 'suppressed';
export interface Receipt {
  id?: string;
  push?: PushStage;
  urgent: boolean;
  voice?: boolean;
  grouped?: boolean;
}
export interface Dispatch {
  gap: number;
  limit: number;
  routineLimit?: number;
  key: string;
  repeat: boolean;
  overrideRead: boolean;
}
export interface AlertStore {
  respond(
    account: Account,
    item: Item,
    candidate: Match['candidate'],
    input: Reaction,
    now: number,
  ): Promise<boolean>;
  reminder(account: Account, item: Item, task: NonNullable<Alert['task']>, claim: boolean): Promise<boolean>;
}
export function isProtectedDeadline(m: Match, p: Preferences) {
  return priority(p, m.candidate, m.row.alert) === 'critical' && timed(m.candidate) && m.candidate.urgent;
}
export function allowRetry(m: Match, p: Preferences, now: number) {
  const r = p.reliability;
  const { alert: s, notified } = m.row;
  if (!r?.retryLimit || !notified || !s?.attempts || s.acknowledged || s.attempts > r.retryLimit)
    return false;
  return priority(p, m.candidate, s) === 'critical' && now - notified >= r.retryMinutes * 60000;
}
export function reasonToHold(a: Account, m: Match, now: number, hold?: 'busy' | 'focus' | 'unknown') {
  const p = a.settings,
    r = p.reliability;
  const level = priority(p, m.candidate, m.row.alert);
  if (quiet(p, now) && !(r?.criticalQuiet && level === 'critical')) return 'quiet';
  if (hold === 'busy' && r?.allowBusy && (pressing(level) || level === 'important')) return;
  return hold;
}
export function dispatchPlan(a: Account, m: Match, now: number, limit: number): Dispatch {
  const p = a.settings,
    r = p.reliability,
    { row, candidate } = m;
  const level = priority(p, candidate, row.alert);
  const high = pressing(level);
  const repeat = allowRetry(m, p, now);
  const overrideRead = isProtectedDeadline(m, a.settings) || repeat;
  const firstDue = isProtectedDeadline(m, a.settings) && !row.alert?.urgentAlerted;
  const scope = firstDue
    ? ':due:' + row.expires
    : repeat
      ? ':follow:' + row.expires + ':' + row.alert?.attempts
      : timed(candidate)
        ? ':deadline:' + row.expires
        : '';
  return {
    gap: high && r?.bypassCooldown ? 0 : 3600000,
    limit,
    routineLimit: high ? undefined : Math.max(0, limit - (r?.reserve ?? 0)),
    key: 'alert:' + row.id + scope,
    repeat: repeat || firstDue,
    overrideRead,
  };
}
export function available(a: Account, m: Match, now: number, briefing: boolean, plannedStart?: number) {
  const { row, candidate: c } = m;
  if (
    !projectAllowed(a.settings, c) ||
    row.alert?.acknowledged ||
    c.covered ||
    c.historical ||
    c.classification === 'suggestion'
  )
    return false;
  const critical = priority(a.settings, c, row.alert) === 'critical';
  const protectedDue = isProtectedDeadline(m, a.settings);
  if (row.alert?.protected && !c.urgent) return false;
  if (plannedStart !== undefined && plannedStart > now) return false;
  if (
    !allowsNotification(c, a.settings, briefing) &&
    !((critical || plannedStart !== undefined) && a.settings.level !== 'minimal')
  )
    return false;
  const retry = allowRetry(m, a.settings, now);
  if (row.notified && !retry && !(protectedDue && !row.alert?.urgentAlerted)) return false;
  return (
    protectedDue || retry || (!row.seen && (!a.continuity?.smartCatchUp || row.reviewedDigest !== row.digest))
  );
}
export function event(s: Alert, stage: string, detail: string, now: number): Alert {
  const entry: AlertEvent = { stage, at: iso(now), detail };
  return { ...s, events: [...(s.events ?? []), entry].slice(-20) };
}
const stages: Record<PushStage, string> = {
  accepted: 'A push provider accepted the notification. Device delivery is unconfirmed.',
  failed: 'A push provider reported a failure.',
  unavailable: 'No active endpoint was available.',
  suppressed: 'Push was withheld by policy or device availability.',
};
export function sent(state: Alert, receipt: Receipt, now: number): Alert {
  const s = event(
    {
      ...state,
      notificationId: receipt.id,
      receivedAt: receipt.id && receipt.id === state.notificationId ? state.receivedAt : undefined,
      attempts: (state.attempts ?? 0) + 1,
      deliveredAt: now,
      urgentAlerted: receipt.urgent || state.urgentAlerted,
    },
    receipt.voice ? 'voice_offered' : 'created',
    receipt.voice
      ? 'Offered in an eligible call.'
      : receipt.grouped
        ? 'Included in a grouped notification.'
        : 'In-app notification created.',
    now,
  );
  return receipt.push ? event(s, receipt.push, stages[receipt.push], now) : s;
}
function canProtect(a: Account, m: Match) {
  return (
    projectAllowed(a.settings, m.candidate) &&
    !m.row.alert?.acknowledged &&
    timed(m.candidate) &&
    m.row.state === 'active' &&
    !m.candidate.covered
  );
}
export function validateResponse(a: Account, m: Match, input: Reaction) {
  const { action } = input;
  if (m.row.state !== 'active' || m.candidate.historical)
    throw new AppError(409, 'Review an active insight.');
  if (action === 'protect' && !canProtect(a, m))
    throw new AppError(409, 'A confirmed uncovered deadline is required.');
  if (action === 'received' && m.row.alert?.notificationId !== input.notificationId)
    throw new AppError(409, 'Notification changed.');
  if (
    !['received', 'protect', 'unprotect', 'acknowledge', 'clear_outcome'].includes(action) &&
    !a.settings.reliability?.learnOutcomes
  )
    throw new AppError(403, 'Enable outcome learning before sending feedback.');
}
export function reacted(s: Alert, cmd: Reaction, now: number): Alert {
  switch (cmd.action) {
    case 'acknowledge':
      return event({ ...s, acknowledged: true }, 'acknowledged', 'Acknowledged across devices.', now);
    case 'received':
      return event(
        { ...s, receivedAt: now },
        'received',
        'A signed-in client reported receiving this notification.',
        now,
      );
    case 'protect':
      return event(
        { ...s, protected: true, acknowledged: false },
        'protected',
        'Deadline protection enabled. Delivery limits still apply.',
        now,
      );
    case 'unprotect':
      return event({ ...s, protected: false }, 'unprotected', 'Deadline protection removed.', now);
    default:
      return s;
  }
}
export function describe(a: Account, m: Match, now: number) {
  const { row, candidate: c } = m,
    s = row.alert ?? {};
  if (c.historical) return { priority: priority(a.settings, c, s) };
  const events: AlertEvent[] = [
    { stage: 'detected', detail: 'Added to Insights.', at: iso(row.createdAt) },
    {
      stage: 'verified',
      detail: 'Source checked. Evidence level: ' + c.classification + '.',
      at: c.verifiedAt,
    },
    ...(s.events ?? []),
  ];
  if (c.reservedTask?.status === 'completed')
    events.push({
      stage: 'completed',
      detail: 'The scheduled task completed in the original chat.',
      at: iso(c.reservedTask.at),
    });
  else if (c.reservedTask && s.task?.stage !== 'scheduled')
    events.push({
      stage: 'scheduled',
      detail: 'Confirmed an existing reminder for ' + iso(c.reservedTask.at) + '.',
      at: iso(row.updatedAt),
    });
  if (row.state === 'resolved')
    events.push({ stage: 'resolved', detail: 'Marked resolved.', at: iso(row.updatedAt) });
  const stage =
    s.acknowledged && row.state === 'active'
      ? 'acknowledged'
      : s.receivedAt && row.state === 'active'
        ? 'received'
        : events.at(-1)!.stage;
  return {
    priority: priority(a.settings, c, s),
    delivery: {
      stage,
      attempts: s.attempts ?? 0,
      notificationId: s.notificationId,
      acknowledged: !!s.acknowledged,
      protected: !!s.protected,
      canProtect: canProtect(a, m),
      outcome: a.settings.reliability?.learnOutcomes
        ? outcomes.find((o) =>
            a.signals?.some((sig) => sig.id === row.id && sig.reason === 'outcome_' + o && sig.expires > now),
          )
        : undefined,
      events,
    },
  };
}
