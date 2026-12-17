import assert from 'node:assert/strict';
import { defaultImageEditLimits, type ImageEditModelInfo } from '../../../../../domain/models/images/ImageEditing.js';
import { validateImageEditOptions, validateImageEditRequest } from '../../../../../domain/services/media/ImageEditPolicy.js';
import { ImageEditRequestSchema } from './ImageEditRequestSchema.js';

describe('image edit request limits', () => {
  const editor: ImageEditModelInfo = {
    id: 'test/panorama', provider: 'Test', displayName: 'Panoramic editor', sizes: ['auto'],
    sizeBehavior: 'dimensions', inputFormats: ['image/png'], maxInputImages: 2, maxOutputImages: 1,
    capabilities: { customSize: { multiple: 1, maxEdge: 11600, minPixels: 250000, maxPixels: 16822272, maxAspectRatio: 8 } },
  };
  const request = { inputMediaIds: ['reference'], prompt: 'Change the season', size: '11600x1450' };

  it('passes a five-digit panorama through the HTTP and domain validators only for compatible editors', () => {
    const parsed = ImageEditRequestSchema.parse(request);
    validateImageEditRequest(parsed, defaultImageEditLimits);
    validateImageEditOptions(parsed, editor);
    assert.throws(() => validateImageEditOptions(parsed, { ...editor, capabilities: {} }), { code: 'image_edit_invalid_request' });
    assert.throws(() => validateImageEditOptions({ ...parsed, size: '11600x1451' }, editor), { code: 'image_edit_invalid_request' });
    assert.equal(ImageEditRequestSchema.safeParse({ ...request, size: '100000x100000' }).success, false);
  });

  it('accepts ten references and outputs only when both deployment and editor allow them', () => {
    const inputMediaIds = Array.from({ length: 10 }, (_, index) => `ref-${index}`);
    const parsed = ImageEditRequestSchema.parse({ ...request, inputMediaIds, numberOfImages: 10 });
    const batch = { maxInputImages: 10, maxOutputImages: 10 };

    assert.throws(() => validateImageEditRequest(parsed, defaultImageEditLimits), { code: 'image_edit_invalid_request' });
    validateImageEditRequest(parsed, { ...defaultImageEditLimits, ...batch });
    validateImageEditOptions(parsed, { ...editor, ...batch });
    assert.equal(ImageEditRequestSchema.safeParse({ ...parsed, numberOfImages: 11 }).success, false);
    assert.equal(ImageEditRequestSchema.safeParse({ ...parsed, inputMediaIds: [...inputMediaIds, 'extra'] }).success, false);
  });

  it('enforces the selected editor limits even when a request fits the deployment limits', () => {
    for (const options of [{ numberOfImages: 2 }, { inputMediaIds: ['first', 'second', 'third'] }]) {
      const parsed = ImageEditRequestSchema.parse({ ...request, ...options });
      validateImageEditRequest(parsed, defaultImageEditLimits);
      assert.throws(() => validateImageEditOptions(parsed, editor), { code: 'image_edit_invalid_request' });
      validateImageEditOptions(parsed, { ...editor, maxInputImages: 4, maxOutputImages: 4 });
    }
  });
});
