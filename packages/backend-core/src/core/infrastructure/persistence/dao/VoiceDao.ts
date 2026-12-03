import { UserVoice } from "../../../domain/models/voices/UserVoice.js";

/**
 * Interface representing the Data Access Object (DAO) for voices.
 * Provides methods for saving, retrieving, updating, and deleting voice entities.
 */
export interface VoiceDao {
  reserveVoiceName(userId: string, name: string, reservationId: string): Promise<boolean>;

  releaseVoiceName(reservationId: string): Promise<void>;

  /**
   * Saves a voice entity to the database.
   * @param voice - The voice entity to be saved.
   * @returns A promise that resolves to the saved voice entity.
   */
  saveVoice(voice: UserVoice): Promise<UserVoice>;

  /**
   * Retrieves a voice entity by its internal ID.
   * @param id - The internal voice ID.
   * @returns A promise that resolves to the voice entity if found, or null if not found.
   */
  getVoiceById(id: string): Promise<UserVoice | null>;

  /**
   * Retrieves all voice entities for a specific user.
   * @param userId - The ID of the user associated with the voices.
   * @returns A promise that resolves to an array of voice entities.
   */
  getVoicesByUser(userId: string): Promise<UserVoice[]>;

  /**
   * Retrieves all voice entities for a specific provider/platform.
   * @param provider - The provider/platform name.
   * @returns A promise that resolves to an array of voice entities.
   */
  getVoicesByProvider(provider: string): Promise<UserVoice[]>;

  /**
   * Retrieves a voice entity by its external provider ID and provider name.
   * @param provider - The provider/platform name.
   * @param externalVoiceId - The external voice ID from the provider.
   * @returns A promise that resolves to the voice entity if found, or null if not found.
   */
  getVoiceByExternalId(provider: string, externalVoiceId: string): Promise<UserVoice | null>;

  /**
   * Retrieves a voice entity by its name and user ID.
   * @param name - The name of the voice.
   * @param userId - The ID of the user associated with the voice.
   * @returns A promise that resolves to the voice entity if found, or null if not found.
   */
  getVoiceByNameAndUserId(name: string, userId: string): Promise<UserVoice | null>;

  /**
   * Updates metadata for a voice entity.
   * @param id - The internal voice ID.
   * @param updates - Partial updates to the UserVoice object.
   * @returns A promise that resolves to the updated voice entity, or null if not found.
   */
  updateVoice(id: string, updates: Partial<UserVoice>): Promise<UserVoice | null>;

  /**
   * Deletes a voice entity by its internal ID.
   * @param id - The internal voice ID.
   * @returns A promise that resolves when the voice entity is deleted.
   */
  deleteVoice(id: string): Promise<void>;
}
