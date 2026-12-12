import { isLaterVoiceAcknowledgment } from '../../models/voice/VoiceFirstToolProposal.js';
import { inject, injectable } from "inversify";
import { LoggerService } from "../../ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { Message } from "../../models/messages/Message.js";
import { ConversationContextService } from "./ConversationContextService.js";
import { MessageService } from "../messages/MessageService.js";
import { ConversationContextCache } from "../../ports/cache/ConversationContextCache.js";

const RECENT_CONVERSATION_MESSAGE_LIMIT = 5;

@injectable()
export class ConversationContextServiceImpl implements ConversationContextService {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MessageService) private readonly messageService: MessageService,
    @inject(CoreTypes.ConversationContextCache) private readonly conversationCache: ConversationContextCache,
  ) {}

  public async getRecentMessages(
    userId: string,
    conversationId: string,
    voiceTrigger?: Message,
    includeEarlierRecordings = true,
  ): Promise<Message[]> {
    if (voiceTrigger?.voice?.kind === 'spoken' && voiceTrigger.sequence !== undefined)
      return this.getRecentVoiceMessages(conversationId, voiceTrigger);

    const conversationMessages = await this.getUserConversationMessages(userId, conversationId);
    if (!conversationMessages) return this.createConversationMessages(userId, conversationId);

    const firstSequence = conversationMessages[0]?.sequence;
    if (!includeEarlierRecordings || voiceTrigger || !firstSequence || firstSequence <= 1) {
      return conversationMessages;
    }

    const earlier = await this.getEarlierRecordings(userId, conversationId, firstSequence, conversationMessages);

    return [...earlier, ...conversationMessages];
  }

  /** Recall only the latest attachments of each missing kind, without reviving stale instructions. */
  private async getEarlierRecordings(
    userId: string,
    conversationId: string,
    firstSequence: number,
    recent: Message[],
  ): Promise<Message[]> {
    const missing = (['audio', 'video'] as const).filter(type =>
      !recent.some(message => message.role === 'user' && message.content.some(part => part.type === type)));
    const earlier = await Promise.all(missing.map(async type => {
      const [message] = await this.messageService.getMessages(conversationId, {
        earlierRecording: { type, userId }, beforeSequence: firstSequence, limit: 1,
      });
      return { type, message };
    }));
    const recalled = new Map<number, Message>();
    for (const { message } of earlier) {
      if (!message?.sequence || recalled.has(message.sequence)) continue;

      // If both kinds came from the same turn, retain their original order.
      const content = message.content.filter(part =>
        earlier.some(entry => entry.type === part.type && entry.message?.sequence === message.sequence));
      if (content.length) recalled.set(message.sequence, { ...message, content });
    }

    return [...recalled.entries()].sort(([a], [b]) => a - b).map(([, turn]) => turn);
  }

  private async getRecentVoiceMessages(conversationId: string, trigger: Message): Promise<Message[]> {
    // A burst of spoken acknowledgments can fill the latest page and hide a genuine correction.
    const limit = RECENT_CONVERSATION_MESSAGE_LIMIT * 2;
    const recent: Message[] = [];
    let beforeSequence: number | undefined;

    while (recent.length < RECENT_CONVERSATION_MESSAGE_LIMIT) {
      const page = await this.messageService.getMessages(conversationId, { limit, beforeSequence });
      if (beforeSequence !== undefined && (page.at(-1)?.sequence ?? Infinity) >= beforeSequence) break;

      recent.unshift(...page.filter(message => !isLaterVoiceAcknowledgment(message, trigger)));
      const oldest = page[0]?.sequence;
      if (page.length < limit || oldest === undefined || oldest <= 1) break;
      beforeSequence = oldest;
    }

    return recent.slice(-RECENT_CONVERSATION_MESSAGE_LIMIT);
  }

  async invalidate(userId: string, conversationId: string) {
    await this.conversationCache.clear(userId, conversationId);
  }

  private async getUserConversationMessages(
    userId: string,
    conversationId: string,
    limit: number = RECENT_CONVERSATION_MESSAGE_LIMIT
  ): Promise<Message[] | undefined> {
    const cachedMessages = await this.conversationCache.get(userId, conversationId);
    if (cachedMessages && cachedMessages.length > 0) {
      return cachedMessages;
    }

    this.loggerService.info(`No conversations found for user: ${userId}, conversation: ${conversationId}`);

    try {
      const conversationMessages: Message[] = await this.messageService.getMessages(conversationId, { limit });
      const chatMessages: Message[] = conversationMessages;

      await this.conversationCache.set(userId, conversationId, chatMessages);

      return (chatMessages && chatMessages.length > 0) ? chatMessages : undefined;
    } catch (error) {
      this.loggerService.error("Failed to load canonical conversation context");
      throw error;
    }
  }

  private async createConversationMessages(
    userId: string,
    conversationId: string,
  ): Promise<Message[]> {
    this.loggerService.info(`Creating conversation messages for user: ${userId}, conversation: ${conversationId}`);
    const conversationMessages: Message[] = [];
    await this.conversationCache.set(userId, conversationId, conversationMessages);

    return conversationMessages;
  }
}
