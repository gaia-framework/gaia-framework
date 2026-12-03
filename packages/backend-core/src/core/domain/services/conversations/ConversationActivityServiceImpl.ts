import { inject, injectable } from "inversify";
import CoreTypes from "../../../infrastructure/di/types.js";
import { Conversation, ConversationActivityType } from "../../models/conversation/Conversation.js";
import { Message, MessageRole } from "../../models/messages/Message.js";
import { ConversationRepository } from "../../ports/repositories/conversations/ConversationRepository.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { ConversationActivityService } from "./ConversationActivityService.js";
import { UserConversationEventPublisher } from "./UserConversationEventPublisher.js";

const CONVERSATION_ACTIVITY_TIMING_LOG_PREFIX = "[ConversationActivityServiceTiming]";

@injectable()
export class ConversationActivityServiceImpl implements ConversationActivityService {
  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConversationRepository)
    private readonly conversationRepository: ConversationRepository,
    @inject(CoreTypes.UserConversationEventPublisher)
    private readonly userConversationEventPublisher: UserConversationEventPublisher,
  ) {}

  async recordMessageActivity(
    message: Message,
    activityType?: ConversationActivityType,
    options?: {
      userId?: string;
      conversation?: Conversation;
      lastReadMessageSequence?: number | null;
    },
  ): Promise<void> {
    if (!message.conversationId) {
      return;
    }
    const conversation = options?.conversation ?? await this.conversationRepository.getConversationById(message.conversationId);
    if (conversation?.purpose === 'subagent') return;

    const startedAt = Date.now();
    const durationsMs = {
      updateConversationActivity: 0,
      publishConversationUpdated: 0,
      total: 0,
    };
    const resolvedActivityType = activityType || this.inferActivityType(message.role);
    const activityAt = message.timestamp ?? new Date();

    let phaseStartedAt = Date.now();

    await this.conversationRepository.updateConversationActivity(
      message.conversationId,
      activityAt,
      resolvedActivityType,
    );
    durationsMs.updateConversationActivity = Date.now() - phaseStartedAt;

    phaseStartedAt = Date.now();
    await this.userConversationEventPublisher.publishConversationUpdated(
      message.conversationId,
      'activity',
      options?.userId,
      undefined,
      undefined,
      {
        awaitDelivery: false,
        summaryContext: options?.conversation && options?.userId
          ? {
              conversation: this.applyActivityToConversation(options.conversation, activityAt, resolvedActivityType),
              userId: options.userId,
              latestMessageSequence: message.sequence ?? options.lastReadMessageSequence ?? null,
              lastReadMessageSequence: options.lastReadMessageSequence ?? null,
            }
          : undefined,
      },
    );
    durationsMs.publishConversationUpdated = Date.now() - phaseStartedAt;
    durationsMs.total = Date.now() - startedAt;

    this.loggerService.info(`${CONVERSATION_ACTIVITY_TIMING_LOG_PREFIX} recordMessageActivity`, {
      conversationId: message.conversationId,
      role: message.role,
      activityType: resolvedActivityType,
      durationsMs,
    });
  }

  private inferActivityType(role: MessageRole): ConversationActivityType {
    switch (role) {
      case 'assistant':
        return 'assistant_message';
      case 'system':
        return 'system_message';
      case 'user':
      default:
        return 'user_message';
    }
  }

  private applyActivityToConversation(
    conversation: Conversation,
    activityAt: Date,
    activityType: ConversationActivityType,
  ): Conversation {
    return {
      ...conversation,
      lastActivityAt: activityAt,
      lastActivityType: activityType,
    };
  }
}
