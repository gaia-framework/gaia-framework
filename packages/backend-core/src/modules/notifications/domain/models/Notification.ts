import type { NotificationAction, NotificationPriority, NotificationSummary } from "../../../../core/domain/models/events/UserEvent.js";

export type Notification = NotificationSummary;

export interface CreateNotificationInput {
  userId: string;
  type: string;
  title: string;
  preview: string;
  body?: string | null;
  priority?: NotificationPriority;
  action?: NotificationAction | null;
  sourceType?: string | null;
  sourceId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface UpdateNotificationInput {
  title?: string;
  preview?: string;
  body?: string | null;
  priority?: NotificationPriority;
  action?: NotificationAction | null;
  sourceType?: string | null;
  sourceId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface ListNotificationsOptions {
  includeArchived?: boolean;
  limit?: number;
}

export interface ListNotificationsResult {
  notifications: Notification[];
  unreadCount: number;
}

export interface MarkAllNotificationsReadResult {
  updatedCount: number;
  unreadCount: number;
  updatedAt: Date;
}

export const NOTIFICATION_PUSH_PROVIDERS = ['web_push', 'apns', 'windows_push', 'fcm'] as const;
export type NotificationPushProvider = (typeof NOTIFICATION_PUSH_PROVIDERS)[number];

export const NOTIFICATION_PUSH_DEVICE_TYPES = ['browser', 'desktop', 'ios', 'android'] as const;
export type NotificationPushDeviceType = (typeof NOTIFICATION_PUSH_DEVICE_TYPES)[number];

export type NotificationPushEndpointStatus = 'active' | 'disabled';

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
  status: NotificationPushEndpointStatus;
  failureCount: number;
  createdAt: Date;
  updatedAt: Date;
  lastSeenAt: Date;
  lastDeliveredAt?: Date | null;
  lastFailureAt?: Date | null;
  lastFailureReason?: string | null;
}

export interface RegisterNotificationPushEndpointInput {
  userId: string;
  provider: NotificationPushProvider;
  deviceType: NotificationPushDeviceType;
  deviceId: string;
  address: string;
  subscription: Record<string, unknown>;
  userAgent?: string | null;
  metadata?: Record<string, unknown> | null;
}

type DirectApnsConfig =
  | { enabled: false }
  | { enabled: true; teamId: string; bundleId: string; environment: 'sandbox' | 'production' };

export interface NotificationPushConfig {
  supportedProviders: NotificationPushProvider[];
  webPush: {
    enabled: boolean;
    publicKey?: string | null;
    serviceWorkerPath: string;
  };
  apns: DirectApnsConfig;
  windows: {
    enabled: boolean;
    defaultNotificationType: 'toast' | 'raw';
  };
  fcm: {
    enabled: boolean;
  };
}

export interface PushDeliveryResult {
  outcome: 'delivered' | 'temporary_failure' | 'permanent_failure' | 'skipped';
  reason?: string;
}

/** The watcher delivery lease resumes the pending channel after a restart. */
export type CreationDeliveryStage = "event" | "push";

export interface NotificationCreationReceipt {
  notification: Notification;
  pending: CreationDeliveryStage | null;
}
