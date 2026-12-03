import type { Media } from '../../../domain/models/media/Media.js';

export interface MediaDeliveryUrl {
  url: string;
  expiresAt: Date;
}

export interface MediaDeliveryService {
  createDeliveryUrl(media: Media): Promise<MediaDeliveryUrl>;
}
