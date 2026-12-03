import { Assistant } from "../../../models/assistants/Assistant.js";

/**
 * Interface representing a repository for managing assistants.
 */
export default interface AssistantRepository {
  /**
   * Retrieves an assistant by its ID.
   * @param id - The unique identifier of the assistant.
   * @returns A promise that resolves to the assistant data, or null when absent.
   */
  getAssistantForUser(id: string, userId: string): Promise<Assistant | null>;

  /**
   * Saves an assistant to the repository.
   * @param assistant - The assistant object to be saved.
   * @returns A promise that resolves when the assistant is saved.
   */
  saveAssistant(assistant: Assistant, instructions?: string): Promise<Assistant>;

  /**
   * Deletes an assistant from the repository by its ID.
   * @param id - The unique identifier of the assistant to be deleted.
   * @returns A promise that resolves when the assistant is deleted.
   */
  deleteAssistant(id: string, userId: string): Promise<boolean>;

  /**
   * Lists all assistants in the repository.
   * @returns A promise that resolves to an array of assistants.
   */
  listAssistantsForUser(userId: string): Promise<Assistant[]>;
}
