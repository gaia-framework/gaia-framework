import type { ConfigService } from '@gaia-framework/config';
import { conversationFeatures } from './ConversationPins.js';
import type { ConversationPinChange, PinOutcome } from './ConversationPins.js';
import { inject, injectable, optional } from "inversify";
import CoreTypes from "../../../infrastructure/di/types.js";
import { ConversationFactory } from "../../factories/conversations/ConversationFactory.js";
import { Conversation } from "../../models/conversation/Conversation.js";
import { ConversationParticipantState } from "../../models/conversation/ConversationParticipantState.js";
import { Message } from "../../models/messages/Message.js";
import { UserConversationSummaryProjection } from "../../models/events/UserEvent.js";
import { ConversationParticipantStateRepository } from "../../ports/repositories/conversations/ConversationParticipantStateRepository.js";
import { ConversationRepository } from "../../ports/repositories/conversations/ConversationRepository.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { ConversationReadStateService } from "./ConversationReadStateService.js";
import { UserConversationEventPublisher } from "./UserConversationEventPublisher.js";

const CONVERSATION_READ_TIMING_LOG_PREFIX = "[ConversationReadTiming]";

@injectable()
export class ConversationReadStateServiceImpl implements ConversationReadStateService {
  constructor(
    @inject(CoreTypes.ConversationParticipantStateRepository)
    private readonly conversationParticipantStateRepository: ConversationParticipantStateRepository,
    @inject(CoreTypes.ConversationRepository)
    private readonly conversationRepository: ConversationRepository,
    @inject(CoreTypes.UserConversationEventPublisher)
    private readonly userConversationEventPublisher: UserConversationEventPublisher,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) @optional() private readonly navigationConfig?: ConfigService,
  ) {}

  setConversationPin(change: ConversationPinChange): Promise<PinOutcome> {
    return this.conversationParticipantStateRepository.setConversationPin(change);
  }

  async markConversationRead(
    conversationId: string,
    userId: string,
    readThroughSequence?: number | null,
    readAt: Date = new Date(),
    conversation?: Conversation,
  ): Promise<ConversationParticipantState | null> {
    const startedAt = Date.now();
    const durationsMs = {
      markReadPersistence: 0,
      conversationLookup: 0,
      publishProjection: 0,
      total: 0,
    };
    let latestPersistedSequence: number | null = null;
    let resolvedSequence: number | null = null;
    let outcome:
      | "no_persisted_messages"
      | "no_resolved_sequence"
      | "already_read"
      | "advanced_and_published"
      | "failed" = "failed";
    let error: string | null = null;

    try {
      let phaseStartedAt = Date.now();
      const markReadResult = await this.conversationParticipantStateRepository.markConversationRead(
        conversationId,
        userId,
        readThroughSequence,
        readAt,
      );
      durationsMs.markReadPersistence = Date.now() - phaseStartedAt;
      latestPersistedSequence = markReadResult.latestPersistedSequence;

      if (latestPersistedSequence === null || latestPersistedSequence === undefined) {
        outcome = "no_persisted_messages";
        return markReadResult.state;
      }

      resolvedSequence = readThroughSequence === null || readThroughSequence === undefined
        ? latestPersistedSequence
        : Math.min(readThroughSequence, latestPersistedSequence);

      if (resolvedSequence === null || resolvedSequence === undefined) {
        outcome = "no_resolved_sequence";
        return markReadResult.state;
      }

      if (!markReadResult.didAdvance || !markReadResult.state) {
        outcome = "already_read";
        return markReadResult.state;
      }

      phaseStartedAt = Date.now();
      const resolvedConversation = conversation ?? await this.conversationRepository.getConversationById(conversationId);
      durationsMs.conversationLookup = Date.now() - phaseStartedAt;

      phaseStartedAt = Date.now();
      this.publishReadStateProjectionInBackground(
        conversationId,
        userId,
        latestPersistedSequence,
        markReadResult.state,
        resolvedConversation,
      );
      durationsMs.publishProjection = Date.now() - phaseStartedAt;

      outcome = "advanced_and_published";
      return markReadResult.state;
    } catch (caughtError: any) {
      error = caughtError?.message || String(caughtError);
      throw caughtError;
    } finally {
      durationsMs.total = Date.now() - startedAt;
      this.loggerService.info(`${CONVERSATION_READ_TIMING_LOG_PREFIX} markConversationRead`, {
        conversationId,
        userId,
        requestedReadThroughSequence: readThroughSequence ?? null,
        resolvedReadThroughSequence: resolvedSequence,
        latestPersistedSequence,
        outcome,
        durationsMs,
        ...(error ? { error } : {}),
      });
    }
  }

  async recordImplicitReadForConversationOwner(
    message: Message,
    options: { publishEvent?: boolean; ownerUserId?: string } = {},
  ): Promise<void> {
    if (message.role !== 'user' || !message.conversationId || message.sequence === undefined || message.sequence === null) {
      return;
    }

    const { publishEvent = true, ownerUserId } = options;
    const resolvedOwnerUserId = ownerUserId
      ?? (await this.conversationRepository.getConversationById(message.conversationId)).userId;

    if (!publishEvent) {
      await this.conversationParticipantStateRepository.advanceReadCursor(
        message.conversationId,
        resolvedOwnerUserId,
        message.sequence,
        message.timestamp || new Date(),
      );
      return;
    }

    const currentState = await this.conversationParticipantStateRepository.getState(
      message.conversationId,
      resolvedOwnerUserId,
    );
    const currentSequence = currentState?.lastReadMessageSequence ?? null;

    if (currentSequence !== null && currentSequence >= message.sequence) {
      return;
    }

    await this.conversationParticipantStateRepository.advanceReadCursor(
      message.conversationId,
      resolvedOwnerUserId,
      message.sequence,
      message.timestamp || new Date(),
    );

    if (publishEvent) {
      await this.userConversationEventPublisher.publishConversationUpdated(
        message.conversationId,
        'read_state',
        resolvedOwnerUserId,
      );
    }
  }

  async getConversationReadState(
    conversationId: string,
    userId: string,
  ): Promise<ConversationParticipantState | null> {
    return this.conversationParticipantStateRepository.getState(conversationId, userId);
  }

  async getConversationReadStates(
    conversationIds: string[],
    userId: string,
  ): Promise<Map<string, ConversationParticipantState>> {
    return this.conversationParticipantStateRepository.getStates(conversationIds, userId);
  }

  private buildConversationSummaryProjection(
    conversation: any,
    latestMessageSequence: number | null,
    readState: ConversationParticipantState,
  ): UserConversationSummaryProjection {
    const normalizedLastReadMessageSequence = this.normalizeLastReadMessageSequence(
      latestMessageSequence,
      readState.lastReadMessageSequence ?? null,
    );

    return {
      ...ConversationFactory.toDto({
        ...conversation,
        summaryVersion: readState.summaryVersion ?? 0,
        lastReadMessageSequence: normalizedLastReadMessageSequence,
        latestMessageSequence,
        hasUnread: this.hasUnread(latestMessageSequence, normalizedLastReadMessageSequence),
      }),
      id: conversation.id,
      ...conversationFeatures(readState, this.navigationConfig),
      summaryVersion: readState.summaryVersion ?? 0,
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

  private publishReadStateProjectionInBackground(
    conversationId: string,
    userId: string,
    latestPersistedSequence: number | null,
    readState: ConversationParticipantState,
    conversation: Conversation,
  ): void {
    void this.userConversationEventPublisher.publishConversationUpdated(
      conversationId,
      'read_state',
      userId,
      undefined,
      this.buildConversationSummaryProjection(conversation, latestPersistedSequence, readState),
    ).catch((error) => {
      this.loggerService.warn(`${CONVERSATION_READ_TIMING_LOG_PREFIX} failed to publish read_state projection asynchronously`, {
        conversationId,
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
}
