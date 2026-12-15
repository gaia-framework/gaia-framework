import type { NotificationAction } from '../../services/NotificationService';

/** The server authorizes the item on open. A briefing or unknown target goes to the private inbox. */
export function insightNotificationPath(action?: NotificationAction | null): string | undefined {
  if (action?.type !== 'open_insight') return undefined;

  return action.targetId && /^[A-Za-z0-9_-]{1,160}$/.test(action.targetId)
    ? '/insights/' + action.targetId
    : '/insights';
}
