import type { Notification } from '../../../domain/models/Notification.js';

function conversationUrl(targetId: string, data: NonNullable<Notification['action']>['data']): string {
  const search = new URLSearchParams();
  for (const field of ['runId', 'approvalRequestId']) {
    const value = data?.[field];
    if (typeof value === 'string' && value.length > 0) {
      search.set(field, value);
    }
  }

  const path = '/conversations/' + encodeURIComponent(targetId);
  return search.size ? path + '?' + search.toString() : path;
}

// Never forward evidence, provider URLs or caller-provided text to a lock screen.
function insightTarget(action: Notification['action']): string {
  const id = action?.type === 'open_insight' ? action.targetId : undefined;
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id) ? '/insights/' + id : '/insights';
}

export function isIndependentAlert(type: string): boolean {
  return type === 'watcher.match' || type === 'insight.available';
}

const resolveNotificationUrl = (notification: Notification): string | null => {
  const action = notification.action;

  if (notification.type === 'insight.available') return insightTarget(action);

  if (!action) {
    return null;
  }

  if (action.type === 'open_conversation' && action.targetId) {
    return conversationUrl(action.targetId, action.data);
  }

  if (action.type === 'open_workflow_run' && action.targetId) {
    return '/workflow-executions/' + encodeURIComponent(action.targetId);
  }

  if (action.type === 'open_account_recovery') {
    return action.href || '/recover-account';
  }

  if (action.type === 'open_settings') {
    if (action.href?.includes('#')) {
      return action.href;
    }

    const tab = typeof action.data?.tab === 'string' ? action.data.tab : action.targetId;
    return `/#settings/${tab ?? 'profile'}`;
  }

  if (action.href) {
    return action.href;
  }

  return null;
};

export const buildNotificationPushPayload = (notification: Notification) => ({
  title: notification.type === 'insight.available' ? 'GAIA Insights' : notification.title,
  body: notification.type === 'insight.available' ? 'An update is ready to review.' : notification.body || notification.preview,
  icon: '/logo192.png',
  badge: '/favicon.png',
  data: {
    notificationId: notification.id,
    notificationType: notification.type,
    url: resolveNotificationUrl(notification),
  },
});
