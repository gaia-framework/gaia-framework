import type { MessagePage, PageQuery } from '../../../models/messages/MessagePage.js';
import { Message } from "../../../models/messages/Message.js";
import type { RunExecutionAuthority } from '../../../models/runs/RunExecutionSettings.js';

/**
 * Interface for message repository operations.
 */
export interface MessageRepository {
  /**
   * Saves a message to the repository.
   * @param message - The message to be saved.
   * @returns A promise that resolves to the saved message.
   */
  save(message: Message, authority?: RunExecutionAuthority): Promise<Message>;

  updateContent(messageId: string, content: Message['content']): Promise<Message | null>;

  /**
   * Deletes all messages in a conversation.
   * @param conversationId - The ID of the conversation whose messages are to be deleted.
   * @returns A promise that resolves when the messages are deleted.
   */
  deleteMessages(conversationId: string): Promise<void>;

  /**
   * Retrieves messages from a conversation.
   * @param conversationId - The ID of the conversation whose messages are to be retrieved.
   * @param filters - Optional filters to apply to the message retrieval.
   * @returns A promise that resolves to an array of messages.
   */
  getPage(conversationId: string, userId: string, input: PageQuery): Promise<MessagePage>;
  getMessages(conversationId: string, filters?: any): Promise<Message[]>;

  /** Read newest first in one snapshot until accept returns false. Undefined requests full projection. */
  getPlainTextHistory?(conversationId: string, accept: (message: Message) => boolean): Promise<Message[] | undefined>;

  getLatestSequence(conversationId: string): Promise<number | null>;

  getLatestSequences(conversationIds: string[]): Promise<Map<string, number>>;

  /**
   * Retrieves a single message by its ID.
   * @param messageId - The ID of the message to retrieve.
   * @returns A promise that resolves to the message if found, or null if not found.
   */
  getMessage(messageId: string): Promise<Message | null>;
}
