import type {
  NotificationPreferenceCategory,
  NotificationPreferences,
} from '../../services/NotificationService';

export const NOTIFICATION_PREFERENCE_CATEGORY_LABELS: Record<NotificationPreferenceCategory, string> = {
  scheduled_tasks: 'Scheduled tasks',
  security: 'Security',
  account_recovery: 'Account recovery',
  integrations: 'Integrations',
  conversation_responses: 'Conversation responses',
  tool_approvals: 'Tool approvals',
  device_rules: 'Device rules',
  insights: 'Insights',
  watchers: 'Watchers',
  workflows: 'Workflows',
};

export const NOTIFICATION_PREFERENCE_CATEGORY_DESCRIPTIONS: Record<NotificationPreferenceCategory, string> = {
  scheduled_tasks: 'Background runs, scheduled jobs, and other deferred work finishing or failing.',
  security: 'Password changes, passkeys, TOTP, and other security-sensitive account activity.',
  account_recovery: 'Account recovery requests, approvals, and access restoration outcomes.',
  integrations: 'Integration connect, disconnect, expiry, and reconnect-required events.',
  conversation_responses: 'Future long-running response completions that should surface outside the thread itself.',
  tool_approvals: 'Approval requests that need your decision before a conversation can continue.',
  device_rules: 'Connected-device event rules, such as motion or sensor alerts.',
  insights: 'Private briefings and time-sensitive suggestions you enabled.',
  watchers: 'Alerts when a watcher finds the change you asked about.',
  workflows: 'Messages sent by notification steps in your workflows.',
};

export const NOTIFICATION_PREFERENCE_CATEGORY_ORDER: NotificationPreferenceCategory[] = [
  'scheduled_tasks',
  'security',
  'account_recovery',
  'integrations',
  'conversation_responses',
  'tool_approvals',
  'device_rules',
  'insights',
  'watchers',
  'workflows',
];

export const getNotificationPreferenceCategory = (notificationType: string): NotificationPreferenceCategory | null => {
  if (notificationType.startsWith('scheduled_task.') || ['media.video_saved', 'media.video_failed', 'media.music_saved', 'media.music_failed'].includes(notificationType)) {
    return 'scheduled_tasks';
  }

  if (notificationType.startsWith('security.')) {
    return 'security';
  }

  if (notificationType.startsWith('account_access_recovery.')) {
    return 'account_recovery';
  }

  if (notificationType.startsWith('integration.')) {
    return 'integrations';
  }

  if (notificationType.startsWith('conversation_response.') || notificationType.startsWith('conversation_responses.')) {
    return 'conversation_responses';
  }

  if (notificationType.startsWith('tool_approval.')) {
    return 'tool_approvals';
  }

  if (notificationType.startsWith('connected_device.event_rule.')) {
    return 'device_rules';
  }

  if (notificationType === 'workflow.notification') {
    return 'workflows';
  }

  if (notificationType === 'insight.available') {
    return 'insights';
  }
  if (notificationType === 'watcher.match') {
    return 'watchers';
  }

  return null;
};

export const shouldDisplayNotificationToast = (
  preferences: NotificationPreferences,
  category: NotificationPreferenceCategory,
): boolean => {
  return preferences.categories[category]?.toast ?? false;
};
