import { inject, injectable } from "inversify";
import NotificationTypes from "../../di/types.js";
import type {
  CreateNotificationInput,
  NotificationCreationReceipt,
  CreationDeliveryStage,
  ListNotificationsOptions,
  MarkAllNotificationsReadResult,
  Notification,
  UpdateNotificationInput,
} from "../../../domain/models/Notification.js";
import type { NotificationRepository } from "../../../domain/ports/repositories/NotificationRepository.js";
import type { NotificationDao } from "../dao/NotificationDao.js";

@injectable()
export class NotificationRepositoryImpl implements NotificationRepository {
  constructor(
    @inject(NotificationTypes.NotificationDao)
    private readonly notificationDao: NotificationDao,
  ) {}

  create(input: CreateNotificationInput): Promise<Notification> {
    return this.notificationDao.create(input);
  }

  createOrGet(id: string, input: CreateNotificationInput): Promise<NotificationCreationReceipt> {
    return this.notificationDao.createOrGet(id, input);
  }

  advanceCreationDelivery(userId: string, id: string, from: CreationDeliveryStage, next: CreationDeliveryStage | null) {
    return this.notificationDao.advanceCreationDelivery(userId, id, from, next);
  }

  listForUser(userId: string, options?: ListNotificationsOptions): Promise<Notification[]> {
    return this.notificationDao.listForUser(userId, options);
  }

  countUnreadForUser(userId: string): Promise<number> {
    return this.notificationDao.countUnreadForUser(userId);
  }

  markAllRead(userId: string): Promise<MarkAllNotificationsReadResult> {
    return this.notificationDao.markAllRead(userId);
  }

  getByIdForUser(userId: string, notificationId: string): Promise<Notification | null> {
    return this.notificationDao.getByIdForUser(userId, notificationId);
  }

  getActiveBySourceForUser(userId: string, sourceType: string, sourceId: string): Promise<Notification | null> {
    return this.notificationDao.getActiveBySourceForUser(userId, sourceType, sourceId);
  }

  update(userId: string, notificationId: string, input: UpdateNotificationInput): Promise<Notification | null> {
    return this.notificationDao.update(userId, notificationId, input);
  }

  setReadState(userId: string, notificationId: string, read: boolean): Promise<Notification | null> {
    return this.notificationDao.setReadState(userId, notificationId, read);
  }

  setArchivedState(userId: string, notificationId: string, archived: boolean): Promise<Notification | null> {
    return this.notificationDao.setArchivedState(userId, notificationId, archived);
  }

  delete(userId: string, notificationId: string): Promise<Notification | null> {
    return this.notificationDao.delete(userId, notificationId);
  }
}
