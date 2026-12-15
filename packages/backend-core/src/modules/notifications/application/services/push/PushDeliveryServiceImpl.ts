import type { PushStatusReporter } from './PushDeliveryService.js';
import { inject, injectable, multiInject, optional } from 'inversify';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type { Notification } from '../../../domain/models/Notification.js';
import type { NotificationPushEndpointRepository } from '../../../domain/ports/repositories/NotificationPushEndpointRepository.js';
import type { PushDeliveryProvider } from '../../../domain/ports/services/PushDeliveryProvider.js';
import NotificationTypes from '../../../infrastructure/di/types.js';
import type { PushDeliveryService } from './PushDeliveryService.js';
import type { NotificationPreferenceAppService } from '../preferences/NotificationPreferenceAppService.js';
import { resolveNotificationPreferenceCategory } from '../../../domain/models/NotificationPreference.js';
import type { UserSessionPresenceService, UserSessionPresenceSnapshot } from '../../../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';
import type { MetricsService } from '../../../../../core/domain/ports/metrics/MetricsService.js';
import { hashTelemetryIdentifier } from '../../../../../core/infrastructure/services/telemetry/TelemetryContextUtils.js';

@injectable()
export class PushDeliveryServiceImpl implements PushDeliveryService {
  private static readonly TRANSIENT_FAILURE_DISABLE_THRESHOLD = 5;
  constructor(
    @inject(NotificationTypes.NotificationPushEndpointRepository)
    private readonly notificationPushEndpointRepository: NotificationPushEndpointRepository,
    @inject(NotificationTypes.NotificationPreferenceAppService)
    private readonly notificationPreferenceAppService: NotificationPreferenceAppService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.UserSessionPresenceService)
    private readonly userSessionPresenceService: UserSessionPresenceService,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
    @multiInject(NotificationTypes.PushDeliveryProvider)
    @optional()
    private readonly pushDeliveryProviders: PushDeliveryProvider[] = [],
  ) {}

  async deliverNotification(notification: Notification, report?: PushStatusReporter): Promise<void> {
    const category = resolveNotificationPreferenceCategory(notification.type);

    if (!category) {
      report?.('suppressed');
      this.loggerService.debug('[PushDeliveryService] Skipping push delivery because notification type has no push category', {
        notificationId: notification.id,
        notificationType: notification.type,
        userId: notification.userId,
      });
      return;
    }

    const preferences = await this.notificationPreferenceAppService.getPreferences(notification.userId);
    if (!preferences.categories[category].push) {
      report?.('suppressed');
      this.loggerService.info('[PushDeliveryService] Skipping push delivery because the category push preference is disabled', {
        notificationId: notification.id,
        notificationType: notification.type,
        userId: notification.userId,
        category,
      });
      return;
    }

    if (category === 'conversation_responses' || category === 'tool_approvals') {
      const suppressionDecision = await this.getConversationResponseSuppressionDecision(notification);

      if (suppressionDecision.reason === 'missing_presence' || suppressionDecision.reason === 'stale_presence') {
        this.metricsService.incrementCounter('notifications_presence_stale_total', 1, {
          flow: 'push_delivery',
          reason: suppressionDecision.reason === 'missing_presence' ? 'missing' : 'stale',
          client: suppressionDecision.snapshot?.clientClass ?? 'unknown',
        });
        this.loggerService.debug('[PushDeliveryService] Presence was not strong enough to suppress conversation-scoped push delivery', {
          notificationId: notification.id,
          notificationType: notification.type,
          userHash: hashTelemetryIdentifier(notification.userId),
          conversationId: suppressionDecision.conversationId,
          suppressionReason: suppressionDecision.reason,
          presenceFreshnessMs: suppressionDecision.presenceFreshnessMs ?? null,
        });
      }

      if (suppressionDecision.suppress) {
        report?.('suppressed');
        this.metricsService.incrementCounter('notifications_presence_suppressed_total', 1, {
          flow: 'push_delivery',
          reason: 'strong_engagement',
          client: suppressionDecision.snapshot?.clientClass ?? 'unknown',
        });
        this.loggerService.info('[PushDeliveryService] Suppressing conversation-scoped push delivery due to strong active-session engagement', {
          notificationId: notification.id,
          notificationType: notification.type,
          userHash: hashTelemetryIdentifier(notification.userId),
          conversationId: suppressionDecision.conversationId,
          deviceId: suppressionDecision.snapshot?.deviceId ?? null,
          sessionId: suppressionDecision.snapshot?.sessionId ?? null,
          platform: suppressionDecision.snapshot?.platform ?? null,
          suppressionReason: suppressionDecision.reason,
          presenceFreshnessMs: suppressionDecision.presenceFreshnessMs ?? null,
        });
        return;
      }
    }

    const endpoints = await this.notificationPushEndpointRepository.listActiveForUser(notification.userId);
    if (endpoints.length === 0) {
      report?.('unavailable');
      this.loggerService.info('[PushDeliveryService] No active push endpoints found for notification delivery', {
        notificationId: notification.id,
        notificationType: notification.type,
        userId: notification.userId,
        category,
      });
      return;
    }

    for (const endpoint of endpoints) {
      const provider = this.pushDeliveryProviders.find((candidate) => candidate.provider === endpoint.provider);

      if (!provider) {
        report?.('unavailable');
        await this.notificationPushEndpointRepository.markDeliveryFailure(endpoint.id, new Date(), `No provider registered for ${endpoint.provider}`, PushDeliveryServiceImpl.TRANSIENT_FAILURE_DISABLE_THRESHOLD);
        this.loggerService.warn('[PushDeliveryService] No provider registered for endpoint', {
          endpointId: endpoint.id,
          provider: endpoint.provider,
          notificationId: notification.id,
          userId: notification.userId,
        });
        continue;
      }

      try {
        this.loggerService.info('[PushDeliveryService] Delivering push notification to endpoint', {
          endpointId: endpoint.id,
          provider: endpoint.provider,
          deviceType: endpoint.deviceType,
          deviceId: endpoint.deviceId,
          notificationId: notification.id,
          userId: notification.userId,
        });
        const result = await provider.deliver(endpoint, notification);

        if (result.outcome === 'delivered') {
          report?.('accepted');
          await this.notificationPushEndpointRepository.markSuccessfulDelivery(endpoint.id, new Date());
          this.loggerService.info('[PushDeliveryService] Push delivery succeeded', {
            endpointId: endpoint.id,
            provider: endpoint.provider,
            notificationId: notification.id,
            userId: notification.userId,
          });
          continue;
        }

        report?.('failed');
        if (result.outcome === 'permanent_failure') {
          await this.notificationPushEndpointRepository.markDeliveryFailure(endpoint.id, new Date(), result.reason ?? 'Permanent failure', 1);
          this.loggerService.warn('[PushDeliveryService] Push delivery failed permanently', {
            endpointId: endpoint.id,
            provider: endpoint.provider,
            notificationId: notification.id,
            userId: notification.userId,
            reason: result.reason ?? 'Permanent failure',
          });
          continue;
        }

        if (result.outcome === 'temporary_failure') {
          await this.notificationPushEndpointRepository.markDeliveryFailure(endpoint.id, new Date(), result.reason ?? 'Temporary failure', PushDeliveryServiceImpl.TRANSIENT_FAILURE_DISABLE_THRESHOLD);
          this.loggerService.warn('[PushDeliveryService] Push delivery failed temporarily', {
            endpointId: endpoint.id,
            provider: endpoint.provider,
            notificationId: notification.id,
            userId: notification.userId,
            reason: result.reason ?? 'Temporary failure',
          });
          continue;
        }

        this.loggerService.debug('[PushDeliveryService] Push delivery was skipped by provider', {
          endpointId: endpoint.id,
          provider: endpoint.provider,
          notificationId: notification.id,
          userId: notification.userId,
          reason: result.reason ?? 'Provider skipped delivery',
        });
      } catch (error) {
        report?.('failed');
        await this.notificationPushEndpointRepository.markDeliveryFailure(
          endpoint.id,
          new Date(),
          error instanceof Error ? error.message : String(error),
          PushDeliveryServiceImpl.TRANSIENT_FAILURE_DISABLE_THRESHOLD,
        );
        this.loggerService.warn('[PushDeliveryService] Push delivery failed', {
          endpointId: endpoint.id,
          provider: endpoint.provider,
          notificationId: notification.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async getConversationResponseSuppressionDecision(notification: Notification): Promise<{
    suppress: boolean;
    conversationId: string | null;
    reason: 'strong_engagement' | 'missing_presence' | 'stale_presence' | 'different_conversation' | 'weak_presence' | 'no_conversation';
    snapshot?: UserSessionPresenceSnapshot;
    presenceFreshnessMs?: number;
  }> {
    const conversationId = this.resolveConversationId(notification);
    if (!conversationId) {
      return { suppress: false, conversationId: null, reason: 'no_conversation' };
    }

    const snapshots = await this.userSessionPresenceService.listSnapshotsForUser(notification.userId);
    if (snapshots.length === 0) {
      return { suppress: false, conversationId, reason: 'missing_presence' };
    }

    const now = Date.now();
    const trustWindowMs = 10_000;

    const matchingSnapshots = snapshots.filter((snapshot) => snapshot.activeConversationId === conversationId);
    if (matchingSnapshots.length === 0) {
      return { suppress: false, conversationId, reason: 'different_conversation' };
    }

    const freshestSnapshot = [...matchingSnapshots].sort(
      (left, right) => right.serverSeenAt.getTime() - left.serverSeenAt.getTime(),
    )[0];
    const freshnessMs = now - freshestSnapshot.serverSeenAt.getTime();

    if (freshnessMs > trustWindowMs) {
      return {
        suppress: false,
        conversationId,
        reason: 'stale_presence',
        snapshot: freshestSnapshot,
        presenceFreshnessMs: freshnessMs,
      };
    }

    if (this.isStrongConversationEngagement(freshestSnapshot, freshnessMs, trustWindowMs)) {
      return {
        suppress: true,
        conversationId,
        reason: 'strong_engagement',
        snapshot: freshestSnapshot,
        presenceFreshnessMs: freshnessMs,
      };
    }

    return {
      suppress: false,
      conversationId,
      reason: 'weak_presence',
      snapshot: freshestSnapshot,
      presenceFreshnessMs: freshnessMs,
    };
  }

  private resolveConversationId(notification: Notification): string | null {
    if (notification.action?.type === 'open_conversation' && notification.action.targetId) {
      return notification.action.targetId;
    }

    const metadataConversationId = notification.metadata?.conversationId;
    return typeof metadataConversationId === 'string' && metadataConversationId.length > 0
      ? metadataConversationId
      : null;
  }

  private isStrongConversationEngagement(
    snapshot: UserSessionPresenceSnapshot,
    freshnessMs: number,
    trustWindowMs: number,
  ): boolean {
    if (snapshot.appState !== 'foreground') {
      return false;
    }

    const recentInteractionMs = snapshot.lastInteractionAt
      ? Date.now() - snapshot.lastInteractionAt.getTime()
      : Number.POSITIVE_INFINITY;

    if (snapshot.platform === 'web') {
      return snapshot.visibilityState === 'visible'
        && (snapshot.hasFocus || recentInteractionMs <= trustWindowMs)
        && freshnessMs <= trustWindowMs;
    }

    if (snapshot.platform === 'ios') {
      return freshnessMs <= trustWindowMs;
    }

    if (snapshot.platform === 'android') {
      return freshnessMs <= trustWindowMs;
    }

    if (snapshot.platform === 'winui') {
      return freshnessMs <= trustWindowMs && snapshot.hasFocus;
    }

    return false;
  }
}
