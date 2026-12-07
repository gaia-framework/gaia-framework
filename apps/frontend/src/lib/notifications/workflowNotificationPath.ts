import type { NotificationAction } from '../../services/NotificationService';

export function workflowNotificationPath(action?: NotificationAction | null): string | undefined {
  if (action?.type === 'open_workflow_run' && action.targetId) {
    return '/workflow-executions/' + encodeURIComponent(action.targetId);
  }
}
