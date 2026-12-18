import { Conversation, ConversationActivityType } from "../../../models/conversation/Conversation.js";
import { ConversationFilterParams } from "../../../params/conversations/ConversationFilterParams.js";

/**
 * Interface representing a repository for managing conversations.
 */
export interface ConversationRepository {
  /**
   * Saves a conversation.
   * @param conversation - The conversation to save.
   * @returns A promise that resolves to the saved conversation.
   */
  saveConversation(
    conversation: Conversation,
    instructions?: string | null,
  ): Promise<Conversation>;

  /**
   * Deletes a conversation by its ID.
   * @param id - The ID of the conversation to delete.
   * @returns A promise that resolves to the deleted conversation.
   */
  deleteConversation(id: string): Promise<void>;

  getConversation(filters: ConversationFilterParams): Promise<Conversation | null>;

  /**
   * Retrieves a conversation by its ID.
   * @param id - The ID of the conversation to retrieve.
   * @returns A promise that resolves to the retrieved conversation.
   */
  getConversationById(id: string): Promise<Conversation>;

  bindSourceServiceIfUnbound(id: string, serviceUserId: string): Promise<boolean>;

  /**
   * Retrieves all conversations for a specific user by the user's ID.
   * @param id - The ID of the user whose conversations to retrieve.
   * @returns A promise that resolves to an array of conversations.
   */
  getConversationsByUser(id: string): Promise<Conversation[]>;

  updateConversationActivity(
    id: string,
    lastActivityAt: Date,
    lastActivityType?: ConversationActivityType,
  ): Promise<void>;

  /**
   * Updates the title of a conversation.
   * @param id - The ID of the conversation to update.
   * @param title - The new title of the conversation.
   * @returns A promise that resolves to the updated conversation.
   */
  updateConversation(
    id: string,
    title?: string,
    model?: string,
    instructions?: string | null,
    ownerUserId?: string,
    delegation?: Conversation['delegation'] | null,
    fresh?: boolean,
    workUpdates?: 'inherit' | 'on_request',
  ): Promise<Conversation>;
}
