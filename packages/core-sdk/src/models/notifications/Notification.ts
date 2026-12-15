import type { HydrationContinuation, NotificationAction, NotificationPriority } from '../users';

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
  createdAt: string;
  updatedAt: string;
}

export interface UpdateNotificationPreferencesRequest {
  categories: Partial<Record<NotificationPreferenceCategory, Partial<NotificationChannelPreference>>>;
}

export const NOTIFICATION_PUSH_PROVIDERS = ['web_push', 'apns', 'windows_push', 'fcm'] as const;
export type NotificationPushProvider = (typeof NOTIFICATION_PUSH_PROVIDERS)[number];

export const NOTIFICATION_PUSH_DEVICE_TYPES = ['browser', 'desktop', 'ios', 'android'] as const;
export type NotificationPushDeviceType = (typeof NOTIFICATION_PUSH_DEVICE_TYPES)[number];

export interface NotificationPushEndpoint {
  id: string;
  userId: string;
  provider: NotificationPushProvider;
  deviceType: NotificationPushDeviceType;
  deviceId: string;
  address: string;
  subscription: Record<string, unknown>;
  userAgent?: string | null;
  metadata?: Record<string, unknown> | null;
  status: 'active' | 'disabled';
  failureCount: number;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  lastDeliveredAt?: string | null;
  lastFailureAt?: string | null;
  lastFailureReason?: string | null;
}

export interface RegisterNotificationPushEndpointRequest {
  provider: NotificationPushProvider;
  deviceType: NotificationPushDeviceType;
  deviceId: string;
  address: string;
  subscription: Record<string, unknown>;
  userAgent?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface NotificationPushConfig {
  supportedProviders: NotificationPushProvider[];
  webPush: {
    enabled: boolean;
    publicKey?: string | null;
    serviceWorkerPath: string;
  };
  apns: {
    enabled: boolean;
    teamId?: string;
    bundleId?: string;
    environment?: 'sandbox' | 'production';
  };
  windows: {
    enabled: boolean;
    defaultNotificationType: 'toast' | 'raw';
  };
  fcm: {
    enabled: boolean;
  };
}

export interface Notification {
  id: string;
  userId: string;
  type: string;
  title: string;
  preview: string;
  body?: string | null;
  read: boolean;
  archived: boolean;
  priority: NotificationPriority;
  action?: NotificationAction | null;
  sourceType?: string | null;
  sourceId?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  readAt?: string | null;
  archivedAt?: string | null;
}

export interface CreateNotificationRequest {
  type: string;
  title: string;
  preview: string;
  body?: string;
  priority?: NotificationPriority;
  action?: NotificationAction | null;
  sourceType?: string | null;
  sourceId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface ListNotificationsRequest {
  limit?: number;
  includeArchived?: boolean;
}

export interface ListNotificationsResponse {
  notifications: Notification[];
  unreadCount: number;
  continuation: HydrationContinuation;
}

export interface MarkAllNotificationsReadResponse {
  updatedCount: number;
  unreadCount: number;
  updatedAt: string;
}
