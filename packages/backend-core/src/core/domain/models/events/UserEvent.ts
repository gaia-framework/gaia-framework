export type UserConversationEventReason =
  | "created"
  | "updated"
  | "activity"
  | "read_state"
  | "deleted";

export type NotificationPriority = "low" | "normal" | "high" | "urgent";

export interface NotificationAction {
  type: string;
  targetId?: string | null;
  href?: string | null;
  label?: string | null;
  data?: Record<string, unknown> | null;
}

export interface NotificationSummary {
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
  createdAt: Date;
  updatedAt: Date;
  readAt?: Date | null;
  archivedAt?: Date | null;
}

export type UserEventType =
  | "activity.changed"
  | "insight.changed"
  | "project.updated"
  | "conversation.metadata.updated"
  | "conversation.deleted"
  | "notification.created"
  | "notification.updated"
  | "notification.all_read"
  | "notification.read"
  | "notification.unread"
  | "notification.archived"
  | "notification.deleted";

export type UserEventFamily = "conversation" | "notification" | "insight";

export interface UserConversationEventOrigin {
  originatorUserId?: string | null;
  clientMutationId?: string | null;
}

export interface UserConversationSummaryProjection {
  id: string;
  title: string;
  createdAt?: Date;
  lastActivityAt?: Date;
  lastActivityType?: string;
  pinnedAt?: string | null;
  pinRevision?: number;
  messagePagingSupported?: boolean;
  summaryVersion?: number | null;
  lastReadMessageSequence?: number | null;
  latestMessageSequence?: number | null;
  hasUnread?: boolean;
  userId: string;
  model: string;
  settings?: unknown;
  assistantId?: string;
  projectId?: string | null;
  tools?: unknown[] | null;
  source?: string;
  sourceConversationId?: string;
}

export interface UserConversationMetadataUpdatedPayload {
  conversationId: string;
  reason: Exclude<UserConversationEventReason, "deleted">;
  summary?: UserConversationSummaryProjection;
  origin?: UserConversationEventOrigin;
}

export interface UserConversationDeletedPayload {
  conversationId: string;
  reason: "deleted";
  origin?: UserConversationEventOrigin;
}

export interface NotificationCreatedPayload {
  notification: NotificationSummary;
}

export interface NotificationUpdatedPayload {
  notificationId: string;
  notification: NotificationSummary;
}

export interface NotificationAllReadPayload {
  updatedCount: number;
  unreadCount: number;
  updatedAt: Date;
}

export interface NotificationReadPayload {
  notificationId: string;
  read: true;
  updatedAt: Date;
}

export interface NotificationUnreadPayload {
  notificationId: string;
  read: false;
  updatedAt: Date;
}

export interface NotificationArchivedPayload {
  notificationId: string;
  archived: true;
  updatedAt: Date;
}

export interface NotificationDeletedPayload {
  notificationId: string;
  deleted: true;
  updatedAt: Date;
}

export type UserEventPayload =
  | { reason: "items" | "preferences" | "review" | "withdrawal" }
  | { projectId: string }
  | UserConversationMetadataUpdatedPayload
  | UserConversationDeletedPayload
  | NotificationCreatedPayload
  | NotificationUpdatedPayload
  | NotificationAllReadPayload
  | NotificationReadPayload
  | NotificationUnreadPayload
  | NotificationArchivedPayload
  | NotificationDeletedPayload;

export interface UserEvent {
  id: string;
  userId: string;
  sequence: number;
  family: UserEventFamily;
  type: UserEventType;
  aggregateType: string;
  aggregateId: string;
  payloadVersion: number;
  payload: UserEventPayload;
  occurredAt: Date;
  createdAt: Date;
}
