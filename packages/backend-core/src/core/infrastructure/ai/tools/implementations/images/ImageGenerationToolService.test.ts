import assert from 'node:assert/strict';
import { generatedDownload } from '../../../../../../shared/utils/diagnostics/MediaStages.js';
import { withinRun, type Operation } from '../../../../../../shared/utils/diagnostics/RunOperations.js';
import sinon from 'sinon';
import type { ImageGenerationProviderFactory } from '../../../../../domain/factories/images/ImageGenerationProviderFactory.js';
import type { ContentMediaService } from '../../../../../domain/ports/services/media/ContentMediaService.js';
import type { MediaRepository } from '../../../../../domain/ports/repositories/media/MediaRepository.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import { ImageGenerationToolService } from './ImageGenerationToolService.js';

describe('Image generation tool controls and cancellation', () => {
  function fixture() {
    const model = 'openai/gpt-image-2.6-flare';
    const generateImages = sinon.stub().resolves(['data:image/png;base64,fixture']);
    const getService = sinon.stub().returns({ generateImages, getModels: () => [{ id: model,
      capabilities: { qualities: ['low'], outputFormats: ['png', 'gif'],
        animation: { minFrameCount: 2, maxFrameCount: 16, minFrameDurationMs: 20, maxFrameDurationMs: 2000 } } }] });
    const factory = { getService, getDefaultModel: () => model } as unknown as ImageGenerationProviderFactory;
    const storeContentMedia = sinon.stub().resolves([{ type: 'image', mediaId: 'saved' }]);
    const updateGenerationDetails = sinon.stub().resolves({});
    const error = sinon.stub();
    const service = new ImageGenerationToolService(factory, { storeContentMedia } as unknown as ContentMediaService,
      { updateGenerationDetails } as unknown as MediaRepository, { error } as unknown as LoggerService);
    return { model, service, generateImages, getService, storeContentMedia, updateGenerationDetails, error };
  }

  it('uses the shared generation default and forwards output controls', async () => {
    const f = fixture();
    assert.deepEqual(await f.service.generateImage({ prompt: 'test', quality: 'low', outputFormat: 'png' }, 'owner'),
      { images: [{ type: 'image', mediaId: 'saved' }] });
    sinon.assert.calledOnceWithMatch(f.generateImages, { model: f.model, quality: 'low', outputFormat: 'png' }, 'owner');
  });

  it('forwards validated GIF animation controls without changing canonical results', async () => {
    const f = fixture();

    const result = await f.service.generateImage({
      prompt: 'animate',
      outputFormat: 'gif',
      frameCount: 8,
      frameDurationMs: 120,
    }, 'owner');

    assert.deepEqual(result, { images: [{ type: 'image', mediaId: 'saved' }] });
    sinon.assert.calledOnceWithMatch(f.generateImages, {
      model: f.model,
      outputFormat: 'gif',
      frameCount: 8,
      frameDurationMs: 120,
    });
  });

  it('stops pre-cancelled requests before provider resolution or storage', async () => {
    const f = fixture();
    await assert.rejects(f.service.generateImage({ prompt: 'test', abortSignal: AbortSignal.abort() }, 'owner'),
      { code: 'operation_cancelled', statusCode: 499, retryable: false });
    sinon.assert.notCalled(f.getService);
    sinon.assert.notCalled(f.storeContentMedia);
    sinon.assert.notCalled(f.error);
  });

  it('preserves Run cancellation while the generated image is being saved', async () => {
    const f = fixture();
    const controller = new AbortController();
    const operations: Operation[] = [];
    f.storeContentMedia.callsFake((_content, context) => generatedDownload(async () => {
      assert.equal(context.abortSignal, controller.signal);
      controller.abort();
      context.abortSignal.throwIfAborted();
    }));

    await assert.rejects(withinRun(() => f.service.generateImage({ prompt: 'test', abortSignal: controller.signal }, 'owner'),
      batch => operations.push(...batch.operations)),
      { code: 'operation_cancelled' });
    assert.deepEqual(operations.filter(op => op.kind === 'media').map(op => [op.name, op.status]), [
      ['image_provider', 'completed'], ['image_download', 'cancelled'], ['image_save', 'cancelled'],
    ]);
    sinon.assert.calledOnce(f.generateImages);
    sinon.assert.notCalled(f.error);
  });

  it('records failed metadata as an image save failure and does not regenerate', async () => {
    const f = fixture();
    const operations: Operation[] = [];
    f.updateGenerationDetails.rejects(new Error('private details'));
    await assert.rejects(withinRun(() => f.service.generateImage({ prompt: 'test' }, 'owner'),
      batch => operations.push(...batch.operations)), /Failed to generate image/);
    assert.deepEqual(operations.filter(op => op.kind === 'media').map(op => [op.name, op.status]), [
      ['image_provider', 'completed'], ['image_save', 'failed'],
    ]);
    sinon.assert.calledOnce(f.generateImages);
  });

  it('preserves cancellation after the provider resolves, without storing outputs or logging a failure payload', async () => {
    const f = fixture(), control = new AbortController();
    f.generateImages.callsFake(async () => { control.abort(); return ['data:image/png;base64,fixture']; });
    await assert.rejects(f.service.generateImage({ prompt: 'PRIVATE', abortSignal: control.signal }, 'owner'),
      { code: 'operation_cancelled', statusCode: 499, retryable: false });
    sinon.assert.calledOnce(f.generateImages);
    sinon.assert.notCalled(f.storeContentMedia);
    sinon.assert.notCalled(f.error);
  });
});
