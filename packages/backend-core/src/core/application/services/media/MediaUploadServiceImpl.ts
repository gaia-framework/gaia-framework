import { randomUUID } from 'node:crypto';
import { inject, injectable, optional } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { ContentMediaStorageError } from '../../../domain/errors/ContentMediaStorageError.js';
import type { Media } from '../../../domain/models/media/Media.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import type {
  MediaRepository,
  MediaUploadClaimResult,
  MediaUploadFailureCategory,
} from '../../../domain/ports/repositories/media/MediaRepository.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import type { ObjectStoragePutOptions, ObjectStorageService } from '../../../domain/ports/services/storage/ObjectStorageService.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import { startLeaseHeartbeat } from '../../../../shared/runtime/leases/LeaseHeartbeat.js';
import type { MediaUploadService, StoreMediaUploadInput } from './MediaUploadService.js';

@injectable()
export class MediaUploadServiceImpl implements MediaUploadService {
  constructor(
    @inject(CoreTypes.MediaRepository) private readonly mediaRepository: MediaRepository,
    @inject(CoreTypes.ObjectStorageService) private readonly objectStorage: ObjectStorageService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) @optional() private readonly metricsService?: MetricsService,
  ) {}

  async store(input: StoreMediaUploadInput): Promise<Media> {
    input.abortSignal?.throwIfAborted();
    const fileSize = this.fileSize(input);
    const options = this.objectOptions(input);
    const location = this.objectStorage.resolveObjectLocation(options);
    const now = new Date();
    const media: Media = {
      id: randomUUID(),
      userId: input.userId,
      type: input.type,
      mimeType: input.mimeType,
      fileName: input.displayFileName ?? `${input.fileName}.${input.extension}`,
      bucket: location.bucket,
      key: location.key,
      contentHash: input.contentHash,
      fileSize,
      origin: input.origin,
      metadata: input.metadata ?? null,
      duration: input.duration ?? null,
      resolution: input.resolution ?? null,
      prompt: input.prompt ?? null,
      generationModel: input.generationModel ?? null,
      listedAt: input.listedAt,
      status: 'upload_pending',
      referenceState: input.referenceState,
      uploadLeaseToken: null,
      uploadLeaseExpiresAt: null,
      uploadAttempts: 0,
      lastUploadError: null,
      createdAt: now,
      updatedAt: now,
    };

    const deadline = Date.now() + this.contentionWaitMs();
    let contentionObserved = false;
    while (true) {
      input.abortSignal?.throwIfAborted();
      const leaseToken = randomUUID();
      const claim = await this.mediaRepository.createOrClaimUpload({
        media,
        leaseToken,
        now: new Date(),
        leaseDurationMs: this.leaseDurationMs(),
      });
      if (claim.state === 'ready') {
        this.metricsService?.incrementCounter('media_upload_intent_total', 1, { outcome: 'ready_reused' });
        return claim.media;
      }
      if (claim.state === 'claimed') {
        this.metricsService?.incrementCounter('media_upload_intent_total', 1, {
          outcome: claim.media.uploadAttempts > 1 ? 'lease_reclaimed' : 'created',
        });
        return await this.uploadClaim(claim, input, options);
      }
      if (claim.state === 'deletion_pending') {
        throw new ContentMediaStorageError('Media upload cleanup is still in progress');
      }
      if (!contentionObserved) {
        contentionObserved = true;
        this.metricsService?.incrementCounter('media_upload_intent_total', 1, { outcome: 'contended' });
      }
      if (Date.now() >= deadline) {
        throw new ContentMediaStorageError('Media upload is still in progress');
      }
      await this.wait(Math.min(this.pollIntervalMs(), Math.max(1, claim.retryAt.getTime() - Date.now())), input.abortSignal);
    }
  }

  private async uploadClaim(
    claim: Extract<MediaUploadClaimResult, { state: 'claimed' }>,
    input: StoreMediaUploadInput,
    options: ObjectStoragePutOptions,
  ): Promise<Media> {
    const heartbeat = startLeaseHeartbeat({
      targetIds: [claim.media.id],
      leaseDurationMs: this.leaseDurationMs(),
      renew: async (_ids, expiresAt) => {
        try {
          const renewed = await this.mediaRepository.renewUploadLease(
            claim.media.id,
            claim.leaseToken,
            expiresAt,
          );
          this.metricsService?.incrementCounter('media_upload_lease_renewal_total', 1, {
            outcome: renewed ? 'renewed' : 'lost',
          });
          return renewed ? 1 : 0;
        } catch (error) {
          this.metricsService?.incrementCounter('media_upload_lease_renewal_total', 1, {
            outcome: 'unavailable',
          });
          throw error;
        }
      },
      lostError: 'Media upload lease was lost',
      renewalError: 'Media upload lease could not be renewed',
    });
    const abortSignal = input.abortSignal
      ? AbortSignal.any([input.abortSignal, heartbeat.signal])
      : heartbeat.signal;
    try {
      const location = { bucket: claim.media.bucket, key: claim.media.key };
      if (input.stagedFile) {
        await this.objectStorage.ensureFile(
          location,
          input.stagedFile.path,
          input.stagedFile.size,
          { ...options, abortSignal },
        );
      } else {
        await this.objectStorage.ensureObject(
          location,
          input.buffer as Buffer,
          { ...options, abortSignal },
        );
      }
      abortSignal.throwIfAborted();
      await heartbeat.assertOwned();
      const completed = await this.mediaRepository.completeUpload(claim.media.id, claim.leaseToken);
      if (!completed) throw new Error('Media upload lease was lost before completion');
      heartbeat.release(claim.media.id);
      this.metricsService?.incrementCounter('media_upload_attempt_total', 1, { outcome: 'completed' });
      return completed;
    } catch (cause) {
      const category = this.failureCategory(cause, input.abortSignal, heartbeat.signal);
      await this.mediaRepository.recordUploadFailure(
        claim.media.id,
        claim.leaseToken,
        category,
      ).catch(() => {
        this.loggerService.warn('[MediaUploadService] Upload failure state could not be recorded', {
          category: 'database_unavailable',
        });
      });
      this.metricsService?.incrementCounter('media_upload_attempt_total', 1, { outcome: category });
      if (input.abortSignal?.aborted) throw input.abortSignal.reason;
      throw new ContentMediaStorageError(undefined, {
        cause: cause instanceof Error ? cause : undefined,
      });
    } finally {
      await heartbeat.stop().catch(() => undefined);
    }
  }

  private objectOptions(input: StoreMediaUploadInput): ObjectStoragePutOptions {
    return {
      path: input.path,
      fileName: input.fileName,
      extension: input.extension,
      contentType: input.mimeType,
      contentDisposition: input.contentDisposition,
      contentHash: input.contentHash,
      abortSignal: input.abortSignal,
    };
  }

  private fileSize(input: StoreMediaUploadInput): number {
    const hasBuffer = Buffer.isBuffer(input.buffer);
    const hasStagedFile = input.stagedFile !== undefined;
    if (hasBuffer === hasStagedFile) {
      throw new TypeError('Exactly one media upload source is required');
    }
    const size = hasBuffer ? (input.buffer as Buffer).length : input.stagedFile!.size;
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new TypeError('Media upload size is invalid');
    }
    return size;
  }

  private failureCategory(
    cause: unknown,
    callerSignal: AbortSignal | undefined,
    leaseSignal: AbortSignal,
  ): MediaUploadFailureCategory {
    if (callerSignal?.aborted) return 'cancelled';
    if (leaseSignal.aborted) return 'lease_lost';
    if (cause instanceof Error && /conflict|does not match/i.test(cause.message)) return 'object_conflict';
    return 'storage_unavailable';
  }

  private leaseDurationMs(): number {
    return this.configService.getOptionalNumber('objectStorage.upload.leaseDurationMs') ?? 120_000;
  }

  private contentionWaitMs(): number {
    return this.configService.getOptionalNumber('objectStorage.upload.contentionWaitMs') ?? 30_000;
  }

  private pollIntervalMs(): number {
    return this.configService.getOptionalNumber('objectStorage.upload.pollIntervalMs') ?? 200;
  }

  private async wait(delayMs: number, signal?: AbortSignal): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      if (!signal) {
        const timer = setTimeout(resolve, delayMs);
        timer.unref?.();
        return;
      }
      const finish = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const timer = setTimeout(finish, delayMs);
      timer.unref?.();
      const abort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        reject(signal.reason);
      };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  }
}
