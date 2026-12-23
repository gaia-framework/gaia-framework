import type { MessagePage, PageQuery } from '../../../domain/models/messages/MessagePage.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import { Message } from "../../../domain/models/messages/Message.js";
import type { RunExecutionAuthority } from '../../../domain/models/runs/RunExecutionSettings.js';

/**
 * Interface representing the Data Access Object (DAO) for messages.
 * Provides methods to interact with the message persistence layer.
 */
export interface MessageDao {
  saveForRun(message: Message, run: Run, captureOwnerTurn?: true): Promise<Message>;

  /**
   * Saves a message to the persistence layer.
   * 
   * @param messageData - The message data to be saved.
   * @returns A promise that resolves to the saved message.
   */
  save(messageData: Message, authority?: RunExecutionAuthority): Promise<Message>;

  updateContent(messageId: string, content: Message['content']): Promise<Message | null>;

  /**
   * Deletes all messages associated with a specific conversation.
   * 
   * @param conversationId - The ID of the conversation whose messages are to be deleted.
   * @returns A promise that resolves when the messages are deleted.
   */
  deleteMessages(conversationId: string): Promise<void>;

  /**
   * Retrieves messages associated with a specific conversation.
   * 
   * @param conversationId - The ID of the conversation whose messages are to be retrieved.
   * @param filters - Optional filters to apply when retrieving messages.
   * @returns A promise that resolves to an array of messages.
   */
  getPage(conversationId: string, userId: string, input: PageQuery): Promise<MessagePage>;
  getMessages(conversationId: string, filters?: any): Promise<Message[]>;

  getPlainTextHistory?(conversationId: string, accept: (message: Message) => boolean): Promise<Message[] | undefined>;

  getLatestSequence(conversationId: string): Promise<number | null>;

  getLatestSequences(conversationIds: string[]): Promise<Map<string, number>>;

  getMessage(messageId: string): Promise<Message | null>;
}
