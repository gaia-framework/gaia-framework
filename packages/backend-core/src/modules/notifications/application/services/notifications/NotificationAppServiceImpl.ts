import type { PushStatusReporter } from '../push/PushDeliveryService.js';
import { inject, injectable } from "inversify";
import { v4 as uuidv4 } from "uuid";
import type { UserEventDispatcher } from "../../../../../core/domain/services/user-events/UserEventDispatcher.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import type { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import type {
  CreateNotificationInput,
  ListNotificationsOptions,
  ListNotificationsResult,
  MarkAllNotificationsReadResult,
  Notification,
  UpdateNotificationInput,
} from "../../../domain/models/Notification.js";
import type { NotificationRepository } from "../../../domain/ports/repositories/NotificationRepository.js";
import type { NotificationAppService } from "./NotificationAppService.js";
import type { PushDeliveryService } from '../push/PushDeliveryService.js';
import NotificationTypes from "../../../infrastructure/di/types.js";

type NotificationEventType =
  | "notification.created"
  | "notification.updated"
  | "notification.all_read"
  | "notification.read"
  | "notification.unread"
  | "notification.archived"
  | "notification.deleted";

@injectable()
export class NotificationAppServiceImpl implements NotificationAppService {
  constructor(
    @inject(NotificationTypes.NotificationRepository)
    private readonly notificationRepository: NotificationRepository,
    @inject(NotificationTypes.PushDeliveryService)
    private readonly pushDeliveryService: PushDeliveryService,
    @inject(CoreTypes.UserEventDispatcher)
    private readonly userEventDispatcher: UserEventDispatcher,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async createNotification(input: CreateNotificationInput): Promise<Notification> {
    this.loggerService.info("[NotificationAppService] Creating notification", {
      userId: input.userId,
      type: input.type,
      sourceType: input.sourceType ?? null,
      sourceId: input.sourceId ?? null,
    });

    const notification = await this.notificationRepository.create(input);
    await this.dispatchNotificationEvent(notification.userId, "notification.created", notification.id, {
      notification,
    }, notification.createdAt);
    this.deliverPushBestEffort(notification);

    this.loggerService.info("[NotificationAppService] Created notification", {
      notificationId: notification.id,
      userId: notification.userId,
      type: notification.type,
      sourceType: notification.sourceType ?? null,
      sourceId: notification.sourceId ?? null,
    });

    return notification;
  }

  async createNotificationOnce(
    id: string,
    input: CreateNotificationInput,
    canPush?: () => Promise<boolean>,
    report?: PushStatusReporter,
  ): Promise<Notification> {
    const { notification, pending } = await this.notificationRepository.createOrGet(id, input);
    if (!pending) return notification;

    if (pending === "event") {
      await this.dispatchNotificationEvent(notification.userId, "notification.created", id, {
        notification,
      }, notification.createdAt, id);
      const advanced = await this.notificationRepository.advanceCreationDelivery(notification.userId, id, "event", "push");
      if (!advanced) throw new Error("Notification creation delivery changed during dispatch");
    }

    await this.deliverCreationPush(notification, canPush, report);
    return notification;
  }

  private async deliverCreationPush(
    notification: Notification,
    canPush?: () => Promise<boolean>,
    report?: PushStatusReporter,
  ): Promise<void> {
    // A failed policy lookup must leave the push available for another attempt.
    const allowed = !canPush || await canPush();
    const consume = () => this.notificationRepository.advanceCreationDelivery(
      notification.userId, notification.id, "push", null,
    );
    const insight = notification.type === "insight.available";
    // Overlapping Insights leases may see the same pending push. Only the worker
    // that consumes it can send. A crash between this claim and provider handoff
    // can lose the push, but the inbox entry survives and an uncertain send is never replayed.
    if (insight && !await consume()) return;
    if (allowed) {
      await this.pushDeliveryService.deliverNotification(notification, report);
    } else {
      report?.("suppressed");
    }
    if (!insight) await consume();
  }

  async listNotifications(userId: string, options?: ListNotificationsOptions): Promise<ListNotificationsResult> {
    const [notifications, unreadCount] = await Promise.all([
      this.notificationRepository.listForUser(userId, options),
      this.notificationRepository.countUnreadForUser(userId),
    ]);

    return { notifications, unreadCount };
  }

  getNotification(userId: string, notificationId: string): Promise<Notification | null> {
    return this.notificationRepository.getByIdForUser(userId, notificationId);
  }

  async updateNotification(userId: string, notificationId: string, input: UpdateNotificationInput): Promise<Notification | null> {
    const notification = await this.notificationRepository.update(userId, notificationId, input);

    if (notification) {
      await this.dispatchNotificationEvent(userId, "notification.updated", notification.id, {
        notificationId: notification.id,
        notification,
      }, notification.updatedAt);
    }

    return notification;
  }

  async markAllNotificationsRead(userId: string): Promise<MarkAllNotificationsReadResult> {
    const startedAt = Date.now();
    const result = await this.notificationRepository.markAllRead(userId);

    if (result.updatedCount > 0) {
      this.dispatchNotificationEventBestEffort("markAllNotificationsRead", userId, "notification.all_read", "all", {
        updatedCount: result.updatedCount,
        unreadCount: result.unreadCount,
        updatedAt: result.updatedAt,
      }, result.updatedAt);
    }

    this.loggerService.info("[NotificationAppServiceTiming] markAllNotificationsRead", {
      userId,
      updatedCount: result.updatedCount,
      unreadCount: result.unreadCount,
      durationsMs: {
        total: Date.now() - startedAt,
      },
    });

    return result;
  }

  async markNotificationRead(userId: string, notificationId: string): Promise<Notification | null> {
    const startedAt = Date.now();
    const notification = await this.notificationRepository.setReadState(userId, notificationId, true);

    if (notification) {
      this.dispatchNotificationEventBestEffort("markNotificationRead", userId, "notification.read", notification.id, {
        notificationId: notification.id,
        read: true,
        updatedAt: notification.updatedAt,
      }, notification.updatedAt);
    }

    this.loggerService.info("[NotificationAppServiceTiming] markNotificationRead", {
      userId,
      notificationId,
      outcome: notification ? "updated" : "not_found",
      durationsMs: {
        total: Date.now() - startedAt,
      },
    });

    return notification;
  }

  async markNotificationUnread(userId: string, notificationId: string): Promise<Notification | null> {
    const startedAt = Date.now();
    const notification = await this.notificationRepository.setReadState(userId, notificationId, false);

    if (notification) {
      this.dispatchNotificationEventBestEffort("markNotificationUnread", userId, "notification.unread", notification.id, {
        notificationId: notification.id,
        read: false,
        updatedAt: notification.updatedAt,
      }, notification.updatedAt);
    }

    this.loggerService.info("[NotificationAppServiceTiming] markNotificationUnread", {
      userId,
      notificationId,
      outcome: notification ? "updated" : "not_found",
      durationsMs: {
        total: Date.now() - startedAt,
      },
    });

    return notification;
  }

  async archiveNotification(userId: string, notificationId: string): Promise<Notification | null> {
    const startedAt = Date.now();
    const notification = await this.notificationRepository.setArchivedState(userId, notificationId, true);

    if (notification) {
      this.dispatchNotificationEventBestEffort("archiveNotification", userId, "notification.archived", notification.id, {
        notificationId: notification.id,
        archived: true,
        updatedAt: notification.updatedAt,
      }, notification.updatedAt);
    }

    this.loggerService.info("[NotificationAppServiceTiming] archiveNotification", {
      userId,
      notificationId,
      outcome: notification ? "updated" : "not_found",
      durationsMs: {
        total: Date.now() - startedAt,
      },
    });

    return notification;
  }

  async deleteNotification(userId: string, notificationId: string): Promise<Notification | null> {
    const startedAt = Date.now();
    const notification = await this.notificationRepository.delete(userId, notificationId);

    if (notification) {
      const occurredAt = new Date();
      this.dispatchNotificationEventBestEffort("deleteNotification", userId, "notification.deleted", notification.id, {
        notificationId: notification.id,
        deleted: true,
        updatedAt: occurredAt,
      }, occurredAt);
    }

    this.loggerService.info("[NotificationAppServiceTiming] deleteNotification", {
      userId,
      notificationId,
      outcome: notification ? "deleted" : "not_found",
      durationsMs: {
        total: Date.now() - startedAt,
      },
    });

    return notification;
  }

  private dispatchNotificationEventBestEffort(
    context: string,
    userId: string,
    type: NotificationEventType,
    notificationId: string,
    payload: Record<string, unknown>,
    occurredAt: Date,
  ): void {
    void this.dispatchNotificationEvent(userId, type, notificationId, payload, occurredAt).catch((error) => {
      this.loggerService.warn("[NotificationAppService] Failed to dispatch notification event asynchronously", {
        context,
        userId,
        type,
        notificationId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private async dispatchNotificationEvent(
    userId: string,
    type: NotificationEventType,
    notificationId: string,
    payload: Record<string, unknown>,
    occurredAt: Date,
    eventId = uuidv4(),
  ): Promise<void> {
    this.loggerService.info("[NotificationAppService] Dispatching notification event", {
      userId,
      type,
      notificationId,
    });

    await this.userEventDispatcher.dispatch({
      id: eventId,
      userId,
      family: "notification",
      type,
      aggregateType: "notification",
      aggregateId: notificationId,
      payloadVersion: 1,
      payload: payload as any,
      occurredAt,
      createdAt: new Date(),
    });
  }

  private deliverPushBestEffort(notification: Notification): void {
    void this.pushDeliveryService.deliverNotification(notification).catch((error) => {
      this.loggerService.warn('[NotificationAppService] Failed to deliver push notification asynchronously', {
        notificationId: notification.id,
        userId: notification.userId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
}
