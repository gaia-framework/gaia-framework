import { inject, injectable } from 'inversify';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { MetricsService } from '../../../../../core/domain/ports/metrics/MetricsService.js';
import type { UserSessionPresenceService, UserSessionPresenceSnapshot } from '../../../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import { hashTelemetryIdentifier } from '../../../../../core/infrastructure/services/telemetry/TelemetryContextUtils.js';
import type {
  ResolveToolApprovalNotificationInput,
  ToolApprovalNotificationInput,
  ToolApprovalNotificationService,
} from '../../../../../shared/application/services/notifications/ToolApprovalNotificationService.js';
import type { NotificationRepository } from '../../../domain/ports/repositories/NotificationRepository.js';
import NotificationTypes from '../../../infrastructure/di/types.js';
import type { NotificationAppService } from './NotificationAppService.js';

const SOURCE_TYPE = 'run_approval';
const PRESENCE_TRUST_WINDOW_MS = 10_000;

@injectable()
export class ToolApprovalNotificationServiceImpl implements ToolApprovalNotificationService {
  constructor(
    @inject(NotificationTypes.NotificationAppService)
    private readonly notificationAppService: NotificationAppService,
    @inject(NotificationTypes.NotificationRepository)
    private readonly notificationRepository: NotificationRepository,
    @inject(CoreTypes.UserSessionPresenceService)
    private readonly userSessionPresenceService: UserSessionPresenceService,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async notifyApprovalRequired(input: ToolApprovalNotificationInput): Promise<void> {
    try {
      const existing = await this.notificationRepository.getActiveBySourceForUser(
        input.userId,
        SOURCE_TYPE,
        input.approvalRequestId,
      );

      if (existing) {
        this.loggerService.debug('[ToolApprovalNotificationService] Active approval notification already exists', {
          notificationId: existing.id,
          runId: input.runId,
          approvalRequestId: input.approvalRequestId,
        });
        return;
      }

      const suppressionDecision = await this.getSuppressionDecision(input.userId, input.conversationId);
      if (suppressionDecision.reason === 'missing_presence' || suppressionDecision.reason === 'stale_presence') {
        this.metricsService.incrementCounter('notifications_presence_stale_total', 1, {
          flow: 'tool_approval_durable_create',
          reason: suppressionDecision.reason === 'missing_presence' ? 'missing' : 'stale',
          client: suppressionDecision.snapshot?.clientClass ?? 'unknown',
        });
      }

      if (suppressionDecision.suppress) {
        this.metricsService.incrementCounter('notifications_presence_suppressed_total', 1, {
          flow: 'tool_approval_durable_create',
          reason: 'strong_engagement',
          client: suppressionDecision.snapshot?.clientClass ?? 'unknown',
        });
        this.loggerService.info('[ToolApprovalNotificationService] Suppressing approval notification because the user is already actively engaged', {
          runId: input.runId,
          approvalRequestId: input.approvalRequestId,
          conversationId: input.conversationId,
          userHash: hashTelemetryIdentifier(input.userId),
          presenceFreshnessMs: suppressionDecision.presenceFreshnessMs ?? null,
        });
        return;
      }

      const toolNames = this.resolveToolNames(input.gatedToolCalls ?? []);
      const body = toolNames.length > 0
        ? `Approval needed for ${toolNames.join(', ')}.`
        : 'Approval is needed before JARVIS can continue.';

      await this.notificationAppService.createNotification({
        userId: input.userId,
        type: 'tool_approval.required',
        title: 'Approval needed',
        preview: input.summary?.trim() || body,
        body,
        priority: 'high',
        action: {
          type: 'open_conversation',
          targetId: input.conversationId,
          label: 'Review approval',
          data: {
            runId: input.runId,
            approvalRequestId: input.approvalRequestId,
          },
        },
        sourceType: SOURCE_TYPE,
        sourceId: input.approvalRequestId,
        metadata: {
          conversationId: input.conversationId,
          runId: input.runId,
          approvalRequestId: input.approvalRequestId,
          gatedToolCount: input.gatedToolCalls?.length ?? 0,
          ...(toolNames.length > 0 ? { toolNames } : {}),
        },
      });
    } catch (error: any) {
      this.loggerService.warn('[ToolApprovalNotificationService] Failed to create approval notification', {
        userId: input.userId,
        conversationId: input.conversationId,
        runId: input.runId,
        approvalRequestId: input.approvalRequestId,
        error: error?.message || String(error),
      });
    }
  }

  async resolveApprovalNotification(input: ResolveToolApprovalNotificationInput): Promise<void> {
    try {
      const notification = await this.notificationRepository.getActiveBySourceForUser(
        input.userId,
        SOURCE_TYPE,
        input.approvalRequestId,
      );

      if (!notification) {
        return;
      }

      await this.notificationAppService.archiveNotification(input.userId, notification.id);
      this.loggerService.info('[ToolApprovalNotificationService] Archived resolved approval notification', {
        notificationId: notification.id,
        approvalRequestId: input.approvalRequestId,
        decision: input.decision,
      });
    } catch (error: any) {
      this.loggerService.warn('[ToolApprovalNotificationService] Failed to resolve approval notification', {
        userId: input.userId,
        approvalRequestId: input.approvalRequestId,
        decision: input.decision,
        error: error?.message || String(error),
      });
    }
  }

  private resolveToolNames(toolCalls: ToolApprovalNotificationInput['gatedToolCalls']): string[] {
    return [...new Set(
      (toolCalls ?? [])
        .map((toolCall) => toolCall.displayName?.trim() || toolCall.toolName.trim())
        .filter((name) => name.length > 0),
    )].slice(0, 3);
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

    const matchedSnapshots = snapshots.filter((snapshot) => snapshot.activeConversationId === conversationId);
    if (matchedSnapshots.length === 0) {
      return { suppress: false, reason: 'different_conversation' };
    }

    const freshestSnapshot = [...matchedSnapshots].sort(
      (left, right) => right.serverSeenAt.getTime() - left.serverSeenAt.getTime(),
    )[0];
    const freshnessMs = Date.now() - freshestSnapshot.serverSeenAt.getTime();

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
}
