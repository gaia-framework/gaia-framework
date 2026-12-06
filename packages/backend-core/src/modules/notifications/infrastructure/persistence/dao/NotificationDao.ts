import type {
  CreateNotificationInput,
  ListNotificationsOptions,
  MarkAllNotificationsReadResult,
  Notification,
  UpdateNotificationInput,
} from "../../../domain/models/Notification.js";

export interface NotificationDao {
  create(input: CreateNotificationInput): Promise<Notification>;
  createOrGet(id: string, input: CreateNotificationInput): Promise<{ notification: Notification; created: boolean }>;
  listForUser(userId: string, options?: ListNotificationsOptions): Promise<Notification[]>;
  countUnreadForUser(userId: string): Promise<number>;
  markAllRead(userId: string): Promise<MarkAllNotificationsReadResult>;
  getByIdForUser(userId: string, notificationId: string): Promise<Notification | null>;
  getActiveBySourceForUser(userId: string, sourceType: string, sourceId: string): Promise<Notification | null>;
  update(userId: string, notificationId: string, input: UpdateNotificationInput): Promise<Notification | null>;
  setReadState(userId: string, notificationId: string, read: boolean): Promise<Notification | null>;
  setArchivedState(userId: string, notificationId: string, archived: boolean): Promise<Notification | null>;
  delete(userId: string, notificationId: string): Promise<Notification | null>;
}
