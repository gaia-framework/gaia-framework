import { expect } from 'chai';
import sinon from 'sinon';
import { VideoGenerationRequestService } from './VideoGenerationRequestService.js';
import { MediaAppServiceImpl } from './MediaAppServiceImpl.js';
import { OMNI_VIDEO_MODEL } from '../../../domain/models/videos/VideoGenerationRequest.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

describe('Video reference preparation', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  it('reads ordered original references using authenticated ownership and cancellation', async () => {
    const media = sandbox.createStubInstance(MediaAppServiceImpl);
    media.downloadImage.resolves({
      bytes: Buffer.from([1]),
      mimeType: 'image/png',
      fileName: 'a.png',
    });
    const signal = new AbortController().signal;

    const result = await new VideoGenerationRequestService(media).prepare(
      'A cat',
      'gemini-omni-1.1-flash',
      {
        references: [
          { mediaId: 'one', role: 'firstFrame' },
          { mediaId: 'two', role: 'lastFrame' },
        ],
      },
      { userId: 'owner', abortSignal: signal },
    );

    expect(media.downloadImage.firstCall.args.slice(0, 2)).to.deep.equal(['one', 'owner']);
    expect(media.downloadImage.firstCall.args[2]).to.equal(result.abortSignal);
    expect(result.model).to.equal(OMNI_VIDEO_MODEL);
    expect(result.references?.map((item) => item.mediaId)).to.deep.equal(['one', 'two']);
  });

  it('fails unsupported options and unavailable owned media before provider execution', async () => {
    const media = sandbox.createStubInstance(MediaAppServiceImpl);
    const service = new VideoGenerationRequestService(media);
    let unsupported: unknown;

    try {
      await service.prepare('A cat', 'azure/sora-2', { resolution: '720p' }, { userId: 'owner' });
    } catch (error) {
      unsupported = error;
    }

    expect(unsupported).to.include({ code: 'invalid_video_options' });
    expect(media.downloadImage.called).to.equal(false);

    media.downloadImage.rejects(new AppError(404, 'Private repository detail'));
    let failure: unknown;

    try {
      await service.prepare(
        'A cat',
        OMNI_VIDEO_MODEL,
        { references: [{ mediaId: 'foreign', role: 'reference' }] },
        { userId: 'owner' },
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).to.include({
      code: 'video_reference_unavailable',
      status: 404,
      message: 'The saved image reference is unavailable.',
    });
  });

  it('enforces cumulative reference byte limits and already-cancelled requests', async () => {
    const media = sandbox.createStubInstance(MediaAppServiceImpl);
    media.downloadImage.resolves({
      bytes: Buffer.alloc(21 * 1024 * 1024),
      mimeType: 'image/png',
      fileName: 'a.png',
    });
    const service = new VideoGenerationRequestService(media);
    let rejected = false;

    try {
      await service.prepare(
        'A cat',
        OMNI_VIDEO_MODEL,
        { references: [{ mediaId: 'one', role: 'reference' }] },
        { userId: 'owner' },
      );
    } catch {
      rejected = true;
    }

    expect(rejected).to.equal(true);

    media.downloadImage.resetHistory();
    const controller = new AbortController();
    controller.abort();
    let cancelled: unknown;

    try {
      await service.prepare(
        'A cat',
        OMNI_VIDEO_MODEL,
        { references: [{ mediaId: 'one', role: 'reference' }] },
        { userId: 'owner', abortSignal: controller.signal },
      );
    } catch (error) {
      cancelled = error;
    }

    expect(cancelled).to.include({ code: 'video_cancelled', uncertain: false });
    expect(media.downloadImage.called).to.equal(false);
  });
});
