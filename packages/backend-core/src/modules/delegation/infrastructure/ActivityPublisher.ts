import { randomUUID } from 'node:crypto';
import { v5 as uuid } from 'uuid';
import { atChangeLimit, type Assignment } from '../domain/Assignment.js';
import type { UserEventDispatcher } from '../../../core/domain/services/user-events/UserEventDispatcher.js';
import type { NotificationAppService } from '../../notifications/application/services/notifications/NotificationAppService.js';

type Events = Pick<UserEventDispatcher, 'dispatch'>;
type Inbox = Pick<NotificationAppService, 'createNotificationOnce'>;

async function refresh(events: Events, userId: string, a: Assignment) {
  const now = new Date();
  await events.dispatch(
    {
      userId,
      id: randomUUID(),
      family: 'insight',
      type: 'activity.changed',
      aggregateType: 'delegation',
      aggregateId: a.id,
      payloadVersion: 1,
      payload: { reason: 'items' },
      createdAt: now,
      occurredAt: now,
    },
    { awaitDelivery: true },
  );
}

async function notify(inbox: Inbox, userId: string, a: Assignment) {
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
  const id = uuid(
    JSON.stringify(['gaia/assignment/v1', userId, a.id, a.status, a.events[0]?.at, a.events[0]?.message]),
    uuid.URL,
  );
  await inbox.createNotificationOnce(
    id,
    {
      userId,
      type: 'activity.updated',
      title: 'GAIA Activity',
      preview:
        a.status === 'completed' && !a.auditWarning
          ? 'An assignment is complete.'
          : 'An assignment needs your attention.',
      action: {
        type: 'open_activity',
        href: '/activity/' + a.id,
        targetId: a.id,
        label: 'Review activity',
        data: { assignmentId: a.id },
      },
    },
    async () => false,
  );
}

// A realtime outage must not prevent the owner from finding an inbox entry.
// A retry can repeat a refresh hint, but uses the original inbox identifier.
export async function publishActivity(events: Events, inbox: Inbox, userId: string, a: Assignment) {
  const delivered = await Promise.allSettled([refresh(events, userId, a), notify(inbox, userId, a)]);
  if (delivered.some((r) => r.status === 'rejected')) throw new Error('Activity delivery incomplete.');
}
