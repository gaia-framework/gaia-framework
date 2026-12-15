import { isIndependentAlert } from './pushPayload.js';
import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type { Notification, NotificationPushEndpoint, PushDeliveryResult } from '../../../domain/models/Notification.js';
import type { PushDeliveryProvider } from '../../../domain/ports/services/PushDeliveryProvider.js';
import { GoogleFcmAccessTokenProvider, type FcmAccessTokenProvider } from './FcmAccessTokenProvider.js';
import { buildFcmDataPayload, type FcmDataPayload } from './fcmPayload.js';
import { isValidFcmProjectId } from './fcmProjectId.js';

const PERMANENT_FCM_CODES = new Set(['UNREGISTERED', 'INVALID_ARGUMENT', 'SENDER_ID_MISMATCH']);
const TEMPORARY_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

interface FcmFailure {
  code: string | null;
  status: number;
}

@injectable()
export class FcmPushDeliveryProvider implements PushDeliveryProvider {
  readonly provider = 'fcm' as const;

  private readonly accessTokens: FcmAccessTokenProvider;

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly logger: LoggerService,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    accessTokens?: FcmAccessTokenProvider,
    private readonly sleep: (milliseconds: number) => Promise<void> = milliseconds =>
      new Promise(resolve => setTimeout(resolve, milliseconds)),
    private readonly random: () => number = Math.random,
  ) {
    this.accessTokens = accessTokens ?? new GoogleFcmAccessTokenProvider(config);
  }

  async deliver(endpoint: NotificationPushEndpoint, notification: Notification): Promise<PushDeliveryResult> {
    if (this.config.getOptionalBoolean('notifications.push.fcm.enabled') !== true) {
      return { outcome: 'skipped', reason: 'FCM disabled' };
    }
    if (endpoint.deviceType !== 'android' || !endpoint.address.trim()) {
      return { outcome: 'permanent_failure', reason: 'Invalid Android FCM endpoint' };
    }

    let data: FcmDataPayload;
    try {
      data = buildFcmDataPayload(notification);
    } catch {
      return { outcome: 'permanent_failure', reason: 'Invalid FCM notification payload' };
    }

    const projectId = this.config.getOptionalString('notifications.push.fcm.projectId')?.trim();
    if (!isValidFcmProjectId(projectId)) {
      return { outcome: 'temporary_failure', reason: 'FCM configuration incomplete' };
    }

    const maxAttempts = this.config.getOptionalNumber('notifications.push.fcm.maxAttempts') ?? 4;
    let forceAuthenticationRefresh = false;
    let authenticationRefreshUsed = false;
    let lastFailure: FcmFailure = { code: null, status: 0 };

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const accessToken = await this.accessTokens.getAccessToken(forceAuthenticationRefresh);
        forceAuthenticationRefresh = false;
        const response = await this.fetchImpl(
          `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${accessToken}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ message: this.createMessage(endpoint.address, notification, data) }),
            signal: AbortSignal.timeout(10_000),
          },
        );

        if (response.ok) return { outcome: 'delivered' };

        lastFailure = await this.readFailure(response);
        this.logger.warn('[FcmPushDeliveryProvider] FCM delivery attempt failed', {
          endpointId: endpoint.id,
          notificationId: notification.id,
          attempt,
          status: lastFailure.status,
          providerCode: lastFailure.code,
        });

        if (response.status === 401 && !authenticationRefreshUsed) {
          authenticationRefreshUsed = true;
          forceAuthenticationRefresh = true;
          continue;
        }
        if (lastFailure.code && PERMANENT_FCM_CODES.has(lastFailure.code)) {
          return { outcome: 'permanent_failure', reason: `FCM ${lastFailure.code}` };
        }
        if (!TEMPORARY_HTTP_STATUSES.has(response.status)) {
          return { outcome: 'temporary_failure', reason: this.safeFailureReason(lastFailure) };
        }
        if (attempt < maxAttempts) {
          await this.sleep(this.retryDelay(attempt, response.headers.get('retry-after')));
        }
      } catch {
        lastFailure = { code: 'TRANSPORT_FAILURE', status: 0 };
        this.logger.warn('[FcmPushDeliveryProvider] FCM transport attempt failed', {
          endpointId: endpoint.id,
          notificationId: notification.id,
          attempt,
          providerCode: lastFailure.code,
        });
        if (attempt < maxAttempts) await this.sleep(this.retryDelay(attempt, null));
      }
    }

    return { outcome: 'temporary_failure', reason: this.safeFailureReason(lastFailure) };
  }

  private createMessage(address: string, notification: Notification, data: FcmDataPayload) {
    const ttlSeconds = this.config.getOptionalNumber('notifications.push.fcm.ttlSeconds') ?? 300;
    const collapseKey = data.conversationId
      ? `conversation-${data.conversationId}`.slice(0, 64)
      : `notification-${data.type}`.slice(0, 64);
    return {
      token: address,
      data,
      android: {
        ...(isIndependentAlert(data.type) ? {} : { collapse_key: collapseKey }),
        priority: this.androidPriority(notification),
        ttl: `${ttlSeconds}s`,
      },
    };
  }

  private androidPriority(notification: Notification): 'HIGH' | 'NORMAL' {
    const explicitlyHigh = notification.priority === 'urgent' || notification.priority === 'high';
    const immediateConversationResponse = notification.type === 'conversation_response.completed';
    return explicitlyHigh || immediateConversationResponse ? 'HIGH' : 'NORMAL';
  }

  private async readFailure(response: Response): Promise<FcmFailure> {
    try {
      const payload = await response.json() as {
        error?: { status?: unknown; details?: Array<{ errorCode?: unknown }> };
      };
      const detailCode = payload.error?.details
        ?.map(detail => detail.errorCode)
        .find(code => typeof code === 'string');
      const statusCode = typeof payload.error?.status === 'string' ? payload.error.status : null;
      const code = typeof detailCode === 'string' ? detailCode : statusCode;
      return { code: code && /^[A-Z0-9_]{2,64}$/.test(code) ? code : null, status: response.status };
    } catch {
      return { code: null, status: response.status };
    }
  }

  private retryDelay(attempt: number, retryAfter: string | null): number {
    const retryAfterMs = this.parseRetryAfter(retryAfter);
    if (retryAfterMs !== null) return Math.min(retryAfterMs, 10_000);
    const base = this.config.getOptionalNumber('notifications.push.fcm.retryBaseDelayMs') ?? 500;
    const jitter = Math.floor(base * this.random());
    return Math.min((base * (2 ** (attempt - 1))) + jitter, 10_000);
  }

  private parseRetryAfter(value: string | null): number | null {
    if (!value) return null;
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const date = Date.parse(value);
    return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
  }

  private safeFailureReason(failure: FcmFailure): string {
    return failure.code ? `FCM ${failure.code}` : `FCM HTTP ${failure.status || 'transport failure'}`;
  }
}
