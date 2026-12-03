import type { Notification } from '../../../domain/models/Notification.js';

const resolveNotificationUrl = (notification: Notification): string | null => {
  const action = notification.action;

  if (!action) {
    return null;
  }

  if (action.type === 'open_conversation' && action.targetId) {
    const runId = typeof action.data?.runId === 'string' ? action.data.runId : null;
    const approvalRequestId = typeof action.data?.approvalRequestId === 'string' ? action.data.approvalRequestId : null;
    const searchParams = new URLSearchParams();

    if (runId) {
      searchParams.set('runId', runId);
    }

    if (approvalRequestId) {
      searchParams.set('approvalRequestId', approvalRequestId);
    }

    const query = searchParams.toString();
    return `/conversations/${encodeURIComponent(action.targetId)}${query ? `?${query}` : ''}`;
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
  title: notification.title,
  body: notification.body || notification.preview,
  icon: '/logo192.png',
  badge: '/favicon.png',
  data: {
    notificationId: notification.id,
    notificationType: notification.type,
    url: resolveNotificationUrl(notification),
  },
});