import type { NotificationAction } from '../../services/NotificationService';

/** The server authorizes the item on open. A briefing or unknown target goes to the private inbox. */
export function insightNotificationPath(action?: NotificationAction | null): string | undefined {
  if (action?.type === 'open_activity') {
    const id = action.targetId;
    return id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? '/activity/' + id : '/activity';
  }
  if (action?.type !== 'open_insight') return undefined;

  return action.targetId && /^[A-Za-z0-9_-]{1,160}$/.test(action.targetId)
    ? '/insights/' + action.targetId
    : '/insights';
}
