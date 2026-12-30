import { Media } from "../../../models/media/Media.js";

export type MediaSortOrder = 'newest' | 'oldest';

export interface MediaListQuery {
  userId: string;
  listedOnly?: boolean;
  type?: Media['type'];
  origin?: Media['origin'];
  query?: string;
  sort: MediaSortOrder;
  limit: number;
  cursor?: { createdAt: Date; id: string } | null;
}

export interface MediaPage {
  items: Media[];
  hasMore: boolean;
}

export type MediaUploadClaimResult =
  | { state: 'claimed'; media: Media; leaseToken: string }
  | { state: 'ready'; media: Media }
  | { state: 'busy'; media: Media; retryAt: Date }
  | { state: 'deletion_pending'; media: Media };

export interface MediaUploadClaimInput {
  media: Media;
  leaseToken: string;
  now: Date;
  leaseDurationMs: number;
}

export type MediaUploadFailureCategory =
  | 'cancelled'
  | 'lease_lost'
  | 'object_conflict'
  | 'storage_unavailable';

export interface MediaOrphanDeletionClaim {
  media: Media;
  reason: 'abandoned_upload' | 'unreferenced_ready';
}

export interface MediaDeletionOptions {
  /** Claim only if still absent from the library at deletion time. */
  unlistedOnly?: boolean;
}

export class MediaInUseError extends Error {
  constructor(readonly mediaId: string) {
    super('Media is still referenced by durable content');
    this.name = 'MediaInUseError';
  }
}

/**
 * Interface for media repository operations.
 * Provides methods to perform CRUD operations on media entities.
 */
export interface MediaRepository {
  createOrClaimUpload(input: MediaUploadClaimInput): Promise<MediaUploadClaimResult>;
  renewUploadLease(id: string, leaseToken: string, leaseExpiresAt: Date): Promise<boolean>;
  completeUpload(id: string, leaseToken: string): Promise<Media | null>;
  recordUploadFailure(
    id: string,
    leaseToken: string,
    errorCategory: MediaUploadFailureCategory,
  ): Promise<boolean>;

  /**
   * Retrieves all media entities.
   * @returns A promise that resolves to an array of media entities.
   */
  getAll(): Promise<Media[]>;

  /**
   * Finds a media entity by its ID.
   * @param id - The ID of the media entity to find.
   * @returns A promise that resolves to the media entity, or null if not found.
   */
  findById(id: string): Promise<Media | null>;
  findByIds(ids: string[]): Promise<Media[]>;
  findByIdForUser(id: string, userId: string): Promise<Media | null>;
  findByIdsForUser(ids: string[], userId: string): Promise<Media[]>;

  /** Finds all media owned by a user. */
  findByUserId(userId: string): Promise<Media[]>;
  list(query: MediaListQuery): Promise<MediaPage>;

  updateGenerationDetails(
    id: string,
    details: Pick<Media, 'prompt' | 'generationModel'>,
  ): Promise<Media>;
  setListed(id: string, userId: string, listed: boolean): Promise<Media | null>;
  activateStagedConnectedDeviceMedia(id: string, userId: string, listed?: boolean): Promise<Media | null>;
  claimDeletion(id: string, userId: string, options?: MediaDeletionOptions): Promise<Media | null>;
  claimOrphanDeletions(olderThan: Date, limit: number): Promise<MediaOrphanDeletionClaim[]>;
  findDeletionPending(limit: number): Promise<Media[]>;
  completeDeletion(id: string): Promise<void>;
  countReferences(id: string): Promise<number>;

}
