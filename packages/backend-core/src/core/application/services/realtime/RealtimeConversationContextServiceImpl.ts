import { sameVoiceScope } from '../../../domain/models/projects/ContextScope.js';
import { freshChatGuidance, onRequestGuidance } from '../../../domain/services/memory/FreshChatPolicy.js';
import { liveMemoryCheck } from '../../../domain/ports/services/RunMemoryContext.js';
import type { ContextScopeResolver } from '../../../domain/ports/services/ContextScopeResolver.js';
import { inject, injectable } from "inversify";
import { MessageContextService } from "../../../domain/services/chat/MessageContextService.js";
import { MessageService } from "../../../domain/services/messages/MessageService.js";
import { ModelService } from "../../../domain/services/models/ModelService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import {
  RealtimeConversationContext,
  RealtimeConversationContextInput,
  RealtimeConversationContextService,
} from "./RealtimeConversationContextService.js";
import { ContentItem, Message } from "../../../domain/models/messages/Message.js";
import { RealtimeTimelineReplay, RealtimeTimelineReplayItem } from "../../../domain/models/realtime/RealtimeTimelineReplay.js";
import { MemoryContextAppService } from "../memory/MemoryContextAppService.js";
import type { InstructionResolver } from '../instructions/InstructionResolver.js';

@injectable()
export class RealtimeConversationContextServiceImpl implements RealtimeConversationContextService {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.InstructionResolver) private readonly instructionResolver: InstructionResolver,
    @inject(CoreTypes.MemoryContextAppService) private readonly memoryContextAppService: MemoryContextAppService,
    @inject(CoreTypes.MessageService) private readonly messageService: MessageService,
    @inject(CoreTypes.MessageContextService) private readonly messageContextService: MessageContextService,
    @inject(CoreTypes.ModelService) private readonly modelService: ModelService,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes?: ContextScopeResolver,
  ) {}

  async prepareContext(input: RealtimeConversationContextInput): Promise<RealtimeConversationContext> {
    const scope = await this.scopes!.resolve(input.userId, input.conversationId);
    const voiceStartedAt = Date.now();
    const datePolicy = async () => input.conversationId
      ? (await this.memoryContextAppService.voiceDateQuestion?.(input.userId, input.conversationId, scope)) ?? ''
      : '';
    const question = await datePolicy();
    const instructions = await this.getFinalInstructions(input, scope, voiceStartedAt) +
      (question ? '\n\n' + question : '');

    const checkMemory=liveMemoryCheck(instructions,()=>this.getFinalInstructions(input, scope, voiceStartedAt),
      async () => sameVoiceScope(await this.scopes!.resolve(input.userId, input.conversationId), scope)
        && (!question || await datePolicy() === question));
    const monitor=checkMemory ? {checkMemory} : {};
    if (!input.conversationId) {
      return {
        instructions,...monitor,
        conversationHistory: [],
        timelineReplay: { items: [] },
      };
    }

    const conversationHistory = await this.messageService.getMessages(input.conversationId);
    const trimmedHistory = await this.trimHistory(input.userId, conversationHistory, instructions, input.model);
    const timelineReplay = this.buildTimelineReplay(trimmedHistory);

    return {
      instructions,...monitor,
      conversationHistory: trimmedHistory,
      timelineReplay,
    };
  }

  private buildTimelineReplay(messages: Message[]): RealtimeTimelineReplay {
    const items = messages.flatMap((message): RealtimeTimelineReplayItem[] => {
      const source = message.realtime?.source;
      if (!source) {
        return [];
      }

      return [{
        messageId: message.id,
        role: message.role,
        contentItemIds: message.content.flatMap(contentItem => this.getContentItemId(contentItem)),
        sessionId: source.sessionId,
        turnId: source.turnId,
        entryId: source.entryId,
        timelineItemId: source.timelineItemId,
        contentItemId: source.contentItemId,
      }];
    });

    return {
      items,
      latest: items.length > 0 ? items[items.length - 1] : null,
    };
  }

  private getContentItemId(contentItem: ContentItem): string[] {
    return 'contentItemId' in contentItem && typeof contentItem.contentItemId === 'string'
      ? [contentItem.contentItemId]
      : [];
  }

  private async getFinalInstructions(input: RealtimeConversationContextInput, scope: Awaited<ReturnType<ContextScopeResolver['resolve']>>, voiceStartedAt: number): Promise<string> {
    const instructions = await this.instructionResolver.resolve({
      userId: input.userId,
      conversationId: input.conversationId,
      explicitInstructions: input.instructions,
      useUserInstructions: input.useUserInstructions ?? false,
    });
    const context = await this.memoryContextAppService.composeInstructions(input.userId, instructions, scope, { includeLearned: true, conversationId: input.conversationId ?? undefined, voiceStartedAt });
    const policy = scope.fresh ? freshChatGuidance : scope.workUpdates ? onRequestGuidance : '';
    return policy ? context + '\n\n' + policy : context;
  }

  private async trimHistory(
    userId: string,
    conversationHistory: RealtimeConversationContext['conversationHistory'],
    instructions: string,
    model?: string | null,
  ): Promise<RealtimeConversationContext['conversationHistory']> {
    const requestedModel = model?.trim() || this.modelService.getDefaultModel();

    try {
      return await this.messageContextService.trimToContextLimit(
        userId,
        conversationHistory,
        instructions,
        requestedModel,
      );
    } catch (error) {
      const fallbackModel = this.modelService.getDefaultModel();
      if (requestedModel === fallbackModel) {
        throw error;
      }

      this.loggerService.warn(`Falling back to default model context window for realtime hydration after trim failed for model '${requestedModel}': ${error}`);
      return this.messageContextService.trimToContextLimit(
        userId,
        conversationHistory,
        instructions,
        fallbackModel,
      );
    }
  }
}
