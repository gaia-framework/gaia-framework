import { ImageEditingError } from '../../models/images/ImageEditing.js';
import { expect } from 'chai';
import { collectImageReferences, imageEditContextContent } from './ImageReferencePolicy.js';
import { validateImageEditRequest } from './ImageEditPolicy.js';
import { defaultImageEditLimits } from '../../models/images/ImageEditing.js';

describe('Canonical image editing references', () => {
  it('extracts completed tool output images, never pending arguments or provider URLs', () => {
    const content = [{ type: 'tool_invocation' as const, toolInvocationId: 't', toolId: 'imageGeneration', functionName: 'generate_image', status: 'completed' as const,
      displayArguments: { value: { type: 'image', mediaId: 'not-a-result' } },
      displayResult: { value: { images: [{ type: 'image', mediaId: 'result' }, { type: 'image', url: 'https://provider.invalid/temporary' }] } } }];
    expect(collectImageReferences(content)).to.deep.equal([{ type: 'image', mediaId: 'result' }]);
    expect(imageEditContextContent(content)).to.deep.equal([{ type: 'image', mediaId: 'result' }, { type: 'text', text: '[GAIA image reference: result]' }]);
    expect(collectImageReferences([{ ...content[0], status: 'failed' }])).to.deep.equal([]);
  });
  it('bounds references, de-duplicates and rejects untrusted source/option fields', () => {
    expect(collectImageReferences([{ type: 'image', mediaId: 'a' }, { type: 'image', mediaId: 'a' }])).to.have.length(1);
    for (const overrides of [{ inputMediaIds: ['https://example.com/image'] }, { inputMediaIds: ['a', 'a'] }, { numberOfImages: 0 }, { previous_response_id: 'external' }]) {
      expect(() => validateImageEditRequest({ inputMediaIds: ['a'], prompt: 'edit', ...overrides }, { ...defaultImageEditLimits })).to.throw(ImageEditingError);
    }
  });
});
