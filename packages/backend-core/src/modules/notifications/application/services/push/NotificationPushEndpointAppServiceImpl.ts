import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type {
  NotificationPushConfig,
  NotificationPushEndpoint,
  RegisterNotificationPushEndpointInput,
} from '../../../domain/models/Notification.js';
import type { NotificationPushEndpointRepository } from '../../../domain/ports/repositories/NotificationPushEndpointRepository.js';
import type { NotificationPushEndpointAppService } from './NotificationPushEndpointAppService.js';
import NotificationTypes from '../../../infrastructure/di/types.js';

@injectable()
export class NotificationPushEndpointAppServiceImpl implements NotificationPushEndpointAppService {
  constructor(
    @inject(NotificationTypes.NotificationPushEndpointRepository)
    private readonly notificationPushEndpointRepository: NotificationPushEndpointRepository,
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
  ) {}

  async getPushConfig(): Promise<NotificationPushConfig> {
    const webPushEnabled = this.configService.getOptionalBoolean('notifications.push.webPush.enabled') === true;
    const apns = this.directApnsConfig();
    const windowsEnabled = this.configService.getOptionalBoolean('notifications.push.windows.enabled') === true;
    const fcmEnabled = this.configService.getOptionalBoolean('notifications.push.fcm.enabled') === true;

    return {
      supportedProviders: [
        ...(webPushEnabled ? ['web_push' as const] : []),
        ...(apns.enabled ? ['apns' as const] : []),
        ...(windowsEnabled ? ['windows_push' as const] : []),
        ...(fcmEnabled ? ['fcm' as const] : []),
      ],
      webPush: {
        enabled: webPushEnabled,
        publicKey: this.configService.getOptionalString('notifications.push.webPush.publicKey') ?? null,
        serviceWorkerPath: this.configService.getOptionalString('notifications.push.webPush.serviceWorkerPath') ?? '/push-sw.js',
      },
      apns,
      windows: {
        enabled: windowsEnabled,
        defaultNotificationType: this.configService.getOptionalString('notifications.push.windows.defaultNotificationType') === 'raw' ? 'raw' : 'toast',
      },
      fcm: {
        enabled: fcmEnabled,
      },
    };
  }

  private directApnsConfig(): NotificationPushConfig['apns'] {
    const prefix = 'notifications.push.apns';
    if (!this.configService.getOptionalBoolean(`${prefix}.enabled`)) return { enabled: false };
    const teamId = this.configService.getOptionalString(`${prefix}.teamId`);
    const bundleId = this.configService.getOptionalString(`${prefix}.bundleId`);
    const keyId = this.configService.getOptionalString(`${prefix}.keyId`);
    const privateKey = this.configService.getOptionalString(`${prefix}.privateKey`);
    if (!teamId || !bundleId || !keyId || !privateKey) return { enabled: false };
    const environment = this.configService.getOptionalBoolean(`${prefix}.useSandbox`) ? 'sandbox' : 'production';
    return { enabled: true, teamId, bundleId, environment };
  }

  listEndpoints(userId: string): Promise<NotificationPushEndpoint[]> {
    return this.notificationPushEndpointRepository.listForUser(userId);
  }

  registerEndpoint(input: RegisterNotificationPushEndpointInput): Promise<NotificationPushEndpoint> {
    if (input.provider === 'fcm') {
      const validToken = /^[A-Za-z0-9_:-]{20,4096}$/.test(input.address);
      if (input.deviceType !== 'android' || !validToken) {
        throw new Error('Invalid Android FCM endpoint');
      }
    }
    return this.notificationPushEndpointRepository.upsert(input);
  }

  unregisterEndpoint(userId: string, endpointId: string): Promise<boolean> {
    return this.notificationPushEndpointRepository.deleteByIdForUser(userId, endpointId);
  }

  unregisterEndpointByDevice(userId: string, provider: NotificationPushEndpoint['provider'], deviceId: string): Promise<number> {
    return this.notificationPushEndpointRepository.deleteByDeviceForUser(userId, provider, deviceId);
  }
}
