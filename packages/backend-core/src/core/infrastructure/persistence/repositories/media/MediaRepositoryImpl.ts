import { inject, injectable } from "inversify";
import { MediaDao } from "../../dao/MediaDao.js";
import { Media } from "../../../../domain/models/media/Media.js";
import CoreTypes from "../../../di/types.js";
import {
  MediaRepository,
  type MediaDeletionOptions,
  type MediaListQuery,
  type MediaPage,
  type MediaOrphanDeletionClaim,
  type MediaUploadClaimInput,
  type MediaUploadClaimResult,
  type MediaUploadFailureCategory,
} from "../../../../domain/ports/repositories/media/MediaRepository.js";

@injectable()
export class MediaRepositoryImpl implements MediaRepository {
  constructor(
    @inject(CoreTypes.MediaDao) private readonly mediaDao: MediaDao
  ) {}

  createOrClaimUpload(input: MediaUploadClaimInput): Promise<MediaUploadClaimResult> {
    return this.mediaDao.createOrClaimMediaUpload(input);
  }

  renewUploadLease(id: string, leaseToken: string, leaseExpiresAt: Date): Promise<boolean> {
    return this.mediaDao.renewMediaUploadLease(id, leaseToken, leaseExpiresAt);
  }

  completeUpload(id: string, leaseToken: string): Promise<Media | null> {
    return this.mediaDao.completeMediaUpload(id, leaseToken);
  }

  recordUploadFailure(
    id: string,
    leaseToken: string,
    errorCategory: MediaUploadFailureCategory,
  ): Promise<boolean> {
    return this.mediaDao.recordMediaUploadFailure(id, leaseToken, errorCategory);
  }

  getAll(): Promise<Media[]> {
    return this.mediaDao.getAllMedia();
  }

  findById(id: string): Promise<Media | null> {
    return this.mediaDao.getMedia(id);
  }

  findByIds(ids: string[]): Promise<Media[]> {
    return this.mediaDao.getMediaByIds(ids);
  }

  findByIdForUser(id: string, userId: string): Promise<Media | null> {
    return this.mediaDao.getMediaForUser(id, userId);
  }

  findByIdsForUser(ids: string[], userId: string): Promise<Media[]> {
    return this.mediaDao.getMediaByIdsForUser(ids, userId);
  }

  findByUserId(userId: string): Promise<Media[]> {
    return this.mediaDao.getMediaByUserId(userId);
  }

  list(query: MediaListQuery): Promise<MediaPage> {
    return this.mediaDao.listMedia(query);
  }

  updateGenerationDetails(
    id: string,
    details: Pick<Media, 'prompt' | 'generationModel'>,
  ): Promise<Media> {
    return this.mediaDao.updateMediaGenerationDetails(id, details);
  }

  setListed(id: string, userId: string, listed: boolean): Promise<Media | null> {
    return this.mediaDao.setMediaListed(id, userId, listed);
  }

  activateStagedConnectedDeviceMedia(id: string, userId: string, listed = true): Promise<Media | null> {
    return this.mediaDao.activateStagedConnectedDeviceMedia(id, userId, listed);
  }

  claimDeletion(id: string, userId: string, options?: MediaDeletionOptions): Promise<Media | null> {
    return this.mediaDao.claimMediaDeletion(id, userId, options);
  }

  claimOrphanDeletions(olderThan: Date, limit: number): Promise<MediaOrphanDeletionClaim[]> {
    return this.mediaDao.claimOrphanMediaDeletions(olderThan, limit);
  }

  findDeletionPending(limit: number): Promise<Media[]> {
    return this.mediaDao.getDeletionPendingMedia(limit);
  }

  completeDeletion(id: string): Promise<void> {
    return this.mediaDao.completeMediaDeletion(id);
  }

  countReferences(id: string): Promise<number> {
    return this.mediaDao.countMediaReferences(id);
  }

}
