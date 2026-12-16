import { v5 as uuid } from 'uuid';
import { atChangeLimit, type Assignment } from '../../domain/Assignment.js';
import type { RecordState } from './Repository.js';

export function noticeId(userId: string, a: Assignment) {
  if (a.status === 'review' && (a.reminderGrant || a.releaseGrant)) return;
  if (a.events[0]?.at === a.acknowledgedAt && a.acknowledgedAt) return;
  if (
    a.events[0]?.message.startsWith('Your feedback:') ||
    (a.status === 'completed' && !a.auditWarning && (a.audits?.length || a.auditEnabled))
  )
    return;
  if (
    !['review', 'uncertain', 'completed', 'failed', 'waiting'].includes(a.status) &&
    !(a.status === 'paused' && (a.changeBlocked || atChangeLimit(a)))
  )
    return;
  // Review checks can refresh the assignment many times without a new decision.
  // Use the transition itself, not the revision or the capped event-list length.
  return uuid(
    JSON.stringify(['gaia/assignment/v1', userId, a.id, a.status, a.events[0]?.at, a.events[0]?.message]),
    uuid.URL,
  );
}
export function enabled(data: RecordState, a: Assignment) {
  const at = a.events[0]?.at ?? a.updatedAt;
  return (
    data.alerts !== 'inbox' &&
    !!data.alertsSince &&
    at >= data.alertsSince &&
    (!data.since || at >= data.since) &&
    (data.alerts === 'all' || a.status !== 'completed' || !!a.auditWarning)
  );
}
