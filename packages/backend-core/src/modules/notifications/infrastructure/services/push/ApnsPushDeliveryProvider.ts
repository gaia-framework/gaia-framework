import { createSign } from 'node:crypto';
import * as http2 from 'node:http2';
import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type { Notification, NotificationPushEndpoint, PushDeliveryResult } from '../../../domain/models/Notification.js';
import type { PushDeliveryProvider } from '../../../domain/ports/services/PushDeliveryProvider.js';
import { buildNotificationPushPayload, isIndependentAlert } from './pushPayload.js';

const createApnsJwt = (teamId: string, keyId: string, privateKey: string): string => {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: teamId, iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  const unsigned = `${header}.${payload}`;
  const signer = createSign('sha256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${unsigned}.${signature}`;
};

const parseApnsReason = (body: string): string | null => {
  try {
    const payload = JSON.parse(body) as { reason?: unknown };
    return typeof payload.reason === 'string' && /^[A-Za-z]{2,64}$/.test(payload.reason)
      ? payload.reason
      : null;
  } catch {
    return null;
  }
};

@injectable()
export class ApnsPushDeliveryProvider implements PushDeliveryProvider {
  readonly provider = 'apns' as const;

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    private readonly connectClient: typeof http2.connect = http2.connect,
    private readonly createJwtToken: typeof createApnsJwt = createApnsJwt,
  ) {}

  async deliver(endpoint: NotificationPushEndpoint, notification: Notification): Promise<PushDeliveryResult> {
    if (this.configService.getOptionalBoolean('notifications.push.apns.enabled') !== true) {
      this.loggerService.debug('[ApnsPushDeliveryProvider] Skipping delivery because APNs is disabled', {
        endpointId: endpoint.id,
        notificationId: notification.id,
      });
      return { outcome: 'skipped', reason: 'APNs disabled' };
    }

    const teamId = this.configService.getOptionalString('notifications.push.apns.teamId');
    const keyId = this.configService.getOptionalString('notifications.push.apns.keyId');
    const bundleId = this.configService.getOptionalString('notifications.push.apns.bundleId');
    const privateKey = this.configService.getOptionalString('notifications.push.apns.privateKey')?.replaceAll(String.raw`\n`, '\n');
    const useSandbox = this.configService.getOptionalBoolean('notifications.push.apns.useSandbox') === true;
    const host = useSandbox
      ? 'https://api.sandbox.push.apple.com'
      : 'https://api.push.apple.com';
    const logContext = {
      endpointId: endpoint.id,
      notificationId: notification.id,
      userId: notification.userId,
      deviceId: endpoint.deviceId,
      deviceType: endpoint.deviceType,
      bundleId,
      host,
      useSandbox,
    };

    if (!teamId || !keyId || !bundleId || !privateKey) {
      this.loggerService.warn('[ApnsPushDeliveryProvider] Cannot deliver because APNs configuration is incomplete', {
        ...logContext,
        hasTeamId: Boolean(teamId),
        hasKeyId: Boolean(keyId),
        hasBundleId: Boolean(bundleId),
        hasPrivateKey: Boolean(privateKey),
      });
      return { outcome: 'temporary_failure', reason: 'APNs configuration incomplete' };
    }

    const token = this.createJwtToken(teamId, keyId, privateKey);
    const client = this.connectClient(host);
    const payload = buildNotificationPushPayload(notification);
    const requestPayload = JSON.stringify({
      aps: {
        alert: {
          title: payload.title,
          body: payload.body,
        },
        sound: 'default',
      },
      data: payload.data,
    });

    this.loggerService.info('[ApnsPushDeliveryProvider] Sending APNs notification', {
      ...logContext,
      titleLength: payload.title.length,
      bodyLength: payload.body.length,
      dataKeys: payload.data ? Object.keys(payload.data).sort() : [],
    });

    try {
      client.on('error', (error) => {
        this.loggerService.warn('[ApnsPushDeliveryProvider] APNs session error', {
          ...logContext,
          error: error instanceof Error ? error.message : String(error),
        });
      });

      const response = await new Promise<PushDeliveryResult>((resolve, reject) => {
        const request = client.request({
          ':method': 'POST',
          ':path': `/3/device/${endpoint.address}`,
          authorization: `bearer ${token}`,
          'apns-topic': bundleId,
          ...(isIndependentAlert(notification.type) && { 'apns-collapse-id': notification.id }),
          'apns-push-type': 'alert',
        });

        let body = '';

        request.setEncoding('utf8');
        request.on('response', (headers) => {
          const status = Number(headers[':status'] ?? 500);
          const apnsId = typeof headers['apns-id'] === 'string' ? headers['apns-id'] : null;
          request.on('data', (chunk) => {
            body += chunk;
          });
          request.on('end', () => {
            if (status >= 200 && status < 300) {
              this.loggerService.info('[ApnsPushDeliveryProvider] APNs notification delivered', {
                ...logContext,
                status,
                apnsId,
              });
              resolve({ outcome: 'delivered' });
              return;
            }

            const providerCode = parseApnsReason(body);
            this.loggerService.warn('[ApnsPushDeliveryProvider] APNs rejected notification', {
              ...logContext,
              status,
              apnsId,
              providerCode,
            });

            resolve({
              outcome: status === 400 || status === 410 ? 'permanent_failure' : 'temporary_failure',
              reason: providerCode ? `APNs ${providerCode}` : `APNs returned ${status}`,
            });
          });
        });

        request.on('error', reject);
        request.end(requestPayload);
      });

      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.loggerService.warn('[ApnsPushDeliveryProvider] Failed to send APNs notification', {
        ...logContext,
        error: message,
      });

      return {
        outcome: 'temporary_failure',
        reason: message,
      };
    } finally {
      client.close();
    }
  }

}
