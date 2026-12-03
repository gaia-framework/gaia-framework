import type {
  NotificationPushConfig,
  NotificationPushEndpoint,
  RegisterNotificationPushEndpointInput,
} from '../../../domain/models/Notification.js';

export interface NotificationPushEndpointAppService {
  getPushConfig(): Promise<NotificationPushConfig>;
  listEndpoints(userId: string): Promise<NotificationPushEndpoint[]>;
  registerEndpoint(input: RegisterNotificationPushEndpointInput): Promise<NotificationPushEndpoint>;
  unregisterEndpoint(userId: string, endpointId: string): Promise<boolean>;
  unregisterEndpointByDevice(userId: string, provider: NotificationPushEndpoint['provider'], deviceId: string): Promise<number>;
}