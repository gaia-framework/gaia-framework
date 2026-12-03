export type SharedNotificationPriority = "low" | "normal" | "high" | "urgent";

export interface SharedNotificationAction {
  type: string;
  targetId?: string | null;
  href?: string | null;
  label?: string | null;
  data?: Record<string, unknown> | null;
}

export interface CreateSharedNotificationInput {
  userId: string;
  type: string;
  title: string;
  preview: string;
  body?: string | null;
  priority?: SharedNotificationPriority;
  action?: SharedNotificationAction | null;
  sourceType?: string | null;
  sourceId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface SharedNotificationSummary {
  id: string;
  userId: string;
  type: string;
  title: string;
  preview: string;
  body?: string | null;
  read: boolean;
  archived: boolean;
  priority: SharedNotificationPriority;
  action?: SharedNotificationAction | null;
  sourceType?: string | null;
  sourceId?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
  readAt?: Date | null;
  archivedAt?: Date | null;
}

export interface NotificationAppService {
  createNotification(input: CreateSharedNotificationInput): Promise<SharedNotificationSummary>;
}