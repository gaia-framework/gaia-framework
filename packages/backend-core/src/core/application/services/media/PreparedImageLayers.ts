import { createHash } from 'node:crypto';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { LayerizationOptions } from '../../../domain/ports/ai/images/ImageLayerizationProvider.js';
import type { ImageEditOperationRepository } from '../../../domain/ports/repositories/media/ImageEditOperationRepository.js';
import type { MediaRepository } from '../../../domain/ports/repositories/media/MediaRepository.js';
import type { ObjectStorageService } from '../../../domain/ports/services/storage/ObjectStorageService.js';
import { ImageEditingError, type ImageEditResult } from '../../../domain/models/images/ImageEditing.js';
import type { ImageEditingAppService, ImageEditInputService, ImageEditScope } from './ImageEditingAppService.js';
import type { MediaUploadService } from './MediaUploadService.js';
import { ImageSourceGenerationService } from './ImageSourceGenerationService.js';

const maxBytes = 18 * 1024 ** 2;
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

function unavailable() {
  return new ImageEditingError('layers_unavailable', 'This layer document is unavailable for the selected image.', 404);
}

/** Keep the document out of model context. The durable tool result references a private, unlisted object. */
@injectable()
export class PreparedImageLayers {
  constructor(
    @inject(ImageSourceGenerationService) private readonly sources: ImageSourceGenerationService,
    @inject(CoreTypes.ImageEditInputService) private readonly inputs: ImageEditInputService,
    @inject(CoreTypes.ImageEditingAppService) private readonly editing: ImageEditingAppService,
    @inject(CoreTypes.ImageEditOperationRepository) private readonly operations: ImageEditOperationRepository,
    @inject(CoreTypes.MediaUploadService) private readonly uploads: MediaUploadService,
    @inject(CoreTypes.MediaRepository) private readonly media: MediaRepository,
    @inject(CoreTypes.ObjectStorageService) private readonly storage: ObjectStorageService,
  ) {}

  models() {
    return this.sources.layerModels();
  }

  async open(userId: string, sourceId: string, documentId: string, signal: AbortSignal) {
    if (!this.editing.getCapabilities().enabled) throw unavailable();
    const [source] = await this.inputs.authorize(userId, [sourceId]);
    const file = await this.media.findByIdForUser(documentId, userId);
    if (!file || file.status !== 'ready' || file.type !== 'file' || file.metadata?.kind !== 'image_layer_document'
      || file.metadata.sourceMediaId !== sourceId || file.metadata.sourceContentHash !== source.contentHash) {
      throw unavailable();
    }

    const bytes = await this.storage.getObject({ bucket: file.bucket, key: file.key }, { maxBytes, abortSignal: signal });
    if (bytes.length !== file.fileSize || hash(bytes) !== file.contentHash) throw unavailable();
    return bytes.toString('utf8');
  }

  async prepare(
    userId: string, sourceId: string, options: LayerizationOptions, scope: ImageEditScope,
    callId: string, authorizeDispatch: () => Promise<void>, abortSignal?: AbortSignal,
  ): Promise<ImageEditResult> {
    const { enabled, limits } = this.editing.getCapabilities();
    if (!enabled) throw unavailable();

    const timeout = AbortSignal.timeout(limits.timeoutMs);
    const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;
    signal.throwIfAborted();
    const [source] = await this.inputs.authorize(userId, [sourceId], scope);
    const id = hash(JSON.stringify(['layerize_image', userId, scope.runId, callId]));
    const fingerprint = hash(JSON.stringify([sourceId, source.contentHash, options.model, options.prompt, options.editableText]));
    await this.operations.recoverExpired();
    const { claimed, operation } = await this.operations.claim({
      id, userId, fingerprint, sourceIds: [sourceId], expiresAt: Date.now() + limits.timeoutMs + 30_000,
    });
    if (!claimed) {
      if (operation.fingerprint !== fingerprint || operation.status !== 'completed' || !operation.result?.layerDocumentId) {
        throw new ImageEditingError('layers_already_requested', 'This layer request was already submitted.', 409);
      }
      await this.open(userId, sourceId, operation.result.layerDocumentId, signal);
      return operation.result;
    }

    try {
      const { svg, hasEditableText } = await this.sources.prepareLayerDocument(
        userId, sourceId, signal, options, scope, authorizeDispatch,
      );
      const buffer = Buffer.from(svg);
      if (!buffer.length || buffer.length > maxBytes) throw unavailable();

      const document = await this.uploads.store({
        userId, type: 'file', mimeType: 'application/octet-stream', buffer, contentHash: hash(buffer),
        extension: 'bin', path: `image-layers/${userId}/${id}`, fileName: 'layers', origin: 'tool_output',
        contentDisposition: 'attachment', listedAt: null, referenceState: 'pending_reference', abortSignal: signal,
        metadata: { kind: 'image_layer_document', sourceMediaId: sourceId, sourceContentHash: source.contentHash },
      });
      const result: ImageEditResult = {
        operationId: id,
        model: options.model,
        layerDocumentId: document.id,
        hasEditableText,
        images: [{ type: 'image', mediaId: sourceId }],
      };
      if (!await this.operations.complete(id, userId, result)) throw unavailable();
      return result;
    } catch (error) {
      await this.operations.fail(id, userId, 'unknown');
      throw error;
    }
  }
}
