import type { ConfigService } from '@gaia-framework/config';
import { conversationFeatures } from './ConversationPins.js';
import { inject, injectable, optional } from "inversify";
import { v4 as uuidv4 } from "uuid";
import { ConversationRepository } from "../../ports/repositories/conversations/ConversationRepository.js";
import { ConversationParticipantStateRepository } from "../../ports/repositories/conversations/ConversationParticipantStateRepository.js";
import { MessageRepository } from "../../ports/repositories/conversations/MessageRepository.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { UserConversationEventPublisher } from "./UserConversationEventPublisher.js";
import { ConversationFactory } from "../../factories/conversations/ConversationFactory.js";
import { UserEventDispatcher } from "../user-events/UserEventDispatcher.js";
import type {
  UserConversationEventOrigin,
  UserConversationMetadataUpdatedPayload,
  UserConversationSummaryProjection,
} from "../../models/events/UserEvent.js";
import type { PublishUserConversationEventOptions } from "./UserConversationEventPublisher.js";
import type { Conversation } from "../../models/conversation/Conversation.js";

const USER_CONVERSATION_EVENT_PUBLISHER_TIMING_LOG_PREFIX = "[UserConversationEventPublisherTiming]";

@injectable()
export class UserConversationEventPublisherImpl
  implements UserConversationEventPublisher
{
  constructor(
    @inject(CoreTypes.ConversationRepository)
    private readonly conversationRepository: ConversationRepository,
    @inject(CoreTypes.ConversationParticipantStateRepository)
    private readonly conversationParticipantStateRepository: ConversationParticipantStateRepository,
    @inject(CoreTypes.MessageRepository)
    private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.UserEventDispatcher)
    private readonly userEventDispatcher: UserEventDispatcher,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) @optional() private readonly navigationConfig?: ConfigService,
  ) {}

  async publishConversationUpdated(
    conversationId: string,
    reason: "created" | "updated" | "activity" | "read_state",
    userId?: string,
    origin?: UserConversationEventOrigin,
    summary?: UserConversationSummaryProjection,
    options?: PublishUserConversationEventOptions,
  ): Promise<void> {
    const startedAt = Date.now();
    const durationsMs = {
      resolveUserId: 0,
      allocateSequence: 0,
      buildSummaryProjection: 0,
      publishEvent: 0,
      total: 0,
    };
    let resolvedUserId: string | null = userId ?? null;
    const requestedAwaitDelivery = options?.awaitDelivery ?? true;
    const dispatcherMode = this.userEventDispatcher.getDispatchMode();
    const effectiveAwaitDelivery = requestedAwaitDelivery || dispatcherMode === "direct";
    let effectiveOutcome: "published" | "enqueued_for_replay" | "failed" = "failed";
    let errorMessage: string | null = null;
    let loadedConversation: Conversation | null;

    try {
      let phaseStartedAt = Date.now();
      loadedConversation = options?.summaryContext?.conversation
        ?? await this.conversationRepository.getConversationById(conversationId);
      if (loadedConversation?.purpose === 'subagent') return;
      if (userId) {
        resolvedUserId = userId;
      } else {
        loadedConversation ??= await this.conversationRepository.getConversationById(conversationId);
        resolvedUserId = loadedConversation.userId;
      }
      if (!resolvedUserId) {
        throw new Error(`Could not resolve a user id for conversation ${conversationId}`);
      }
      const effectiveUserId = resolvedUserId;
      durationsMs.resolveUserId = Date.now() - phaseStartedAt;

      phaseStartedAt = Date.now();
      const summaryProjection = summary ?? await this.buildConversationSummaryProjection(
        conversationId,
        effectiveUserId,
        loadedConversation,
        options?.summaryContext,
      );
      durationsMs.buildSummaryProjection = Date.now() - phaseStartedAt;

      phaseStartedAt = Date.now();
      await this.userEventDispatcher.dispatch({
        id: uuidv4(),
        userId: effectiveUserId,
        family: "conversation",
        type: "conversation.metadata.updated",
        aggregateType: "conversation",
        aggregateId: conversationId,
        payloadVersion: 1,
        payload: {
          conversationId,
          reason,
          summary: summaryProjection,
          origin: origin ?? { originatorUserId: effectiveUserId, clientMutationId: null },
        } satisfies UserConversationMetadataUpdatedPayload,
        occurredAt: new Date(),
        createdAt: new Date(),
      }, { awaitDelivery: requestedAwaitDelivery });
      durationsMs.publishEvent = Date.now() - phaseStartedAt;
      effectiveOutcome = effectiveAwaitDelivery ? "published" : "enqueued_for_replay";
    } catch (error: any) {
      errorMessage = error?.message || String(error);
      this.loggerService.warn("[UserConversationEventPublisher] Failed to publish conversation update event", {
        conversationId,
        reason,
        userId: userId ?? null,
        error: errorMessage,
      });
    } finally {
      durationsMs.total = Date.now() - startedAt;
      this.loggerService.info(`${USER_CONVERSATION_EVENT_PUBLISHER_TIMING_LOG_PREFIX} publishConversationUpdated`, {
        conversationId,
        reason,
        userId: userId ?? null,
        resolvedUserId,
        usedProvidedSummary: Boolean(summary),
        requestedAwaitDelivery,
        effectiveAwaitDelivery,
        dispatcherMode,
        effectiveOutcome,
        durationsMs,
        ...(errorMessage ? { error: errorMessage } : {}),
      });
    }
  }

  async publishConversationDeleted(conversationId: string, userId: string): Promise<void> {
    const startedAt = Date.now();
    const durationsMs = {
      allocateSequence: 0,
      publishEvent: 0,
      total: 0,
    };
    let outcome: "published" | "failed" = "failed";
    let errorMessage: string | null = null;

    try {
      const phaseStartedAt = Date.now();
      await this.userEventDispatcher.dispatch({
        id: uuidv4(),
        userId,
        family: "conversation",
        type: "conversation.deleted",
        aggregateType: "conversation",
        aggregateId: conversationId,
        payloadVersion: 1,
        payload: {
          conversationId,
          reason: "deleted",
        },
        occurredAt: new Date(),
        createdAt: new Date(),
      });
      durationsMs.publishEvent = Date.now() - phaseStartedAt;
      outcome = "published";
    } catch (error: any) {
      errorMessage = error?.message || String(error);
      this.loggerService.warn("[UserConversationEventPublisher] Failed to publish conversation deleted event", {
        conversationId,
        userId,
        error: errorMessage,
      });
    } finally {
      durationsMs.total = Date.now() - startedAt;
      this.loggerService.info(`${USER_CONVERSATION_EVENT_PUBLISHER_TIMING_LOG_PREFIX} publishConversationDeleted`, {
        conversationId,
        userId,
        outcome,
        durationsMs,
        ...(errorMessage ? { error: errorMessage } : {}),
      });
    }
  }

  private async buildConversationSummaryProjection(
    conversationId: string,
    userId: string,
    conversation?: Conversation | null,
    summaryContext?: PublishUserConversationEventOptions["summaryContext"],
  ): Promise<UserConversationSummaryProjection> {
    if (summaryContext) {
      const state = await this.conversationParticipantStateRepository.bumpSummaryState(conversationId, userId);
      const summaryVersion = Number(state.summaryVersion);
      return this.toSummaryProjection(
        summaryContext.conversation,
        summaryVersion,
        summaryContext.latestMessageSequence,
        summaryContext.lastReadMessageSequence,
        state,
      );
    }

    const summaryVersion = await this.conversationParticipantStateRepository.bumpSummaryVersion(conversationId, userId);
    const [resolvedConversation, latestMessageSequence, readState] = await Promise.all([
      conversation ? Promise.resolve(conversation) : this.conversationRepository.getConversationById(conversationId),
      this.messageRepository.getLatestSequence(conversationId),
      this.conversationParticipantStateRepository.getState(conversationId, userId),
    ]);

    const normalizedLastReadMessageSequence = this.normalizeLastReadMessageSequence(
      latestMessageSequence,
      readState?.lastReadMessageSequence ?? null,
    );

    return this.toSummaryProjection(
      resolvedConversation,
      summaryVersion,
      latestMessageSequence,
      normalizedLastReadMessageSequence,
      readState,
    );
  }

  private toSummaryProjection(
    conversation: Conversation,
    summaryVersion: number,
    latestMessageSequence: number | null,
    lastReadMessageSequence: number | null,
    pinState: Parameters<typeof conversationFeatures>[0],
  ): UserConversationSummaryProjection {
    const normalizedLastReadMessageSequence = this.normalizeLastReadMessageSequence(
      latestMessageSequence,
      lastReadMessageSequence,
    );

    return {
      ...ConversationFactory.toDto({
        ...conversation,
        summaryVersion,
        lastReadMessageSequence: normalizedLastReadMessageSequence,
        latestMessageSequence,
        hasUnread: this.hasUnread(latestMessageSequence, normalizedLastReadMessageSequence),
      }),
      id: conversation.id!,
      ...conversationFeatures(pinState, this.navigationConfig),
      summaryVersion,
    };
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
}
