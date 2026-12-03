import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { v4 as uuidv4 } from 'uuid';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import type {
  NotificationPushEndpoint,
  RegisterNotificationPushEndpointInput,
} from '../../../../domain/models/Notification.js';
import type { NotificationPushEndpointDao } from '../NotificationPushEndpointDao.js';

interface NotificationPushEndpointRow {
  id: string;
  userId: string;
  provider: NotificationPushEndpoint['provider'];
  deviceType: NotificationPushEndpoint['deviceType'];
  deviceId: string;
  address: string;
  subscription: string;
  userAgent: string | null;
  metadata: string | null;
  status: NotificationPushEndpoint['status'];
  failureCount: number;
  createdAt: Date | string;
  updatedAt: Date | string;
  lastSeenAt: Date | string;
  lastDeliveredAt: Date | string | null;
  lastFailureAt: Date | string | null;
  lastFailureReason: string | null;
}

@injectable()
export class KnexNotificationPushEndpointDao implements NotificationPushEndpointDao {
  constructor(@inject(CoreTypes.KnexClient) private readonly knexClient: Knex) {}

  async listForUser(userId: string): Promise<NotificationPushEndpoint[]> {
    const rows = await this.knexClient<NotificationPushEndpointRow>('notification_push_endpoints')
      .where({ userId })
      .orderBy('createdAt', 'desc');
    return rows.map((row) => this.toDomain(row));
  }

  async listActiveForUser(userId: string): Promise<NotificationPushEndpoint[]> {
    const rows = await this.knexClient<NotificationPushEndpointRow>('notification_push_endpoints')
      .where({ userId, status: 'active' })
      .orderBy('createdAt', 'desc');
    return rows.map((row) => this.toDomain(row));
  }

  async upsert(input: RegisterNotificationPushEndpointInput): Promise<NotificationPushEndpoint> {
    const now = new Date();
    const rows = await this.knexClient<NotificationPushEndpointRow>('notification_push_endpoints')
      .insert({
      id: uuidv4(),
      userId: input.userId,
      provider: input.provider,
      deviceType: input.deviceType,
      deviceId: input.deviceId,
      address: input.address,
      userAgent: input.userAgent ?? null,
      metadata: input.metadata ? JSON.stringify(input.metadata) : null,
      subscription: JSON.stringify(input.subscription),
      status: 'active',
      failureCount: 0,
      createdAt: now,
      updatedAt: now,
      lastSeenAt: now,
      lastDeliveredAt: null,
      lastFailureAt: null,
      lastFailureReason: null,
    })
      .onConflict(['userId', 'provider', 'deviceId'])
      .merge({
        deviceType: input.deviceType,
        address: input.address,
        subscription: JSON.stringify(input.subscription),
        userAgent: input.userAgent ?? null,
        metadata: input.metadata ? JSON.stringify(input.metadata) : null,
        status: 'active',
        failureCount: 0,
        updatedAt: now,
        lastSeenAt: now,
      })
      .where('notification_push_endpoints.updatedAt', '<=', now)
      .returning('*');
    const authoritative = rows[0] ?? await this.knexClient<NotificationPushEndpointRow>('notification_push_endpoints')
      .where({ userId: input.userId, provider: input.provider, deviceId: input.deviceId })
      .first();
    if (!authoritative) throw new Error('Notification push endpoint registration was not persisted');
    return this.toDomain(authoritative);
  }

  async deleteByIdForUser(userId: string, endpointId: string): Promise<boolean> {
    const deleted = await this.knexClient('notification_push_endpoints').where({ userId, id: endpointId }).delete();
    return deleted > 0;
  }

  deleteByDeviceForUser(userId: string, provider: NotificationPushEndpoint['provider'], deviceId: string): Promise<number> {
    return this.knexClient('notification_push_endpoints').where({ userId, provider, deviceId }).delete();
  }

  async markSuccessfulDelivery(endpointId: string, deliveredAt: Date): Promise<void> {
    await this.knexClient('notification_push_endpoints')
      .where({ id: endpointId })
      .andWhere(builder => builder.whereNull('lastDeliveredAt').orWhere('lastDeliveredAt', '<=', deliveredAt))
      .andWhere(builder => builder.whereNull('lastFailureAt').orWhere('lastFailureAt', '<=', deliveredAt))
      .update({
        lastDeliveredAt: deliveredAt,
        updatedAt: deliveredAt,
        lastFailureAt: null,
        lastFailureReason: null,
        failureCount: 0,
        status: 'active',
      });
  }

  async markDeliveryFailure(endpointId: string, failedAt: Date, reason: string, disableAfterFailureCount: number): Promise<void> {
    const threshold = Math.max(1, disableAfterFailureCount);
    await this.knexClient('notification_push_endpoints')
      .where({ id: endpointId })
      .andWhere(builder => builder.whereNull('lastDeliveredAt').orWhere('lastDeliveredAt', '<', failedAt))
      .andWhere(builder => builder.whereNull('lastFailureAt').orWhere('lastFailureAt', '<=', failedAt))
      .update({
        updatedAt: failedAt,
        lastFailureAt: failedAt,
        lastFailureReason: reason,
        failureCount: this.knexClient.raw('COALESCE("failureCount", 0) + 1'),
        status: this.knexClient.raw(
          'CASE WHEN COALESCE("failureCount", 0) + 1 >= ? THEN ? ELSE ? END',
          [threshold, 'disabled', 'active'],
        ),
      });
  }

  private toDomain(row: NotificationPushEndpointRow): NotificationPushEndpoint {
    return {
      id: row.id,
      userId: row.userId,
      provider: row.provider,
      deviceType: row.deviceType,
      deviceId: row.deviceId,
      address: row.address,
      subscription: JSON.parse(row.subscription || '{}'),
      userAgent: row.userAgent,
      metadata: row.metadata ? JSON.parse(row.metadata) : null,
      status: row.status,
      failureCount: Number(row.failureCount ?? 0),
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      lastSeenAt: new Date(row.lastSeenAt),
      lastDeliveredAt: row.lastDeliveredAt ? new Date(row.lastDeliveredAt) : null,
      lastFailureAt: row.lastFailureAt ? new Date(row.lastFailureAt) : null,
      lastFailureReason: row.lastFailureReason,
    };
  }
}
