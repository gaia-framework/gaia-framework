import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type { Notification, NotificationPushEndpoint, PushDeliveryResult } from '../../../domain/models/Notification.js';
import type { PushDeliveryProvider } from '../../../domain/ports/services/PushDeliveryProvider.js';
import { buildNotificationPushPayload } from './pushPayload.js';

type WindowsNotificationType = 'toast' | 'raw';

interface WindowsAccessToken {
  accessToken: string;
  expiresAt: number;
}

const WINDOWS_SCOPE = 'https://wns.windows.com/.default';

const xmlEscape = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;');

const buildWindowsToastXml = (notification: Notification): string => {
  const payload = buildNotificationPushPayload(notification);
  const launch = JSON.stringify(payload.data ?? {});

  return `<toast launch="${xmlEscape(launch)}"><visual><binding template="ToastGeneric"><text>${xmlEscape(payload.title)}</text><text>${xmlEscape(payload.body)}</text></binding></visual></toast>`;
};

@injectable()
export class WindowsPushDeliveryProvider implements PushDeliveryProvider {
  readonly provider = 'windows_push' as const;

  private accessTokenCache: WindowsAccessToken | null = null;

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async deliver(endpoint: NotificationPushEndpoint, notification: Notification): Promise<PushDeliveryResult> {
    if (this.configService.getOptionalBoolean('notifications.push.windows.enabled') !== true) {
      return { outcome: 'skipped', reason: 'Windows push disabled' };
    }

    const channelUri = this.resolveChannelUri(endpoint);
    if (!channelUri) {
      return { outcome: 'permanent_failure', reason: 'Missing Windows channel URI' };
    }

    const validatedChannelUri = this.validateChannelUri(channelUri);
    if (!validatedChannelUri) {
      return { outcome: 'permanent_failure', reason: 'Invalid Windows channel URI' };
    }

    const notificationType = this.resolveNotificationType(endpoint, notification);
    const response = await this.sendWithAuthRetry(validatedChannelUri, notificationType, notification);
    const responseDetails = {
      status: response.status,
      wnsStatus: response.headers.get('x-wns-status')?.toLowerCase() ?? null,
      messageId: response.headers.get('x-wns-msg-id') ?? null,
      deviceConnectionStatus: response.headers.get('x-wns-deviceconnectionstatus') ?? null,
      retryAfter: response.headers.get('retry-after') ?? null,
    };

    if (response.ok) {
      if (responseDetails.wnsStatus === 'channelthrottled') {
        return { outcome: 'temporary_failure', reason: 'WNS channel throttled the notification' };
      }

      if (responseDetails.wnsStatus === 'dropped') {
        return { outcome: 'temporary_failure', reason: 'WNS dropped the notification' };
      }

      return { outcome: 'delivered' };
    }

    this.loggerService.warn('[WindowsPushDeliveryProvider] Failed to send Windows push notification', {
      endpointId: endpoint.id,
      notificationId: notification.id,
      notificationType,
      ...responseDetails,
    });

    if (response.status === 404 || response.status === 410) {
      return {
        outcome: 'permanent_failure',
        reason: `WNS channel is no longer valid (${response.status})`,
      };
    }

    return {
      outcome: 'temporary_failure',
      reason: `WNS delivery failed with status ${response.status}`,
    };
  }

  private resolveChannelUri(endpoint: NotificationPushEndpoint): string | null {
    const subscriptionChannelUri = typeof endpoint.subscription?.channelUri === 'string'
      ? endpoint.subscription.channelUri
      : null;

    return subscriptionChannelUri ?? endpoint.address ?? null;
  }

  private validateChannelUri(channelUri: string): string | null {
    try {
      const parsed = new URL(channelUri);

      if (parsed.protocol !== 'https:') {
        return null;
      }

      if (parsed.hostname !== 'notify.windows.com' && !parsed.hostname.endsWith('.notify.windows.com')) {
        return null;
      }

      return parsed.toString();
    } catch {
      return null;
    }
  }

  private resolveNotificationType(
    endpoint: NotificationPushEndpoint,
    notification: Notification,
  ): WindowsNotificationType {
    // WinUI verifies the same notification ID for live events and raw pushes.
    // An OS-rendered toast would bypass that check and could appear twice.
    const metadata = endpoint.metadata;
    if (metadata?.platform === 'winui') {
      if (notification.type === 'insight.available' && metadata.insightNotificationType === 'raw') return 'raw';
      if (notification.type === 'activity.updated' && metadata.activityNotificationType === 'raw') return 'raw';
    }

    const subscriptionType = endpoint.subscription?.notificationType;
    if (subscriptionType === 'raw' || subscriptionType === 'toast') {
      return subscriptionType;
    }

    const metadataType = endpoint.metadata?.notificationType;
    if (metadataType === 'raw' || metadataType === 'toast') {
      return metadataType;
    }

    return this.configService.getOptionalString('notifications.push.windows.defaultNotificationType') === 'raw'
      ? 'raw'
      : 'toast';
  }

  private async sendWithAuthRetry(
    channelUri: string,
    notificationType: WindowsNotificationType,
    notification: Notification,
  ): Promise<Response> {
    let accessToken = await this.getAccessToken();
    let response = await this.sendNotificationRequest(channelUri, notificationType, notification, accessToken);

    if (response.status === 401) {
      this.accessTokenCache = null;
      accessToken = await this.getAccessToken();
      response = await this.sendNotificationRequest(channelUri, notificationType, notification, accessToken);
    }

    return response;
  }

  private async sendNotificationRequest(
    channelUri: string,
    notificationType: WindowsNotificationType,
    notification: Notification,
    accessToken: string,
  ): Promise<Response> {
    const ttlSeconds = this.configService.getOptionalNumber('notifications.push.windows.ttlSeconds') ?? 60;
    const payload = notificationType === 'raw'
      ? JSON.stringify(buildNotificationPushPayload(notification))
      : buildWindowsToastXml(notification);

    return fetch(channelUri, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': notificationType === 'raw' ? 'application/octet-stream' : 'text/xml',
        'X-WNS-Type': notificationType === 'raw' ? 'wns/raw' : 'wns/toast',
        'X-WNS-RequestForStatus': 'true',
        'X-WNS-TTL': String(ttlSeconds),
        'X-WNS-Cache-Policy': notificationType === 'raw' ? 'no-cache' : 'cache',
      },
      body: payload,
    });
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessTokenCache && this.accessTokenCache.expiresAt > Date.now()) {
      return this.accessTokenCache.accessToken;
    }

    const tenantId = this.requireConfigValue('notifications.push.windows.tenantId');
    const clientId = this.requireConfigValue('notifications.push.windows.clientId');
    const clientSecret = this.requireConfigValue('notifications.push.windows.clientSecret');
    const tokenEndpoint = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;

    const response = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
        scope: WINDOWS_SCOPE,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Failed to obtain Windows push access token: ${response.status} ${body}`);
    }

    const tokenResponse = await response.json() as {
      access_token?: string;
      expires_in?: number | string;
    };

    if (!tokenResponse.access_token) {
      throw new Error('Windows push token response did not include access_token');
    }

    const expiresInSeconds = Number(tokenResponse.expires_in ?? 3600);
    this.accessTokenCache = {
      accessToken: tokenResponse.access_token,
      expiresAt: Date.now() + (Math.max(60, expiresInSeconds - 60) * 1000),
    };

    return tokenResponse.access_token;
  }

  private requireConfigValue(path: string): string {
    const value = this.configService.getOptionalString(path);

    if (!value) {
      throw new Error(`Missing required config value: ${path}`);
    }

    return value;
  }
}
