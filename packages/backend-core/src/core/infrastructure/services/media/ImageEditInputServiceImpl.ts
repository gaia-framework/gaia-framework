import { createHash } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import sharp from 'sharp';
import CoreTypes from '../../di/types.js';
import type { ImageEditInputService, ImageEditScope } from '../../../application/services/media/ImageEditingAppService.js';
import type { MediaRepository } from '../../../domain/ports/repositories/media/MediaRepository.js';
import type { ObjectStorageService } from '../../../domain/ports/services/storage/ObjectStorageService.js';
import type { Media } from '../../../domain/models/media/Media.js';
import { ImageEditingError, type ImageEditLimits } from '../../../domain/models/images/ImageEditing.js';
import { collectImageReferences } from '../../../domain/services/media/ImageReferencePolicy.js';

@injectable()
export class ImageEditInputServiceImpl implements ImageEditInputService {
  constructor(@inject(CoreTypes.MediaRepository) private readonly media: MediaRepository,
    @inject(CoreTypes.ObjectStorageService) private readonly storage: ObjectStorageService,
    @inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  async authorize(userId: string, ids: string[], scope?: ImageEditScope): Promise<Media[]> {
    const rows = await this.media.findByIdsForUser(ids, userId);
    const ordered = ids.map(id => rows.find(row => row.id === id));
    if (ordered.some(row => !row || row.status !== 'ready' || row.type !== 'image')) throw unavailable();
    if (scope) await this.authorizeScope(userId, ids, scope);
    return ordered as Media[];
  }

  private async authorizeScope(userId: string, ids: string[], scope: ImageEditScope) {
    const run = await this.db('runs').where({ id: scope.runId, userId, conversationId: scope.conversationId }).first('id');
    if (!run) throw unavailable();
    const messages = await this.db('messages').select('content').where({ conversationId: scope.conversationId })
      .whereIn('id', [...scope.messageIds]);
    const outputs = await this.db('tool_invocations').select('displayResult')
      .where({ runId: scope.runId, conversationId: scope.conversationId, status: 'completed' }).limit(100);
    const allowed = new Set<string>();
    for (const row of messages) for (const image of collectImageReferences(parseStored(row.content))) allowed.add(image.mediaId);
    for (const row of outputs) for (const image of collectImageReferences(parseStored(row.displayResult))) allowed.add(image.mediaId);
    if (ids.some(id => !allowed.has(id))) throw unavailable();
  }

  async read(media: Media[], limits: ImageEditLimits, signal: AbortSignal) {
    if (media.some(item => item.fileSize <= 0 || item.fileSize > limits.maxInputBytes)
      || media.reduce((sum, item) => sum + item.fileSize, 0) > limits.maxTotalInputBytes) {
      throw new ImageEditingError('image_edit_input_limit', 'The selected images exceed GAIA image editing byte limits.');
    }
    const images = [];
    let total = 0;
    for (const item of media) {
      signal.throwIfAborted();
      const data = await this.storage.getObject({ bucket: item.bucket, key: item.key }, { maxBytes: limits.maxInputBytes, abortSignal: signal });
      total += data.length;
      if (data.length !== item.fileSize || total > limits.maxTotalInputBytes
        || createHash('sha256').update(data).digest('hex') !== item.contentHash) throw unavailable();
      const decoder = sharp(data, { limitInputPixels: limits.maxInputPixels, animated: true });
      const info = await decoder.metadata().catch(() => { throw invalidFormat(); });
      if (!info.format || !['png', 'jpeg', 'webp'].includes(info.format) || (info.pages ?? 1) !== 1
        || item.mimeType !== `image/${info.format}`) throw invalidFormat();
      await decoder.stats().catch(() => { throw invalidFormat(); });
      signal.throwIfAborted();
      images.push({ data, mimeType: item.mimeType });
    }
    return images;
  }
}

function parseStored(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); }
  catch { return undefined; } // Malformed stored content cannot authorize an image reference.
}
function unavailable() { return new ImageEditingError('image_edit_source_unavailable', 'An image is unavailable or outside this request’s authorized image selection.', 404); }
function invalidFormat() { return new ImageEditingError('image_edit_invalid_image', 'Image editing requires a valid, non-animated PNG, JPEG, or WebP within the pixel limit.'); }
