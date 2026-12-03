import { UserVoice } from "../../../models/voices/UserVoice.js";

/**
 * Interface for managing voices in the repository.
 * Stores metadata about voices created for users, including provider/platform and external IDs.
 */
export interface VoiceRepository {
  /** Atomically reserves an owner/name before paid creation; false means another request owns it. */
  reserveVoiceName(userId: string, name: string, reservationId: string): Promise<boolean>;

  /** Releases only the caller's reservation, never another in-flight creation. */
  releaseVoiceName(reservationId: string): Promise<void>;

  /**
   * Saves a voice entry to the repository.
   * @param voice - The user voice metadata to save.
   * @returns A promise that resolves to the saved UserVoice.
   */
  saveVoice(voice: UserVoice): Promise<UserVoice>;

  /**
   * Retrieves a voice by its internal ID.
   * @param id - The internal voice ID.
   * @returns A promise that resolves to the UserVoice, or null if not found.
   */
  getVoiceById(id: string): Promise<UserVoice | null>;

  /**
   * Retrieves all voices for a specific user.
   * @param userId - The ID of the user.
   * @returns A promise that resolves to an array of UserVoice objects.
   */
  getVoicesByUser(userId: string): Promise<UserVoice[]>;

  /**
   * Retrieves all voices for a specific provider/platform.
   * @param provider - The provider/platform name.
   * @returns A promise that resolves to an array of UserVoice objects.
   */
  getVoicesByProvider(provider: string): Promise<UserVoice[]>;

  /**
   * Retrieves a voice by its external provider ID and provider name.
   * @param provider - The provider/platform name.
   * @param externalVoiceId - The external voice ID from the provider.
   * @returns A promise that resolves to the UserVoice, or null if not found.
   */
  getVoiceByExternalId(provider: string, externalVoiceId: string): Promise<UserVoice | null>;

  /**
   * Retrieves a voice by its name and user ID.
   * @param name - The voice name.
   * @param userId - The user ID.
   * @returns A promise that resolves to the UserVoice, or null if not found.
   */
  getVoiceByNameAndUserId(name: string, userId: string): Promise<UserVoice | null>;

  /**
   * Updates metadata for a voice.
   * @param id - The internal voice ID.
   * @param updates - Partial updates to the UserVoice object.
   * @returns A promise that resolves to the updated UserVoice, or null if not found.
   */
  updateVoice(id: string, updates: Partial<UserVoice>): Promise<UserVoice | null>;

  /**
   * Deletes a voice by its internal ID.
   * @param id - The internal voice ID.
   * @returns A promise that resolves when the voice is deleted.
   */
  deleteVoice(id: string): Promise<void>;
}
