export type PushStatusReporter = (status: 'accepted' | 'failed' | 'suppressed' | 'unavailable') => void;
import type { Notification } from '../../../domain/models/Notification.js';

export interface PushDeliveryService {
  deliverNotification(notification: Notification, report?: PushStatusReporter): Promise<void>;
}
