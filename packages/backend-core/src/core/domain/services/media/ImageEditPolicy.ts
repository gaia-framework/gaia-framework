import { ImageEditingError, imageEditSizePattern, type ImageEditLimits, type ImageEditRequest, type ImageEditModelInfo } from '../../models/images/ImageEditing.js';
import { validateImageOutputOptions, validateImageSize, type ImageOutputOptions } from '../../models/images/ImageOutputOptions.js';

export function validateImageEditOptions(
  request: ImageOutputOptions & { size?: string; numberOfImages?: number; inputMediaIds?: readonly string[] },
  model: ImageEditModelInfo,
): void {
  if (request.inputMediaIds && request.inputMediaIds.length > model.maxInputImages) {
    throw new ImageEditingError('image_edit_invalid_request', `Too many reference images for ${model.id} (maximum ${model.maxInputImages}).`);
  }
  if ((request.numberOfImages ?? 1) > model.maxOutputImages) {
    throw new ImageEditingError('image_edit_invalid_request', `Too many output images for ${model.id} (maximum ${model.maxOutputImages}).`);
  }
  try {
    validateImageOutputOptions(request, model.capabilities);
    validateImageSize(request.size ?? 'auto', model.sizes,
      request.outputFormat === 'gif' ? undefined : model.capabilities?.customSize);
  } catch (error) {
    throw new ImageEditingError('image_edit_invalid_request', error instanceof Error ? error.message : 'Invalid image output settings.');
  }
}

export function validateImageEditRequest(request: ImageEditRequest, limits: ImageEditLimits): void {
  if (!request || typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.length > 16_000
    || Object.keys(request).some(key => !['inputMediaIds', 'prompt', 'model', 'numberOfImages', 'size', 'quality', 'background',
      'outputFormat', 'outputCompression', 'frameCount', 'frameDurationMs'].includes(key))
    || !Array.isArray(request.inputMediaIds) || request.inputMediaIds.length < 1
    || request.inputMediaIds.length > limits.maxInputImages
    || request.inputMediaIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))
    || new Set(request.inputMediaIds).size !== request.inputMediaIds.length
    || (request.model !== undefined && typeof request.model !== 'string')) {
    throw new ImageEditingError('image_edit_invalid_request', 'Provide a prompt and a valid ordered selection of distinct GAIA images.');
  }
  const count = request.numberOfImages ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > limits.maxOutputImages
    || (request.size !== undefined && (typeof request.size !== 'string' || !imageEditSizePattern.test(request.size)))) {
    throw new ImageEditingError('image_edit_invalid_request', 'Unsupported image count or size.');
  }
}
