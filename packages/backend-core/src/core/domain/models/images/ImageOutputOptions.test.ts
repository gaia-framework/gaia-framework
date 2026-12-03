import assert from 'node:assert/strict';
import { imageOutputFingerprint, validateImageOutputOptions, validateImageSize } from './ImageOutputOptions.js';
import { openAIImageCapabilities, openAIImageSizes } from '../../../infrastructure/ai/images/openai/OpenAIImageModels.js';

describe('Image output contracts', () => {
  const capabilities = openAIImageCapabilities('gpt-image-2.5-flare');
  const animatedCapabilities = openAIImageCapabilities('gpt-image-2.6-flare');
  for (const size of ['auto', '1024x1024', '1536x864', '640x1024', '3840x2160', '2160x3840']) {
    it('accepts documented size ' + size, () => {
      assert.doesNotThrow(() => validateImageSize(size, ['auto'], capabilities.customSize));
    });
  }
  for (const size of ['0x1024', '1000x1000', '512x512', '3840x3840', '3856x2160', '3072x768', '1536x864junk']) {
    it('rejects invalid size ' + size, () => assert.throws(() => validateImageSize(size, ['auto'], capabilities.customSize)));
  }
  for (const quality of ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
    it('allows 2.5 quality ' + quality, () => {
      assert.doesNotThrow(() => validateImageOutputOptions({ quality }, capabilities));
    });
  }
  it('rejects extended quality on previous models and controls on unsupported providers', () => {
    assert.throws(() => validateImageOutputOptions({ quality: 'max' }, openAIImageCapabilities('gpt-image-2')));
    assert.throws(() => validateImageOutputOptions({ quality: 'high' }));
    validateImageOutputOptions({});
    validateImageSize('1536x1024', openAIImageSizes('gpt-image-1.5'));
  });
  it('validates encoding combinations without silently coercing them', () => {
    validateImageOutputOptions({ outputFormat: 'webp', background: 'transparent', outputCompression: 0 }, capabilities);
    for (const value of [-1, 101, 12.5, NaN]) assert.throws(() => validateImageOutputOptions({ outputFormat: 'jpeg', outputCompression: value }, capabilities));
    assert.throws(() => validateImageOutputOptions({ outputFormat: 'jpeg', background: 'transparent' }, capabilities));
    assert.throws(() => validateImageOutputOptions({ outputCompression: 50 }, capabilities));
  });
  it('gates GIF animation controls to GPT Image 2.6', () => {
    validateImageOutputOptions({ outputFormat: 'gif', frameCount: 2, frameDurationMs: 20 }, animatedCapabilities);
    validateImageOutputOptions({ outputFormat: 'gif', frameCount: 16, frameDurationMs: 2000 }, animatedCapabilities);
    const invalidRequests = [
      { outputFormat: 'gif' as const, outputCompression: 50 },
      { outputFormat: 'gif' as const, frameCount: 1 },
      { outputFormat: 'gif' as const, frameCount: 17 },
      { outputFormat: 'gif' as const, frameDurationMs: 19 },
      { outputFormat: 'gif' as const, frameDurationMs: 2001 },
      { outputFormat: 'png' as const, frameCount: 2 },
    ];

    for (const invalid of invalidRequests) {
      assert.throws(() => validateImageOutputOptions(invalid, animatedCapabilities));
    }

    assert.throws(() => validateImageOutputOptions({ outputFormat: 'gif' }, capabilities));
  });
  it('preserves legacy fingerprints but differentiates real output changes', () => {
    assert.equal(imageOutputFingerprint({}), undefined);
    assert.equal(imageOutputFingerprint({ outputFormat: 'png', quality: 'auto', background: 'auto' }), undefined);
    assert.deepEqual(imageOutputFingerprint({ outputFormat: 'webp', outputCompression: 100 }), { outputFormat: 'webp' });
    assert.deepEqual(imageOutputFingerprint({ quality: 'max', background: 'transparent', outputFormat: 'webp', outputCompression: 75 }),
      { quality: 'max', background: 'transparent', outputFormat: 'webp', outputCompression: 75 });
    assert.deepEqual(imageOutputFingerprint({ outputFormat: 'gif', frameCount: 8, frameDurationMs: 120 }),
      { outputFormat: 'gif', frameCount: 8, frameDurationMs: 120 });
  });
});
