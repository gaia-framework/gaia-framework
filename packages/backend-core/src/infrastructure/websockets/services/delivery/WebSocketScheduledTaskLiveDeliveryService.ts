import { inject, injectable, optional } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { ConversationAppService } from '../../../../core/application/services/conversations/ConversationAppService.js';
import type { Message, TextContentItem } from '../../../../core/domain/models/messages/Message.js';
import type { MetricsService } from '../../../../core/domain/ports/metrics/MetricsService.js';
import type { ConversationRepository } from '../../../../core/domain/ports/repositories/conversations/ConversationRepository.js';
import type { TaskDefinitionRepository } from '../../../../core/domain/ports/repositories/tasks/TaskDefinitionRepository.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type {
  ScheduledTaskLiveDeliveryRequest,
  ScheduledTaskLiveDeliveryResult,
  ScheduledTaskLiveDeliveryService,
} from '../../../../core/domain/ports/services/scheduling/ScheduledTaskLiveDeliveryService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { UserAppService } from '../../../../modules/user/application/services/UserAppService.js';
import UserTypes from '../../../../modules/user/infrastructure/di/types.js';
import type { BotDeliveryInvocationRouter } from '../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { WebSocketConnectionContext } from '../../base/contexts/WebSocketConnectionContext.js';
import type { BotDeliveryResponse } from '../../handlers/bot/WebSocketBotDeliveryResponseHandler.js';
import { WebSocketMediator } from '../../mediators/WebsocketMediator.js';
import { createBotDeliveryTargetId } from '../../routing/BotDeliveryRoute.js';
import { resolveWebSocketBotPlatform, type WebSocketBotPlatform } from '../../routing/WebSocketBotPlatformResolver.js';
import { WebSocketConnectionContextStore } from '../../store/WebSocketConnectionContextStore.js';
import { RootTypes } from '../../../di/types.js';

interface ExternalConversationRoute {
  conversationId: string;
  source: string;
  sourceConversationId: string;
  sourceServiceUserId?: string | null;
}

@injectable()
export class WebSocketScheduledTaskLiveDeliveryService implements ScheduledTaskLiveDeliveryService {
  @inject(CoreTypes.MetricsService) @optional()
  private readonly metricsService?: MetricsService;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.ConversationAppService) private readonly conversations: ConversationAppService,
    @inject(CoreTypes.ConversationRepository) private readonly conversationRepository: ConversationRepository,
    @inject(CoreTypes.TaskDefinitionRepository) private readonly taskDefinitions: TaskDefinitionRepository,
    @inject(UserTypes.UserAppService) private readonly users: UserAppService,
    @inject(SharedTypes.BotDeliveryInvocationRouter) private readonly botDeliveryRouter: BotDeliveryInvocationRouter,
    @inject(RootTypes.WebSocketConnectionContextStore) private readonly contextStore: WebSocketConnectionContextStore,
    @inject(RootTypes.WebSocketMediator) private readonly mediator: WebSocketMediator,
  ) {}

  async deliver(request: ScheduledTaskLiveDeliveryRequest): Promise<ScheduledTaskLiveDeliveryResult> {
    const route = await this.resolveExternalRoute(request);
    if (route) return this.deliverToBot(request, route);
    return this.deliverToUserSocket(request);
  }

  private async deliverToBot(
    request: ScheduledTaskLiveDeliveryRequest,
    route: ExternalConversationRoute,
  ): Promise<ScheduledTaskLiveDeliveryResult> {
    const platform = resolveWebSocketBotPlatform(route.source);
    if (!platform) return this.skipped('Unsupported external Conversation source');
    const serviceUserId = route.sourceServiceUserId ?? await this.bindUnambiguousLegacyService(route, platform);
    if (!serviceUserId) {
      this.metricsService?.incrementCounter('bot_delivery_ambiguous_route_total', 1, { platform });
      return this.skipped('No unambiguous Bot Service receiver is bound to the Conversation');
    }

    const text = this.flattenText(request.message);
    if (!text) {
      return { delivered: false, outcome: 'failed', errorCode: 'unsupported_scheduled_delivery_content' };
    }

    const targetId = createBotDeliveryTargetId(serviceUserId, platform);
    if (!await this.botDeliveryRouter.isConnected(targetId)) {
      return this.skipped('The bound Bot Service receiver is not connected');
    }

    try {
      const response = await this.botDeliveryRouter.invoke<BotDeliveryResponse>({
        targetId,
        action: 'scheduled_delivery.deliver',
        idempotencyKey: `${request.deliveryAttemptId}:${request.deliveryAttemptNumber}`,
        timeoutMs: this.config.getNumber('runtime.routing.requestTimeoutMs'),
        payload: {
          version: 1,
          deliveryId: request.deliveryAttemptId,
          conversationId: request.conversationId,
          sourceConversationId: route.sourceConversationId,
          text,
        },
      });
      return this.fromBotResponse(response);
    } catch (error) {
      const code = error instanceof Error ? error.message : 'delivery_failed';
      this.logger.warn('[BotDelivery] Routed delivery did not complete', {
        platform,
        category: error instanceof Error ? error.name : 'UnknownError',
      });
      return code === 'outcome_unknown' || code.includes('timed')
        ? { delivered: false, outcome: 'outcome_unknown', errorCode: 'delivery_acknowledgement_unknown' }
        : { delivered: false, outcome: 'retryable_failure', errorCode: 'bot_delivery_unavailable' };
    }
  }

  private async deliverToUserSocket(
    request: ScheduledTaskLiveDeliveryRequest,
  ): Promise<ScheduledTaskLiveDeliveryResult> {
    const contexts = [...this.contextStore.values()].filter(context => {
      return context.socket.userId === request.userId
        && context.socket.conversationId === request.conversationId;
    });
    if (contexts.length === 0) return this.skipped('No active user websocket matched the Conversation');
    for (const context of contexts) await this.sendToUserContext(request, context);
    return { delivered: true, outcome: 'delivered' };
  }

  private sendToUserContext(
    request: ScheduledTaskLiveDeliveryRequest,
    context: WebSocketConnectionContext,
  ): Promise<void> {
    return this.mediator.sendMessageToClient(
      { type: 'message.completed', data: { message: request.message } },
      context,
      request.conversationId,
    );
  }

  private async resolveExternalRoute(
    request: ScheduledTaskLiveDeliveryRequest,
  ): Promise<ExternalConversationRoute | null> {
    const direct = await this.toExternalRoute(request.conversationId);
    if (direct) return direct;
    const task = await this.taskDefinitions.getById(request.taskDefinitionId);
    return task?.originConversationId ? this.toExternalRoute(task.originConversationId) : null;
  }

  private async toExternalRoute(conversationId: string): Promise<ExternalConversationRoute | null> {
    const conversation = await this.conversations.getInternalConversationRoute(conversationId);
    if (!conversation.source
      || !conversation.sourceConversationId
      || !resolveWebSocketBotPlatform(conversation.source)) return null;
    return {
      conversationId,
      source: conversation.source,
      sourceConversationId: conversation.sourceConversationId,
      sourceServiceUserId: conversation.sourceServiceUserId,
    };
  }

  private async bindUnambiguousLegacyService(
    route: ExternalConversationRoute,
    platform: WebSocketBotPlatform,
  ): Promise<string | null> {
    const candidates = await this.users.getActiveBotServiceUserIds();
    const connected: string[] = [];
    for (const candidateId of candidates) {
      if (await this.botDeliveryRouter.isConnected(createBotDeliveryTargetId(candidateId, platform))) {
        connected.push(candidateId);
      }
    }
    if (connected.length !== 1) return null;
    const selected = connected[0];
    const bound = await this.conversationRepository.bindSourceServiceIfUnbound(route.conversationId, selected);
    if (bound) return selected;
    const current = await this.conversations.getInternalConversationRoute(route.conversationId);
    return current.sourceServiceUserId ?? null;
  }

  private flattenText(message: Message): string {
    return message.content
      .filter((item): item is TextContentItem => item.type === 'text')
      .map(item => item.text.trim())
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 8_000);
  }

  private fromBotResponse(response: BotDeliveryResponse): ScheduledTaskLiveDeliveryResult {
    if (response.ok && response.result?.outcome === 'delivered') {
      return { delivered: true, outcome: 'delivered' };
    }
    if (!response.ok && response.error?.outcome === 'unknown') {
      return { delivered: false, outcome: 'outcome_unknown', errorCode: response.error.code };
    }
    if (!response.ok && response.error) {
      return {
        delivered: false,
        outcome: response.error.retryable ? 'retryable_failure' : 'failed',
        errorCode: response.error.code,
      };
    }
    return { delivered: false, outcome: 'failed', errorCode: 'invalid_bot_delivery_response' };
  }

  private skipped(reason: string): ScheduledTaskLiveDeliveryResult {
    return { delivered: false, outcome: 'skipped', skippedReason: reason };
  }
}
