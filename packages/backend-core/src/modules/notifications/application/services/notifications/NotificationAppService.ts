import type { PushStatusReporter } from '../push/PushDeliveryService.js';
import type { NotificationAppService as SharedNotificationAppService } from '../../../../../shared/application/services/notifications/NotificationAppService.js';
import type {
  CreateNotificationInput,
  ListNotificationsOptions,
  ListNotificationsResult,
  MarkAllNotificationsReadResult,
  Notification,
  UpdateNotificationInput,
} from "../../../domain/models/Notification.js";

export interface NotificationAppService extends SharedNotificationAppService {
  createNotification(input: CreateNotificationInput): Promise<Notification>;
  createNotificationOnce(
    id: string,
    input: CreateNotificationInput,
    canPush?: () => Promise<boolean>,
    report?: PushStatusReporter,
  ): Promise<Notification>;
  listNotifications(userId: string, options?: ListNotificationsOptions): Promise<ListNotificationsResult>;
  getNotification(userId: string, notificationId: string): Promise<Notification | null>;
  updateNotification(userId: string, notificationId: string, input: UpdateNotificationInput): Promise<Notification | null>;
  markAllNotificationsRead(userId: string): Promise<MarkAllNotificationsReadResult>;
  markNotificationRead(userId: string, notificationId: string): Promise<Notification | null>;
  markNotificationUnread(userId: string, notificationId: string): Promise<Notification | null>;
  archiveNotification(userId: string, notificationId: string): Promise<Notification | null>;
  deleteNotification(userId: string, notificationId: string): Promise<Notification | null>;
}
