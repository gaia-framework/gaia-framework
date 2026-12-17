import { ImageEditingError, imageEditSizePattern, type ImageEditLimits, type ImageEditRequest, type ImageEditModelInfo, type ImageEditSelection, type ImageEditSize } from '../../models/images/ImageEditing.js';
import { ImageOutputValidationError, validateImageOutputOptions, validateImageReferenceTags, validateImageSize, type ImageOutputOptions } from '../../models/images/ImageOutputOptions.js';
import type { Media } from '../../models/media/Media.js';

/** Add the user's saved selection to the checkpoint before computing the approval hash. */
export function bindImageEditSelection<T>(args: T, selection?: ImageEditSelection): T {
  const record = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : undefined;
  if (!selection && (!record || !('maskMediaId' in record || 'maskSourceMediaId' in record))) return args;
  if (!selection || !record || !Array.isArray(record.inputMediaIds) || record.inputMediaIds[0] !== selection.maskSourceMediaId
    || record.inputMediaIds.includes(selection.maskMediaId)
    || (record.model !== undefined && record.model !== selection.model)
    || (record.maskMediaId !== undefined && record.maskMediaId !== selection.maskMediaId)
    || (record.maskSourceMediaId !== undefined && record.maskSourceMediaId !== selection.maskSourceMediaId)) {
    throw new ImageEditingError('image_edit_selection_mismatch', 'Use the image, painted selection and editor chosen for this Run.');
  }
  return { ...args, ...selection };
}

/** A painted selection shares the source pixel coordinates. Preserve those dimensions whenever the editor accepts them. */
export function resolvePaintedEditSize(requested: ImageEditSize, model: ImageEditModelInfo, source: { width: number; height: number }): ImageEditSize {
  if (requested !== 'auto') return requested;
  const size = `${source.width}x${source.height}` as const;
  try {
    validateImageSize(size, model.sizes, model.capabilities?.customSize);
    return size;
  } catch (error) {
    if (error instanceof ImageOutputValidationError) return 'auto';
    throw error;
  }
}

export function validateImageEditOptions(
  request: ImageOutputOptions & {
    prompt?: string;
    size?: string;
    numberOfImages?: number;
    inputMediaIds?: readonly string[];
    maskMediaId?: string;
  },
  model: ImageEditModelInfo,
  referenceCount = request.inputMediaIds?.length,
): void {
  if (request.maskMediaId && (!model.supportsMask || request.outputFormat === 'gif')) {
    throw new ImageEditingError('image_edit_mask_unsupported', 'Choose an image editor and a static output format that support painted selections.');
  }
  if (referenceCount !== undefined && referenceCount > model.maxInputImages) {
    throw new ImageEditingError('image_edit_invalid_request', `Too many reference images for ${model.id} (maximum ${model.maxInputImages}).`);
  }
  if ((request.numberOfImages ?? 1) > model.maxOutputImages) {
    throw new ImageEditingError('image_edit_invalid_request', `Too many output images for ${model.id} (maximum ${model.maxOutputImages}).`);
  }
  try {
    validateImageOutputOptions(request, model.capabilities);
    if (request.prompt && referenceCount !== undefined) {
      validateImageReferenceTags(request.prompt, referenceCount, model.capabilities?.referenceTagPrefix);
    }
    validateImageSize(request.size ?? 'auto', model.sizes,
      request.outputFormat === 'gif' ? undefined : model.capabilities?.customSize);
  } catch (error) {
    throw new ImageEditingError('image_edit_invalid_request', error instanceof Error ? error.message : 'Invalid image output settings.');
  }
}

export function validateImageEditRequest(request: ImageEditRequest, limits: ImageEditLimits): void {
  if (!request || typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.length > 16_000
    || Object.keys(request).some(key => !['inputMediaIds', 'maskMediaId', 'maskSourceMediaId', 'prompt', 'model', 'numberOfImages', 'size', 'quality', 'background',
      'outputFormat', 'outputCompression', 'frameCount', 'frameDurationMs'].includes(key))
    || !Array.isArray(request.inputMediaIds) || request.inputMediaIds.length < 1
    || request.inputMediaIds.length > limits.maxInputImages
    || request.inputMediaIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))
    || new Set(request.inputMediaIds).size !== request.inputMediaIds.length
    || (request.model !== undefined && typeof request.model !== 'string')) {
    throw new ImageEditingError('image_edit_invalid_request', 'Provide a prompt and a valid ordered selection of distinct GAIA images.');
  }
  if ((request.maskMediaId !== undefined || request.maskSourceMediaId !== undefined)
    && (typeof request.maskMediaId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(request.maskMediaId)
      || (request.maskSourceMediaId !== undefined && request.maskSourceMediaId !== request.inputMediaIds[0])
      || request.inputMediaIds.includes(request.maskMediaId))) {
    throw new ImageEditingError('image_edit_invalid_mask', 'The mask must apply to the first reference image and be separate from the reference images.');
  }
  const count = request.numberOfImages ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > limits.maxOutputImages
    || (request.size !== undefined && (typeof request.size !== 'string' || !imageEditSizePattern.test(request.size)))) {
    throw new ImageEditingError('image_edit_invalid_request', 'Unsupported image count or size.');
  }
}

/** Both records must describe the immutable source used to author this mask. */
export function isEditMaskForSource(mask: Media | null | undefined, source: Media): mask is Media {
  return !!mask && mask.userId === source.userId && mask.status === 'ready'
    && mask.type === 'image' && mask.mimeType === 'image/png' && mask.metadata?.kind === 'image_edit_mask'
    && mask.metadata.sourceMediaId === source.id && mask.metadata.sourceContentHash === source.contentHash;
}
