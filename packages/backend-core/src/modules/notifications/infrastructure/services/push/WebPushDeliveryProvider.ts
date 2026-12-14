import { inject, injectable } from 'inversify';
import webpush from 'web-push';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type { Notification, NotificationPushEndpoint, PushDeliveryResult } from '../../../domain/models/Notification.js';
import type { PushDeliveryProvider } from '../../../domain/ports/services/PushDeliveryProvider.js';
import { buildNotificationPushPayload, isIndependentAlert } from './pushPayload.js';

@injectable()
export class WebPushDeliveryProvider implements PushDeliveryProvider {
  readonly provider = 'web_push' as const;

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {
    if (this.configService.getOptionalBoolean('notifications.push.webPush.enabled') === true) {
      const subject = this.configService.getOptionalString('notifications.push.webPush.subject');
      const publicKey = this.configService.getOptionalString('notifications.push.webPush.publicKey');
      const privateKey = this.configService.getOptionalString('notifications.push.webPush.privateKey');

      if (subject && publicKey && privateKey) {
        webpush.setVapidDetails(subject, publicKey, privateKey);
      }
    }
  }

  async deliver(endpoint: NotificationPushEndpoint, notification: Notification): Promise<PushDeliveryResult> {
    if (this.configService.getOptionalBoolean('notifications.push.webPush.enabled') !== true) {
      return { outcome: 'skipped', reason: 'Web push disabled' };
    }

    try {
      await webpush.sendNotification(endpoint.subscription as unknown as webpush.PushSubscription, JSON.stringify(buildNotificationPushPayload(notification)), {
        ...(isIndependentAlert(notification.type) && { topic: notification.id.replaceAll('-', '').slice(0, 32) }),
        TTL: this.configService.getOptionalNumber('notifications.push.webPush.ttlSeconds') ?? 60,
      });
      return { outcome: 'delivered' };
    } catch (error: any) {
      const statusCode = Number(error?.statusCode ?? 0);
      this.loggerService.warn('[WebPushDeliveryProvider] Failed to send push notification', {
        endpointId: endpoint.id,
        statusCode,
      });

      if (statusCode === 404 || statusCode === 410) {
        return { outcome: 'permanent_failure', reason: `Web push endpoint expired (${statusCode})` };
      }

      return { outcome: 'temporary_failure', reason: statusCode ? `Web push HTTP ${statusCode}` : 'Web push transport failure' };
    }
  }
}
