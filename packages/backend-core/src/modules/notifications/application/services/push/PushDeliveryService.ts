import type { Notification } from '../../../domain/models/Notification.js';

export interface PushDeliveryService {
  deliverNotification(notification: Notification): Promise<void>;
}