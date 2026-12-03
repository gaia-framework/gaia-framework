import { Assistant } from "../../../domain/models/assistants/Assistant.js";

/**
 * Interface representing the Data Access Object (DAO) for managing assistants.
 */
export interface AssistantDao {
  /**
   * Retrieves an assistant by its unique identifier.
   * @param id - The unique identifier of the assistant.
   * @returns A promise that resolves to the assistant, or null when it does not exist.
   */
  getAssistantForUser(id: string, userId: string): Promise<Assistant | null>;

  /**
   * Saves an assistant to the persistence layer.
   * @param assistant - The assistant object to be saved.
   * @returns A promise that resolves when the assistant is saved.
   */
  saveAssistant(assistant: Assistant, instructions?: string): Promise<Assistant>;

  /**
   * Deletes an assistant by its unique identifier.
   * @param id - The unique identifier of the assistant to be deleted.
   * @returns A promise that resolves when the assistant is deleted.
   */
  deleteAssistant(id: string, userId: string): Promise<boolean>;

  /**
   * Lists all assistants.
   * @returns A promise that resolves to an array of assistants.
   */
  listAssistantsForUser(userId: string): Promise<Assistant[]>;
}
