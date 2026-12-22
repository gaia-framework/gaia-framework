import { observeMediaCost } from '../../../../shared/utils/diagnostics/CostObservations.js';
import { createHash } from 'node:crypto';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import { ConfigService } from '@gaia-framework/config';
import { defaultImageEditLimits, ImageEditingError, type ImageEditLimits, type ImageEditRequest, type ImageEditResult, type ImageEditSelection } from '../../../domain/models/images/ImageEditing.js';
import type { Media } from '../../../domain/models/media/Media.js';
import type { ImageEditingProviderFactory, ImageEditBytes } from '../../../domain/ports/ai/images/ImageEditingProvider.js';
import type { ImageEditOperationRepository } from '../../../domain/ports/repositories/media/ImageEditOperationRepository.js';
import type { ImageEditingAppService, ImageEditInputService } from './ImageEditingAppService.js';
import type { MediaUploadService } from './MediaUploadService.js';
import type { MediaAppService } from './MediaAppService.js';
import type { MediaRepository } from '../../../domain/ports/repositories/media/MediaRepository.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import { isEditMaskForSource, validateImageEditRequest, validateImageEditOptions } from '../../../domain/services/media/ImageEditPolicy.js';
import { imageOutputFingerprint } from '../../../domain/models/images/ImageOutputOptions.js';

@injectable()
export class ImageEditingAppServiceImpl implements ImageEditingAppService {
  private active = 0;
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.ImageEditingProviderFactory) private readonly providers: ImageEditingProviderFactory,
    @inject(CoreTypes.ImageEditInputService) private readonly inputs: ImageEditInputService,
    @inject(CoreTypes.ImageEditOperationRepository) private readonly operations: ImageEditOperationRepository,
    @inject(CoreTypes.MediaUploadService) private readonly uploads: MediaUploadService,
    @inject(CoreTypes.MediaAppService) private readonly mediaApp: MediaAppService,
    @inject(CoreTypes.MediaRepository) private readonly media: MediaRepository,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService) {}

  getCapabilities() {
    const limits = { ...defaultImageEditLimits };
    for (const key of Object.keys(limits) as Array<keyof ImageEditLimits>) {
      limits[key] = this.config.getOptionalNumber(`ai.images.editing.${key}`) ?? limits[key];
    }
    const enabled = this.config.getOptionalBoolean('ai.images.editing.enabled') === true;
    const models = enabled ? this.providers.getModels().map(model => ({
      ...model,
      maxInputImages: Math.min(model.maxInputImages, limits.maxInputImages),
      maxOutputImages: Math.min(model.maxOutputImages, limits.maxOutputImages),
    })) : [];

    return { enabled, defaultModel: this.config.getOptionalString('ai.images.editing.defaultModel') ?? 'openai/gpt-image-2.5-sunburst',
      models, limits };
  }

  async uploadMask(userId: string, sourceId: string, dataUrl: string, signal: AbortSignal) {
    if (!userId) throw new ImageEditingError('image_edit_unauthorized', 'Authentication is required.', 401);
    const { enabled, limits, models } = this.getCapabilities();
    if (!enabled || !models.some(model => model.supportsMask)) throw new ImageEditingError('image_edit_mask_unsupported', 'No configured editor supports painted selections.', 503);
    if (this.active >= limits.concurrency) throw new ImageEditingError('image_edit_busy', 'Image editing is busy; try again later.', 429);
    const timeout = AbortSignal.timeout(limits.timeoutMs);
    const deadline = AbortSignal.any([signal, timeout]);
    this.active++;
    try {
      deadline.throwIfAborted();
      const [source] = await this.inputs.authorize(userId, [sourceId]);
      if (source.metadata?.kind === 'image_edit_mask') throw invalidSelection();
      const bytes = await this.inputs.prepareMask(source, dataUrl, limits, deadline);
      const contentHash = hash(bytes);
      const mask = await this.uploads.store({ userId, type: 'image', mimeType: 'image/png', buffer: bytes, contentHash,
        extension: 'png', path: `image-edit-masks/${userId}/${source.id}/${source.contentHash}`, fileName: contentHash,
        origin: 'tool_output', referenceState: 'pending_reference', listedAt: null, abortSignal: deadline,
        metadata: { kind: 'image_edit_mask', sourceMediaId: source.id, sourceContentHash: source.contentHash } });
      return { mediaId: mask.id };
    } catch (error) {
      if (deadline.aborted) throw new ImageEditingError(timeout.aborted ? 'image_edit_timeout' : 'image_edit_cancelled',
        'The painted selection upload stopped before completion.', timeout.aborted ? 504 : 499);
      throw error;
    } finally { this.active--; }
  }

  async validateMaskSelection(userId: string, selection: ImageEditSelection): Promise<void> {
    const { enabled, models } = this.getCapabilities();
    if (!enabled || !models.some(model => model.id === selection.model && model.supportsMask)) {
      throw new ImageEditingError('image_edit_mask_unsupported', 'The selected image editor does not support painted selections.');
    }
    const [source] = await this.inputs.authorize(userId, [selection.maskSourceMediaId]);
    await this.resolveMask(userId, source, selection.maskMediaId);
  }

  private async resolveMask(userId: string, source: Media, maskId: string) {
    const mask = await this.media.findByIdForUser(maskId, userId);
    if (!isEditMaskForSource(mask, source)) throw invalidSelection();
    return mask;
  }

  async edit(userId: string, request: ImageEditRequest, execution: Parameters<ImageEditingAppService['edit']>[2]): Promise<ImageEditResult> {
    const capabilities = this.getCapabilities();
    if (!userId) throw new ImageEditingError('image_edit_unauthorized', 'Authentication is required.', 401);
    if (!capabilities.enabled) throw new ImageEditingError('image_edit_disabled', 'Image editing is disabled.', 503);
    validateImageEditRequest(request, capabilities.limits);
    if (!/^[a-zA-Z0-9_.:-]{1,200}$/.test(execution.idempotencyKey)) throw new ImageEditingError('image_edit_invalid_key', 'A valid idempotency key is required.');
    const model = request.model ?? capabilities.defaultModel;
    const provider = this.providers.getProvider(model);
    const modelInfo = provider.getModels().find(value => value.id === model);
    if (!modelInfo) throw new ImageEditingError('image_edit_unavailable', 'The selected image editor is unavailable.', 503);
    validateImageEditOptions(request, modelInfo);
    const normalized = { ...request, model, numberOfImages: request.numberOfImages ?? 1, size: request.size ?? 'auto' as const };
    const id = hash(`${userId}\0${execution.idempotencyKey}`);
    const deadline = AbortSignal.timeout(capabilities.limits.timeoutMs);
    const signal = execution.abortSignal ? AbortSignal.any([execution.abortSignal, deadline]) : deadline;
    signal.throwIfAborted();
    await this.operations.recoverExpired();
    const sources = await this.inputs.authorize(userId, normalized.inputMediaIds, execution.scope);
    if (sources.some(source => source.metadata?.kind === 'image_edit_mask')) throw invalidSelection();
    // A mask ID identifies immutable bytes. Completed edits outlive the temporary mask itself.
    const fingerprint = hash(JSON.stringify({ model, prompt: request.prompt, count: normalized.numberOfImages,
      size: normalized.size, sources: sources.map(source => [source.id, source.contentHash]), scope: execution.scope?.conversationId ?? null,
      output: imageOutputFingerprint(request), ...(request.maskMediaId ? { mask: request.maskMediaId } : {}) }));
    // Replaying a known operation does not start an editor or consume an edit slot.
    const existing = await this.operations.find(id, userId);
    if (existing) return this.replay(userId, fingerprint, existing);
    if (this.active >= capabilities.limits.concurrency) throw new ImageEditingError('image_edit_busy', 'Image editing is busy; retry this request later with the same idempotency key.', 429);
    this.active++;
    try {
      const mask = request.maskMediaId ? await this.resolveMask(userId, sources[0], request.maskMediaId) : undefined;
      const claim = await this.operations.claim({ id, userId, fingerprint, sourceIds: mask ? [...request.inputMediaIds, mask.id] : request.inputMediaIds,
        expiresAt: Date.now() + capabilities.limits.timeoutMs + 30_000 });
      if (!claim.claimed) return await this.replay(userId, fingerprint, claim.operation);
      const storedIds: string[] = [];
      let publicationAttempted = false;
      try {
        const inputs = await this.inputs.read(mask ? [...sources, mask] : sources, capabilities.limits, signal);
        await execution.authorizeDispatch?.();
        const outputs = await provider.editImages({ ...normalized, images: mask ? inputs.slice(0, -1) : inputs,
          ...(mask ? { mask: inputs.at(-1)! } : {}), abortSignal: signal }, userId);
        observeMediaCost(this.config, 'image_edit', model);
        signal.throwIfAborted();
        if (outputs.length !== normalized.numberOfImages) throw new ImageEditingError('image_edit_invalid_output', 'The provider returned an incomplete image edit.', 502);
        for (const [index, output] of outputs.entries()) {
          storedIds.push(await this.storeOutput(userId, id, index, output, normalized, signal));
        }
        signal.throwIfAborted();
        const result: ImageEditResult = { operationId: id, model, images: storedIds.map(mediaId => ({ type: 'image', mediaId })) };
        publicationAttempted = true;
        if (!await this.operations.complete(id, userId, result)) throw new ImageEditingError('image_edit_outcome_unknown', 'The edit could not be published. It was not automatically retried.', 502);
        return result;
      } catch (error) {
        await this.operations.fail(id, userId, 'unknown').catch(() => this.logCleanupFailure());
        // An uncertain DB commit may already have published the images. Leave those to durable reconciliation.
        if (!publicationAttempted) for (const mediaId of storedIds) await this.mediaApp.deleteMedia(mediaId, userId).catch(() => this.logCleanupFailure());
        if (signal.aborted) throw new ImageEditingError(deadline.aborted ? 'image_edit_timeout' : 'image_edit_cancelled',
          'Image editing stopped before completion. The provider request was not automatically retried.', deadline.aborted ? 504 : 499);
        throw error;
      }
    } finally { this.active--; }
  }

  private async replay(userId: string, fingerprint: string, operation: Awaited<ReturnType<ImageEditOperationRepository['claim']>>['operation']) {
    if (operation.fingerprint !== fingerprint) throw new ImageEditingError('image_edit_key_conflict', 'This idempotency key belongs to a different image edit.', 409);
    if (operation.status !== 'completed' || !operation.result) throw new ImageEditingError('image_edit_already_started',
      'This image edit has already started or has an unconfirmed outcome. No duplicate provider request was sent.', 409);
    const images = await this.media.findByIdsForUser(operation.result.images.map(image => image.mediaId), userId);
    if (images.length !== operation.result.images.length || images.some(image => image.status !== 'ready')) {
      throw new ImageEditingError('image_edit_result_unavailable', 'A saved edit result was removed or is unavailable. It was not regenerated.', 410);
    }
    return operation.result;
  }

  private async storeOutput(userId: string, operationId: string, index: number, output: ImageEditBytes,
    request: ImageEditRequest & { model: string }, signal: AbortSignal) {
    signal.throwIfAborted();
    const extension = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[output.mimeType];
    if (!extension || output.mimeType !== `image/${request.outputFormat ?? 'png'}` || !output.data.length || output.data.length > 20_000_000) {
      throw new ImageEditingError('image_edit_invalid_output', 'The provider returned an invalid image edit.', 502);
    }
    const media = await this.uploads.store({ userId, type: 'image', mimeType: output.mimeType, buffer: output.data,
      contentHash: hash(output.data), extension, path: `image-edits/${userId}/${operationId}`,
      fileName: `edited-${index}`, displayFileName: `edited-${index + 1}.${extension}`, origin: 'generated',
      referenceState: 'pending_reference', listedAt: null, prompt: request.prompt, generationModel: request.model, abortSignal: signal });
    return media.id;
  }

  private logCleanupFailure() { this.logger.warn('Image edit cleanup requires reconciliation', { category: 'image_edit_cleanup_failed' }); }
}

function hash(value: string | Buffer) { return createHash('sha256').update(value).digest('hex'); }
function invalidSelection() { return new ImageEditingError('image_edit_invalid_mask', 'This painted selection is unavailable for the selected source image.', 422); }
