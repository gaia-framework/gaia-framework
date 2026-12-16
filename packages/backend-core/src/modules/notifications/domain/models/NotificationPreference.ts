export const NOTIFICATION_PREFERENCE_CATEGORIES = [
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
] as const;

export type NotificationPreferenceCategory = (typeof NOTIFICATION_PREFERENCE_CATEGORIES)[number];

export interface NotificationChannelPreference {
  toast: boolean;
  push: boolean;
}

export type NotificationCategoryPreferences = Record<NotificationPreferenceCategory, NotificationChannelPreference>;

export interface NotificationPreferences {
  userId: string;
  categories: NotificationCategoryPreferences;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpdateNotificationPreferencesInput {
  categories: Partial<Record<NotificationPreferenceCategory, Partial<NotificationChannelPreference>>>;
}

export const createDefaultNotificationCategoryPreferences = (): NotificationCategoryPreferences => ({
  scheduled_tasks: { toast: false, push: false },
  security: { toast: false, push: false },
  account_recovery: { toast: false, push: false },
  integrations: { toast: false, push: false },
  conversation_responses: { toast: false, push: false },
  tool_approvals: { toast: false, push: false },
  device_rules: { toast: true, push: false },
  insights: { toast: false, push: false },
  watchers: { toast: true, push: false },
  workflows: { toast: true, push: false },
});

export const createDefaultNotificationPreferences = (userId: string, at = new Date()): NotificationPreferences => ({
  userId,
  categories: createDefaultNotificationCategoryPreferences(),
  createdAt: at,
  updatedAt: at,
});

export const mergeNotificationPreferenceCategories = (
  base: NotificationCategoryPreferences,
  updates: Partial<Record<NotificationPreferenceCategory, Partial<NotificationChannelPreference>>>,
): NotificationCategoryPreferences => {
  const merged = { ...base } as NotificationCategoryPreferences;

  for (const category of NOTIFICATION_PREFERENCE_CATEGORIES) {
    const update = updates[category];
    if (!update) {
      continue;
    }

    merged[category] = {
      ...merged[category],
      ...update,
    };
  }

  return merged;
};

export const resolveNotificationPreferenceCategory = (notificationType: string): NotificationPreferenceCategory | null => {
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

  if (notificationType === 'insight.available' || notificationType === 'activity.updated') {
    return 'insights';
  }
  if (notificationType === 'watcher.match') {
    return 'watchers';
  }

  return null;
};
