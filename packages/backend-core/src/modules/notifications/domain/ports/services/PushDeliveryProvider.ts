import type { Notification, NotificationPushEndpoint, PushDeliveryResult } from '../../models/Notification.js';

export interface PushDeliveryProvider {
  readonly provider: NotificationPushEndpoint['provider'];
  deliver(endpoint: NotificationPushEndpoint, notification: Notification): Promise<PushDeliveryResult>;
}