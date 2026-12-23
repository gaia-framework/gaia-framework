export type UserConversationEventReason =
  | 'created'
  | 'updated'
  | 'activity'
  | 'read_state'
  | 'deleted';

export type NotificationPriority = 'low' | 'normal' | 'high' | 'urgent';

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
  createdAt: string;
  updatedAt: string;
  readAt?: string | null;
  archivedAt?: string | null;
}

export type UserEventType =
  | 'activity.changed'
  | 'insight.changed'
  | 'project.updated'
  | 'conversation.metadata.updated'
  | 'conversation.deleted'
  | 'notification.created'
  | 'notification.updated'
  | 'notification.all_read'
  | 'notification.read'
  | 'notification.unread'
  | 'notification.archived'
  | 'notification.deleted';

export type UserEventFamily = 'conversation' | 'notification' | 'insight';

export type UserEventCursors = Partial<Record<UserEventFamily, number>>;

export interface UserEventContinuation {
  cursor: number;
}

export interface HydrationContinuation {
  userEvents: UserEventContinuation;
}

export interface UserConversationEventOrigin {
  originatorUserId?: string | null;
  clientMutationId?: string | null;
}

export interface UserConversationSummaryProjection {
  id: string;
  title: string;
  createdAt?: string;
  lastActivityAt?: string;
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

export interface UserConversationMetadataUpdatedEventPayload {
  conversationId: string;
  reason: Exclude<UserConversationEventReason, 'deleted'>;
  summary?: UserConversationSummaryProjection;
  origin?: UserConversationEventOrigin;
}

export interface UserConversationDeletedEventPayload {
  conversationId: string;
  reason: 'deleted';
  origin?: UserConversationEventOrigin;
}

export interface NotificationCreatedEventPayload {
  notification: NotificationSummary;
}

export interface NotificationUpdatedEventPayload {
  notificationId: string;
  notification: NotificationSummary;
}

export interface NotificationAllReadEventPayload {
  updatedCount: number;
  unreadCount: number;
  updatedAt: string;
}

export interface NotificationReadEventPayload {
  notificationId: string;
  read: true;
  updatedAt: string;
}

export interface NotificationUnreadEventPayload {
  notificationId: string;
  read: false;
  updatedAt: string;
}

export interface NotificationArchivedEventPayload {
  notificationId: string;
  archived: true;
  updatedAt: string;
}

export interface NotificationDeletedEventPayload {
  notificationId: string;
  deleted: true;
  updatedAt: string;
}

export type UserEventPayload =
  | { reason: 'items' | 'preferences' | 'review' | 'withdrawal' }
  | { projectId: string }
  | UserConversationMetadataUpdatedEventPayload
  | UserConversationDeletedEventPayload
  | NotificationCreatedEventPayload
  | NotificationUpdatedEventPayload
  | NotificationAllReadEventPayload
  | NotificationReadEventPayload
  | NotificationUnreadEventPayload
  | NotificationArchivedEventPayload
  | NotificationDeletedEventPayload;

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
  occurredAt: string;
  createdAt: string;
}

export interface UserEventStreamHandlers {
  onEvent?: (event: UserEvent) => void | Promise<void>;
  onConversationUpdated?: (event: UserEvent) => void | Promise<void>;
  onConversationDeleted?: (event: UserEvent) => void | Promise<void>;
  onNotificationCreated?: (event: UserEvent) => void | Promise<void>;
  onNotificationUpdated?: (event: UserEvent) => void | Promise<void>;
  onNotificationAllRead?: (event: UserEvent) => void | Promise<void>;
  onNotificationRead?: (event: UserEvent) => void | Promise<void>;
  onNotificationUnread?: (event: UserEvent) => void | Promise<void>;
  onNotificationArchived?: (event: UserEvent) => void | Promise<void>;
  onNotificationDeleted?: (event: UserEvent) => void | Promise<void>;
}

export interface StreamUserEventsResult {
  lastSequence?: number;
}
