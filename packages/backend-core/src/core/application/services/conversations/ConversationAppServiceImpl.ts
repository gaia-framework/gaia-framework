import type { ConfigService } from '@gaia-framework/config';
import { conversationFeatures } from '../../../domain/services/conversations/ConversationPins.js';
import { chatPreferences } from '../../../domain/params/conversations/ChatPreferences.js';
import { inject, injectable, optional } from "inversify";
import { ConversationFactory } from "../../../domain/factories/conversations/ConversationFactory.js";
import { MessageRepository } from "../../../domain/ports/repositories/conversations/MessageRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { ConversationContextService } from "../../../domain/services/chat/ConversationContextService.js";
import { ConversationReadStateService } from "../../../domain/services/conversations/ConversationReadStateService.js";
import { ConversationService } from "../../../domain/services/conversations/ConversationService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { CreateConversationDto } from "../../dtos/conversations/requests/CreateConversationDto.js";
import { ConversationDto } from "../../dtos/conversations/responses/ConversationDto.js";
import {
  ConversationAppService,
  type ConversationCreationAuthority,
  type InternalConversationRoute,
} from "./ConversationAppService.js";
import type { ProjectRepository } from '../../../domain/ports/repositories/conversations/ProjectRepository.js';
import type { Conversation } from '../../../domain/models/conversation/Conversation.js';
import { SubagentAppService } from '../subagents/SubagentAppService.js';
import { AssistantService } from "../../../domain/services/assistants/AssistantService.js";
import { UserConversationEventPublisher } from "../../../domain/services/conversations/UserConversationEventPublisher.js";
import type { InstructionResolver } from '../instructions/InstructionResolver.js';
import { AppError } from "../../../../shared/types/errorTypes.js";
import {
  BOT_EXTERNAL_IDENTITY_PROVIDERS,
  type BotExternalIdentityProvider,
} from '../../../../shared/types/BotServiceAuthority.js';

@injectable()
export class ConversationAppServiceImpl implements ConversationAppService {
  constructor(
    @inject(CoreTypes.AssistantService) private readonly assistantService: AssistantService,
    @inject(CoreTypes.ConversationService) private readonly conversationService: ConversationService,
    @inject(CoreTypes.ConversationReadStateService) private readonly conversationReadStateService: ConversationReadStateService,
    @inject(CoreTypes.MessageRepository) private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.ConversationContextService) private readonly conversationContextService: ConversationContextService,
    @inject(CoreTypes.InstructionResolver) private readonly instructionResolver: InstructionResolver,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.UserConversationEventPublisher)
    private readonly userConversationEventPublisher: UserConversationEventPublisher,
    @inject(CoreTypes.SubagentAppService) private readonly subagents: SubagentAppService,
    @inject(CoreTypes.ProjectRepository) private readonly projects: ProjectRepository,
    @inject(CoreTypes.ConfigService) @optional() private readonly navigationConfig?: ConfigService,
  ) { }

  async createConversation(
    dto: CreateConversationDto,
    clientMutationId?: string,
    authority: ConversationCreationAuthority = {},
  ): Promise<ConversationDto> {
    const startedAt = Date.now();
    const timings: Record<string, number> = {};
    try {
      let externalConversationId: string | undefined;

      this.loggerService.info(`Backend convo externalConversationId: ${externalConversationId}`);

      externalConversationId = dto.sourceConversationId;
      const { assistant, assistantId, model } = await this.resolveConversationAssistant(dto, timings);

      const sourceServiceUserId = this.resolveSourceServiceBinding(dto, authority);
      const personalizationInstructions = await this.instructionResolver.resolveConversationPersonalizationSnapshot(
        dto.userId,
        dto.instructions,
      );

      const saveConversationStartedAt = Date.now();
      const convo = await this.conversationService.saveConversation({
        ...(authority.conversationId ? { id: authority.conversationId } : {}),
        title: dto.title,
        projectId: dto.projectId,
        ...(dto.workUpdates !== undefined && { workUpdates: dto.workUpdates }),
        fresh: dto.fresh,
        delegation: dto.delegation ?? assistant?.delegation,
        userId: dto.userId,
        model: model!,
        assistantId,
        externalConversationId,
        settings: dto.settings,
        source: dto.source,
        sourceConversationId: dto.sourceConversationId,
        sourceServiceUserId,
        tools: assistant?.tools,
        instructions: personalizationInstructions,
      });
      timings.saveConversation = Date.now() - saveConversationStartedAt;

      this.publishConversationCreatedBestEffort(
        convo.id!,
        convo.userId,
        dto.userId,
        clientMutationId,
      );

      this.loggerService.info('[ConversationAppServiceImpl] createConversation timing', {
        userId: dto.userId,
        conversationId: convo.id,
        assistantId: assistantId ?? null,
        model: model ?? null,
        hasAssistantInstructions: !!assistant?.instructions,
        hasPersonalizationInstructions: !!personalizationInstructions,
        timings,
        durationMs: Date.now() - startedAt,
      });

      return this.buildCreatedConversationDto(
        convo,
        personalizationInstructions,
      );
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new Error(`Error creating conversation: ${err}`, { cause: err });
    }
  }

  private async resolveConversationAssistant(dto: CreateConversationDto, timings: Record<string, number>) {
    const requestedAssistantId = dto.assistantId === '' ? undefined : dto.assistantId;
    const defaultAssistantId = dto.projectId && requestedAssistantId === undefined
      ? (await this.projects.get(dto.projectId, dto.userId))?.defaultAssistantId
      : undefined;
    const assistantId = requestedAssistantId ?? defaultAssistantId;
    if (!assistantId) return { assistant: null, assistantId, model: dto.model };

    const lookupStartedAt = Date.now();
    const assistant = await this.assistantService.getAssistantForUser(assistantId, dto.userId);
    timings.assistantLookup = Date.now() - lookupStartedAt;
    if (!assistant) throw new AppError(404, "Assistant not found");
    const model = defaultAssistantId ? assistant.model : dto.model ?? assistant.model;
    return { assistant, assistantId, model };
  }

  async getInternalConversationRoute(conversationId: string): Promise<InternalConversationRoute> {
    const conversation = await this.conversationService.getConversationById(conversationId);
    return {
      userId: conversation.userId,
      model: conversation.model,
      source: conversation.source,
      sourceConversationId: conversation.sourceConversationId,
      sourceServiceUserId: conversation.sourceServiceUserId,
    };
  }

  private resolveSourceServiceBinding(
    dto: CreateConversationDto,
    authority: ConversationCreationAuthority,
  ): string | null {
    const isBotSource = BOT_EXTERNAL_IDENTITY_PROVIDERS.includes(
      dto.source as BotExternalIdentityProvider,
    );
    if (!isBotSource) {
      if (authority.sourceServiceUserId || authority.sourceExternalProvider) {
        throw new AppError(403, 'Bot service routing is not valid for this Conversation source');
      }
      return null;
    }

    if (!dto.sourceConversationId
      || !authority.sourceServiceUserId
      || authority.sourceExternalProvider !== dto.source) {
      throw new AppError(403, 'An authorized bot service session is required for this Conversation source');
    }
    return authority.sourceServiceUserId;
  }

  async deleteConversation(conversationId: string, userId: string) {
    try {
      const conversation = await this.conversationService.getConversation({ id: conversationId, userId });
      if (!conversation) throw new Error('Conversation not found');
      this.assertMutable(conversation);
      const descendantConversationIds = await this.subagents.closeForConversation(userId, conversationId);
      for (const childConversationId of descendantConversationIds) {
        await this.conversationService.deleteConversation(childConversationId);
      }
      await this.conversationService.deleteConversation(conversationId);
      await this.userConversationEventPublisher.publishConversationDeleted(
        conversationId,
        conversation.userId,
      );
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new Error(`Error deleting conversation: ${err}`, { cause: err });
    }
  }

  async getConversationsByUserId(userId: string) {
    try {
      const conversations = await this.conversationService.getConversationsByUser(userId);
      return await this.enrichConversations(userId, conversations.map((conversation) => ConversationFactory.toDto(conversation)));
    } catch (err) {
      throw new Error(`Error getting conversations by user ID: ${err}`, { cause: err });
    }
  }

  async getConversationById(id: string, userId?: string): Promise<ConversationDto> {
    try {
      const conversation = await this.conversationService.getConversationById(id);
      const conversationDto = ConversationFactory.toDto(conversation);
      const latestMessageSequence = await this.messageRepository.getLatestSequence(id);

      if (!userId) {
        return {
          ...conversationDto,
          latestMessageSequence,
          instructions: conversationDto.instructions,
        };
      }

      const readState = await this.conversationReadStateService.getConversationReadState(id, userId);
      const normalizedLastReadMessageSequence = this.normalizeLastReadMessageSequence(
        latestMessageSequence,
        readState?.lastReadMessageSequence ?? null,
      );

      return {
        ...conversationDto,
        ...conversationFeatures(readState, this.navigationConfig),
        summaryVersion: Number(readState?.summaryVersion ?? 0),
        lastReadMessageSequence: normalizedLastReadMessageSequence,
        latestMessageSequence,
        hasUnread: this.hasUnread(latestMessageSequence, normalizedLastReadMessageSequence),
        instructions: conversationDto.instructions,
      }
    } catch (err) {
      throw new Error(`Error getting conversation by ID: ${err}`, { cause: err });
    }
  }

  async setPin(id: string, userId: string, pinned: boolean, revision: number, mutationId?: string) {
    if (this.navigationConfig?.getOptionalBoolean('conversationNavigation.pins') === false) {
      throw new AppError(404, 'Chat pinning unavailable');
    }
    const outcome = await this.conversationReadStateService.setConversationPin({
      conversationId: id, userId, pinned, pinRevision: revision,
    });
    if (outcome === 'missing') throw new AppError(404, 'Conversation unavailable');
    if (outcome === 'conflict') throw new AppError(409, 'Pin changed on another device. Refresh chats.');

    const dto = await this.getConversationById(id, userId);
    if (dto.userId !== userId) throw new AppError(404, 'Conversation unavailable');
    if (outcome === 'changed') {
      await this.userConversationEventPublisher.publishConversationUpdated(
        id, 'updated', userId, { originatorUserId: userId, clientMutationId: mutationId ?? null },
        { ...dto, id },
      );
    }
    return dto;
  }

  async markConversationRead(conversationId: string, userId: string, readThroughSequence?: number) {
    try {
      const conversation = await this.conversationService.getConversation({
        id: conversationId,
        userId,
      });

      if (!conversation) {
        return null;
      }

      const state = await this.conversationReadStateService.markConversationRead(
        conversationId,
        userId,
        readThroughSequence,
        undefined,
        conversation,
      );

      return {
        conversationId,
        lastReadMessageSequence: state?.lastReadMessageSequence ?? null,
      };
    } catch (err) {
      throw new Error(`Error marking conversation as read: ${err}`, { cause: err });
    }
  }

  async updateConversation(conversationId: string, title?: string, instructions?: string | null, model?: string, userId?: string, delegation?: Conversation['delegation'] | null, fresh?: boolean, workUpdates?: 'inherit' | 'on_request') {
    try {
      await this.requireMutable(conversationId, userId);
      const conversation = await this.conversationService.updateConversation(
        conversationId,
        title,
        model,
        instructions,
        userId,
        delegation, ...chatPreferences(fresh, workUpdates),
      );

      await this.userConversationEventPublisher.publishConversationUpdated(
        conversationId,
        'updated',
        conversation.userId,
      );
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new Error(`Error updating conversation: ${err}`, { cause: err });
    }
  }

  async updateConversationModel(conversationId: string, model: string, userId?: string) {
    try {
      await this.requireMutable(conversationId, userId);
      const conversation = await this.conversationService.updateConversation(
        conversationId,
        undefined,
        model,
        undefined,
        userId,
      );
      await this.userConversationEventPublisher.publishConversationUpdated(
        conversationId,
        'updated',
        conversation.userId,
      );
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new Error(`Error updating conversation model: ${err}`, { cause: err });
    }
  }

  async getConversation(filters: {
    userId: string,
    id?: string,
    source?: string,
    sourceConversationId?: string
  }) {
    try {
      return await this.conversationService.getConversation(filters);
    } catch (err) {
      throw new Error(`Error getting conversation: ${err}`, { cause: err });
    }
  }

  async clearConversationContext(userId: string, conversationId: string) {
    try {
      await this.requireMutable(conversationId, userId);
      return await this.conversationContextService.invalidate(userId, conversationId);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new Error(`Error clearing conversation context: ${err}`, { cause: err });
    }
  }

  private async requireMutable(conversationId: string, userId?: string): Promise<void> {
    const conversation = await this.conversationService.getConversationById(conversationId);
    if (!conversation || (userId && conversation.userId !== userId)) throw new AppError(404, 'Conversation not found');
    this.assertMutable(conversation);
  }

  private assertMutable(conversation: Conversation): void {
    if (conversation.purpose === 'subagent') {
      throw new AppError(409, 'Use the Subagents API to manage this Conversation.', { code: 'subagent_conversation_managed' });
    }
  }

  private async enrichConversations(userId: string, conversations: ConversationDto[]): Promise<ConversationDto[]> {
    if (conversations.length === 0) {
      return conversations;
    }

    const conversationIds = conversations
      .map((conversation) => conversation.id)
      .filter((conversationId): conversationId is string => typeof conversationId === 'string' && conversationId.length > 0);

    const [readStates, latestSequences] = await Promise.all([
      this.conversationReadStateService.getConversationReadStates(conversationIds, userId),
      this.messageRepository.getLatestSequences(conversationIds),
    ]);

    return conversations.map((conversation) => {
      if (!conversation.id) {
        return conversation;
      }

      const readState = readStates.get(conversation.id);
      const latestMessageSequence = latestSequences.get(conversation.id) ?? null;
      const normalizedLastReadMessageSequence = this.normalizeLastReadMessageSequence(
        latestMessageSequence,
        readState?.lastReadMessageSequence ?? null,
      );

      return {
        ...conversation,
        ...conversationFeatures(readState, this.navigationConfig),
        summaryVersion: Number(readState?.summaryVersion ?? 0),
        lastReadMessageSequence: normalizedLastReadMessageSequence,
        latestMessageSequence,
        hasUnread: this.hasUnread(latestMessageSequence, normalizedLastReadMessageSequence),
      };
    });
  }

  private normalizeLastReadMessageSequence(
    latestMessageSequence: number | null,
    lastReadMessageSequence: number | null,
  ) {
    if (lastReadMessageSequence === null || lastReadMessageSequence === undefined) {
      return null;
    }

    if (latestMessageSequence === null || latestMessageSequence === undefined) {
      return lastReadMessageSequence;
    }

    return Math.min(lastReadMessageSequence, latestMessageSequence);
  }

  private hasUnread(latestMessageSequence: number | null, lastReadMessageSequence: number | null) {
    if (latestMessageSequence === null || latestMessageSequence === undefined) {
      return false;
    }

    if (lastReadMessageSequence === null || lastReadMessageSequence === undefined) {
      return true;
    }

    return latestMessageSequence > lastReadMessageSequence;
  }

  private buildCreatedConversationDto(
    conversation: Parameters<typeof ConversationFactory.toDto>[0],
    instructions?: string | null,
  ): ConversationDto {
    return {
      ...ConversationFactory.toDto(conversation),
      ...conversationFeatures(undefined, this.navigationConfig),
      summaryVersion: 0,
      lastReadMessageSequence: null,
      latestMessageSequence: null,
      hasUnread: false,
      instructions: instructions ?? undefined,
    };
  }

  private publishConversationCreatedBestEffort(
    conversationId: string,
    conversationUserId: string,
    originatorUserId: string,
    clientMutationId?: string,
  ): void {
    void this.userConversationEventPublisher.publishConversationUpdated(
      conversationId,
      'created',
      conversationUserId,
      {
        originatorUserId,
        clientMutationId: clientMutationId ?? null,
      },
    ).catch((error) => {
      this.loggerService.warn('[ConversationAppServiceImpl] Failed to publish conversation created event asynchronously', {
        conversationId,
        conversationUserId,
        originatorUserId,
        clientMutationId: clientMutationId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
}
