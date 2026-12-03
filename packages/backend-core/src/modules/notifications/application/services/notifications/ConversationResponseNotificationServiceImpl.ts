import { inject, injectable } from 'inversify';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { UserSessionPresenceService, UserSessionPresenceSnapshot } from '../../../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import NotificationTypes from '../../../infrastructure/di/types.js';
import type { NotificationAppService } from './NotificationAppService.js';
import type { ConversationResponseNotificationService } from './ConversationResponseNotificationService.js';
import type { ContentItem, TextContentItem } from '../../../../../core/domain/models/messages/Message.js';
import type { MetricsService } from '../../../../../core/domain/ports/metrics/MetricsService.js';
import { hashTelemetryIdentifier } from '../../../../../core/infrastructure/services/telemetry/TelemetryContextUtils.js';

const MAX_PREVIEW_LENGTH = 160;
const PRESENCE_TRUST_WINDOW_MS = 5_000;

@injectable()
export class ConversationResponseNotificationServiceImpl implements ConversationResponseNotificationService {
  constructor(
    @inject(NotificationTypes.NotificationAppService)
    private readonly notificationAppService: NotificationAppService,
    @inject(CoreTypes.UserSessionPresenceService)
    private readonly userSessionPresenceService: UserSessionPresenceService,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async notifyCompletedResponse(input: {
    userId: string;
    conversationId: string;
    messageId?: string | null;
    content: ContentItem[];
  }): Promise<void> {
    const preview = this.buildPreview(input.content);

    try {
      const suppressionDecision = await this.getSuppressionDecision(input.userId, input.conversationId);
      if (suppressionDecision.reason === 'missing_presence' || suppressionDecision.reason === 'stale_presence') {
        this.metricsService.incrementCounter('notifications_presence_stale_total', 1, {
          flow: 'durable_create',
          reason: suppressionDecision.reason === 'missing_presence' ? 'missing' : 'stale',
          client: suppressionDecision.snapshot?.clientClass ?? 'unknown',
        });
        this.loggerService.debug('[ConversationResponseNotificationService] Presence was not strong enough to suppress notification', {
          conversationId: input.conversationId,
          messageId: input.messageId ?? null,
          userHash: hashTelemetryIdentifier(input.userId),
          suppressionReason: suppressionDecision.reason,
          presenceFreshnessMs: suppressionDecision.presenceFreshnessMs ?? null,
        });
      }

      if (suppressionDecision.suppress) {
        this.metricsService.incrementCounter('notifications_presence_suppressed_total', 1, {
          flow: 'durable_create',
          reason: 'strong_engagement',
          client: suppressionDecision.snapshot?.clientClass ?? 'unknown',
        });
        this.loggerService.info('[ConversationResponseNotificationService] Suppressing same-conversation notification because the user is already actively engaged', {
          conversationId: input.conversationId,
          messageId: input.messageId ?? null,
          userHash: hashTelemetryIdentifier(input.userId),
          suppressionReason: suppressionDecision.reason,
          presenceFreshnessMs: suppressionDecision.presenceFreshnessMs ?? null,
        });
        return;
      }

      await this.notificationAppService.createNotification({
        userId: input.userId,
        type: 'conversation_response.completed',
        title: 'New conversation response',
        preview,
        body: preview,
        priority: 'normal',
        action: {
          type: 'open_conversation',
          targetId: input.conversationId,
        },
        sourceType: 'message',
        sourceId: input.messageId ?? input.conversationId,
        metadata: {
          conversationId: input.conversationId,
          ...(input.messageId ? { messageId: input.messageId } : {}),
        },
      });
    } catch (error: any) {
      this.loggerService.warn('[ConversationResponseNotificationService] Failed to create conversation response notification', {
        userId: input.userId,
        conversationId: input.conversationId,
        messageId: input.messageId ?? null,
        error: error?.message || String(error),
      });
    }
  }

  private async getSuppressionDecision(userId: string, conversationId: string): Promise<{
    suppress: boolean;
    reason: 'strong_engagement' | 'missing_presence' | 'stale_presence' | 'different_conversation' | 'weak_presence';
    snapshot?: UserSessionPresenceSnapshot;
    presenceFreshnessMs?: number;
  }> {
    const snapshots = await this.userSessionPresenceService.listSnapshotsForUser(userId);
    if (snapshots.length === 0) {
      return { suppress: false, reason: 'missing_presence' };
    }

    const now = Date.now();
    const matchedSnapshots = snapshots.filter((snapshot) => snapshot.activeConversationId === conversationId);
    if (matchedSnapshots.length === 0) {
      return { suppress: false, reason: 'different_conversation' };
    }

    const freshestSnapshot = [...matchedSnapshots].sort(
      (left, right) => right.serverSeenAt.getTime() - left.serverSeenAt.getTime(),
    )[0];
    const freshnessMs = now - freshestSnapshot.serverSeenAt.getTime();

    if (freshnessMs > PRESENCE_TRUST_WINDOW_MS) {
      return {
        suppress: false,
        reason: 'stale_presence',
        snapshot: freshestSnapshot,
        presenceFreshnessMs: freshnessMs,
      };
    }

    if (this.isStrongConversationEngagement(freshestSnapshot, freshnessMs)) {
      return {
        suppress: true,
        reason: 'strong_engagement',
        snapshot: freshestSnapshot,
        presenceFreshnessMs: freshnessMs,
      };
    }

    return {
      suppress: false,
      reason: 'weak_presence',
      snapshot: freshestSnapshot,
      presenceFreshnessMs: freshnessMs,
    };
  }

  private isStrongConversationEngagement(
    snapshot: UserSessionPresenceSnapshot,
    freshnessMs: number,
  ): boolean {
    if (snapshot.appState !== 'foreground') {
      return false;
    }

    const recentInteractionMs = snapshot.lastInteractionAt
      ? Date.now() - snapshot.lastInteractionAt.getTime()
      : Number.POSITIVE_INFINITY;

    if (snapshot.platform === 'web') {
      return snapshot.visibilityState === 'visible'
        && (snapshot.hasFocus || recentInteractionMs <= PRESENCE_TRUST_WINDOW_MS)
        && freshnessMs <= PRESENCE_TRUST_WINDOW_MS;
    }

    if (snapshot.platform === 'ios') {
      return freshnessMs <= PRESENCE_TRUST_WINDOW_MS;
    }

    if (snapshot.platform === 'android') {
      return freshnessMs <= PRESENCE_TRUST_WINDOW_MS;
    }

    if (snapshot.platform === 'winui') {
      return freshnessMs <= PRESENCE_TRUST_WINDOW_MS && snapshot.hasFocus;
    }

    return false;
  }

  private buildPreview(content: ContentItem[]): string {
    const textContent = content
      .filter((item): item is TextContentItem => item.type === 'text' || item.type === 'reasoning_text')
      .map((item) => item.text.trim())
      .filter((text) => text.length > 0)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!textContent) {
      return 'Assistant response completed.';
    }

    return textContent.length > MAX_PREVIEW_LENGTH
      ? `${textContent.slice(0, MAX_PREVIEW_LENGTH - 1).trimEnd()}...`
      : textContent;
  }
}
