import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { v4 as uuidv4 } from "uuid";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import type {
  CreateNotificationInput,
  NotificationCreationReceipt,
  CreationDeliveryStage,
  ListNotificationsOptions,
  MarkAllNotificationsReadResult,
  Notification,
  UpdateNotificationInput,
} from "../../../../domain/models/Notification.js";
import type { NotificationDao } from "../NotificationDao.js";

@injectable()
export class KnexNotificationDao implements NotificationDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async create(input: CreateNotificationInput): Promise<Notification> {
    const notification = this.buildNotification(uuidv4(), input);
    await this.knexClient("notifications").insert(this.toRow(notification));
    return notification;
  }

  async createOrGet(id: string, input: CreateNotificationInput): Promise<NotificationCreationReceipt> {
    const notification = this.buildNotification(id, input);
    const inserted = await this.knexClient("notifications")
      .insert({ ...this.toRow(notification), creationDelivery: "event" })
      .onConflict("id")
      .ignore()
      .returning("id");

    if (inserted.length) return { notification, pending: "event" };

    const row = await this.knexClient("notifications").where({ userId: input.userId, id }).first();
    const existing = row && this.fromRow(row);
    if (!existing || existing.sourceType !== (input.sourceType ?? null) || existing.sourceId !== (input.sourceId ?? null)) {
      throw new Error("Notification delivery identity conflict");
    }

    return { notification: existing, pending: row.creationDelivery ?? null };
  }

  async advanceCreationDelivery(userId: string, id: string, from: CreationDeliveryStage, next: CreationDeliveryStage | null) {
    return (await this.knexClient("notifications").where({ userId, id, creationDelivery: from })
      .update({ creationDelivery: next })) === 1;
  }

  private buildNotification(id: string, input: CreateNotificationInput): Notification {
    const now = new Date();
    return {
      id,
      userId: input.userId,
      type: input.type,
      title: input.title,
      preview: input.preview,
      body: input.body ?? null,
      read: false,
      archived: false,
      priority: input.priority ?? "normal",
      action: input.action ?? null,
      sourceType: input.sourceType ?? null,
      sourceId: input.sourceId ?? null,
      metadata: input.metadata ?? null,
      createdAt: now,
      updatedAt: now,
      readAt: null,
      archivedAt: null,
    };
  }

  async listForUser(userId: string, options?: ListNotificationsOptions): Promise<Notification[]> {
    const query = this.knexClient("notifications")
      .where({ userId })
      .orderBy("createdAt", "desc")
      .limit(options?.limit ?? 50);

    if (!options?.includeArchived) {
      query.andWhere({ archived: false });
    }

    const rows = await query;
    return rows.map((row) => this.fromRow(row));
  }

  async countUnreadForUser(userId: string): Promise<number> {
    const result = await this.knexClient("notifications")
      .where({ userId, read: false, archived: false })
      .count<{ count: string }[]>({ count: "id" })
      .first();

    return Number(result?.count ?? 0);
  }

  async markAllRead(userId: string): Promise<MarkAllNotificationsReadResult> {
    const updatedAt = new Date();
    const updatedCount = await this.knexClient("notifications")
      .where({ userId, read: false, archived: false })
      .update({
        read: true,
        readAt: updatedAt,
        updatedAt,
      });

    const unreadCount = await this.countUnreadForUser(userId);

    return {
      updatedCount: Number(updatedCount ?? 0),
      unreadCount,
      updatedAt,
    };
  }

  async getByIdForUser(userId: string, notificationId: string): Promise<Notification | null> {
    const row = await this.knexClient("notifications").where({ userId, id: notificationId }).first();
    return row ? this.fromRow(row) : null;
  }

  async getActiveBySourceForUser(userId: string, sourceType: string, sourceId: string): Promise<Notification | null> {
    const row = await this.knexClient("notifications")
      .where({ userId, sourceType, sourceId, archived: false })
      .orderBy("createdAt", "desc")
      .first();

    return row ? this.fromRow(row) : null;
  }

  async update(userId: string, notificationId: string, input: UpdateNotificationInput): Promise<Notification | null> {
    const rows = await this.knexClient("notifications")
      .where({ userId, id: notificationId })
      .update({
        ...input,
        ...(input.action !== undefined ? { action: input.action ? JSON.stringify(input.action) : null } : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata ? JSON.stringify(input.metadata) : null } : {}),
        updatedAt: new Date(),
      })
      .returning("*");

    return rows[0] ? this.fromRow(rows[0]) : null;
  }

  async setReadState(userId: string, notificationId: string, read: boolean): Promise<Notification | null> {
    const updatedAt = new Date();
    const rows = await this.knexClient("notifications")
      .where({ userId, id: notificationId })
      .update({ read, updatedAt, readAt: read ? updatedAt : null })
      .returning("*");

    return rows[0] ? this.fromRow(rows[0]) : null;
  }

  async setArchivedState(userId: string, notificationId: string, archived: boolean): Promise<Notification | null> {
    const updatedAt = new Date();
    const rows = await this.knexClient("notifications")
      .where({ userId, id: notificationId })
      .update({ archived, updatedAt, archivedAt: archived ? updatedAt : null })
      .returning("*");

    return rows[0] ? this.fromRow(rows[0]) : null;
  }

  async delete(userId: string, notificationId: string): Promise<Notification | null> {
    const existing = await this.getByIdForUser(userId, notificationId);

    if (!existing) {
      return null;
    }

    await this.knexClient("notifications").where({ userId, id: notificationId }).delete();
    return existing;
  }

  private toRow(notification: Notification): Record<string, unknown> {
    return {
      id: notification.id,
      userId: notification.userId,
      type: notification.type,
      title: notification.title,
      preview: notification.preview,
      body: notification.body ?? null,
      read: notification.read,
      archived: notification.archived,
      priority: notification.priority,
      action: notification.action ? JSON.stringify(notification.action) : null,
      sourceType: notification.sourceType ?? null,
      sourceId: notification.sourceId ?? null,
      metadata: notification.metadata ? JSON.stringify(notification.metadata) : null,
      createdAt: notification.createdAt,
      updatedAt: notification.updatedAt,
      readAt: notification.readAt ?? null,
      archivedAt: notification.archivedAt ?? null,
    };
  }

  private fromRow(row: any): Notification {
    return {
      id: row.id,
      userId: row.userId,
      type: row.type,
      title: row.title,
      preview: row.preview,
      body: row.body ?? null,
      read: Boolean(row.read),
      archived: Boolean(row.archived),
      priority: row.priority,
      action: row.action ? JSON.parse(row.action) : null,
      sourceType: row.sourceType ?? null,
      sourceId: row.sourceId ?? null,
      metadata: row.metadata ? JSON.parse(row.metadata) : null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      readAt: row.readAt ? new Date(row.readAt) : null,
      archivedAt: row.archivedAt ? new Date(row.archivedAt) : null,
    };
  }
}
