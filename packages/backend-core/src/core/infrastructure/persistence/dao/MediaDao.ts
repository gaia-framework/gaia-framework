import { Media } from "../../../domain/models/media/Media.js";
import type {
  MediaDeletionOptions,
  MediaListQuery,
  MediaPage,
  MediaOrphanDeletionClaim,
  MediaUploadClaimInput,
  MediaUploadClaimResult,
  MediaUploadFailureCategory,
} from "../../../domain/ports/repositories/media/MediaRepository.js";

/**
 * Interface representing the Data Access Object (DAO) for media entities.
 * Provides persistence operations for the explicit media lifecycle.
 */
export interface MediaDao {
  createOrClaimMediaUpload(input: MediaUploadClaimInput): Promise<MediaUploadClaimResult>;
  renewMediaUploadLease(id: string, leaseToken: string, leaseExpiresAt: Date): Promise<boolean>;
  completeMediaUpload(id: string, leaseToken: string): Promise<Media | null>;
  recordMediaUploadFailure(
    id: string,
    leaseToken: string,
    errorCategory: MediaUploadFailureCategory,
  ): Promise<boolean>;

  /**
   * Retrieves all media entities from the database.
   * @returns A promise that resolves to an array of media entities.
   */
  getAllMedia(): Promise<Media[]>;

  /**
   * Retrieves a media entity by its ID.
   * @param id - The ID of the media entity to be retrieved.
   * @returns A promise that resolves to the media entity if found, or null if not found.
   */
  getMedia(id: string): Promise<Media | null>;
  getMediaByIds(ids: string[]): Promise<Media[]>;
  getMediaForUser(id: string, userId: string): Promise<Media | null>;
  getMediaByIdsForUser(ids: string[], userId: string): Promise<Media[]>;

  /** Retrieves all media owned by a user. */
  getMediaByUserId(userId: string): Promise<Media[]>;
  listMedia(query: MediaListQuery): Promise<MediaPage>;

  updateMediaGenerationDetails(
    id: string,
    details: Pick<Media, 'prompt' | 'generationModel'>,
  ): Promise<Media>;
  setMediaListed(id: string, userId: string, listed: boolean): Promise<Media | null>;
  activateStagedConnectedDeviceMedia(id: string, userId: string, listed?: boolean): Promise<Media | null>;
  claimMediaDeletion(id: string, userId: string, options?: MediaDeletionOptions): Promise<Media | null>;
  claimOrphanMediaDeletions(olderThan: Date, limit: number): Promise<MediaOrphanDeletionClaim[]>;
  getDeletionPendingMedia(limit: number): Promise<Media[]>;
  completeMediaDeletion(id: string): Promise<void>;
  countMediaReferences(id: string): Promise<number>;

}
