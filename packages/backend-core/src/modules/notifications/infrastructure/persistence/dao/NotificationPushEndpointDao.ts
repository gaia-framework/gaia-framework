import type {
  NotificationPushEndpoint,
  RegisterNotificationPushEndpointInput,
} from '../../../domain/models/Notification.js';

export interface NotificationPushEndpointDao {
  listForUser(userId: string): Promise<NotificationPushEndpoint[]>;
  listActiveForUser(userId: string): Promise<NotificationPushEndpoint[]>;
  upsert(input: RegisterNotificationPushEndpointInput): Promise<NotificationPushEndpoint>;
  deleteByIdForUser(userId: string, endpointId: string): Promise<boolean>;
  deleteByDeviceForUser(userId: string, provider: NotificationPushEndpoint['provider'], deviceId: string): Promise<number>;
  markSuccessfulDelivery(endpointId: string, deliveredAt: Date): Promise<void>;
  markDeliveryFailure(endpointId: string, failedAt: Date, reason: string, disableAfterFailureCount: number): Promise<void>;
}
