import { inject, injectable, optional } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { Media } from '../../../domain/models/media/Media.js';
import type { ObjectStorageService } from '../../../domain/ports/services/storage/ObjectStorageService.js';
import type { SignedBlobContentService } from '../../../domain/ports/services/storage/SignedBlobContentService.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { MediaDeliveryService, MediaDeliveryUrl } from './MediaDeliveryService.js';

@injectable()
export class MediaDeliveryServiceImpl implements MediaDeliveryService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.ObjectStorageService) private readonly objectStorage: ObjectStorageService,
    @inject(CoreTypes.SignedBlobContentService) @optional()
    private readonly signedContent?: SignedBlobContentService,
  ) {}

  async createDeliveryUrl(media: Media): Promise<MediaDeliveryUrl> {
    if (media.status !== 'ready') throw new Error('Media is not available for delivery');
    if (this.configService.getString('objectStorage.provider') === 'filesystem') {
      if (!this.signedContent) throw new Error('Filesystem media delivery is unavailable');
      return this.signedContent.createSignedContentUrl(media.id);
    }
    const ttlSeconds = this.configService.getNumber('objectStorage.delivery.signedUrlTtlSeconds');
    return this.objectStorage.createSignedReadUrl({ key: media.key, bucket: media.bucket }, ttlSeconds);
  }
}
