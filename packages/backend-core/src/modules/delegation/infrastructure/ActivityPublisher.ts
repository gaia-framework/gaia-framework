import { randomUUID } from 'node:crypto';
import { noticeId } from '../application/continuity/Notices.js';
import { type Assignment } from '../domain/Assignment.js';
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

type AlertPolicy = (key: string) => Promise<boolean>;
async function notify(inbox: Inbox, userId: string, a: Assignment, allow: AlertPolicy) {
  const id = noticeId(userId, a);
  if (!id) return;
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
    () => allow(id),
  );
}

// A realtime outage must not prevent the owner from finding an inbox entry.
// A retry can repeat a refresh hint, but uses the original inbox identifier.
export async function publishActivity(
  events: Events,
  inbox: Inbox,
  userId: string,
  a: Assignment,
  allow: AlertPolicy = async () => false,
) {
  const delivered = await Promise.allSettled([refresh(events, userId, a), notify(inbox, userId, a, allow)]);
  if (delivered.some((r) => r.status === 'rejected')) throw new Error('Activity delivery incomplete.');
}
