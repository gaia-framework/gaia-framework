import assert from 'node:assert/strict';
import { ImageGenerationTool } from './ImageGenerationTool.js';

describe('generate_image chat display', () => {
  it('references the original Library media when the model receives inline image data', () => {
    const tool = new ImageGenerationTool({} as never).getFunctions()[0];
    const result = { images: [{ type: 'image', mediaId: 'original', url: 'data:image/png;base64,bytes' }] };
    assert.deepEqual(tool.resultDisplay?.(result), { images: [{ type: 'image', mediaId: 'original' }] });
    assert.ok(result.images[0].url);
  });

  it('preserves provider errors in the tool display', () => {
    const tool = new ImageGenerationTool({} as never).getFunctions()[0];
    assert.deepEqual(tool.resultDisplay?.({ error: 'unavailable' }), { error: 'unavailable' });
  });
});
