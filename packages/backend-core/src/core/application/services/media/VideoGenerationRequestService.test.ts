import assert from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import { VideoGenerationRequestService } from './VideoGenerationRequestService.js';
import { MediaAppServiceImpl } from './MediaAppServiceImpl.js';
import { FLUX_VIDEO_MODEL, OMNI_VIDEO_MODEL } from '../../../domain/models/videos/VideoGenerationRequest.js';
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

  it('only forwards unexpired provider-readable URLs for owned and inspected clips', async () => {
    const media = sandbox.createStubInstance(MediaAppServiceImpl);
    const service = new VideoGenerationRequestService(media);
    const prepare = () =>
      service.prepare(
        'Extend the clip',
        'alibaba/happywan',
        { operation: 'extend', references: [{ mediaId: 'clip', role: 'reference' }] },
        { userId: 'owner' },
      );
    const clip = {
      id: 'clip',
      type: 'video',
      mimeType: 'video/mp4',
      signedUrl: 'https://media.example/clip',
      signedUrlExpiresAt: '2099-01-01T00:00:00Z',
    } as Awaited<ReturnType<MediaAppServiceImpl['getMedia']>>;
    media.getMedia.rejects(new AppError(404, 'Unavailable'));
    await assert.rejects(prepare, { status: 404 });
    for (const value of [
      { signedUrl: 'http://localhost/clip' },
      { signedUrl: 'https://169.254.1.1/clip' },
      { signedUrlExpiresAt: '2001-01-01' },
      { signedUrlExpiresAt: 'invalid' },
    ]) {
      media.getMedia.resolves({ ...clip, ...value });
      await assert.rejects(prepare, { status: 422 });
    }
    assert.equal(media.inspectVideoReferenceClip.callCount, 0);
    media.getMedia.resolves(clip);
    media.inspectVideoReferenceClip.resolves({
      duration: 3,
      video: { codec: 'h264', width: 768, height: 512, frameRate: 24 },
    });
    const result = await prepare();
    assert.deepEqual(result.references, [
      {
        mediaId: 'clip',
        role: 'reference',
        mimeType: 'video/mp4',
        duration: 3,
        deliveryUrl: clip.signedUrl,
      },
    ]);
    assert.deepEqual(media.inspectVideoReferenceClip.firstCall.args.slice(0, 3), [
      'clip',
      'owner',
      200_000_000,
    ]);
  });

  it('inlines inspected owned FLUX clips and rejects oversized or inaccessible sources before inspection', async () => {
    const media = sandbox.createStubInstance(MediaAppServiceImpl);
    const service = new VideoGenerationRequestService(media);
    const bytes = Buffer.from('clip');
    const item = { id: 'clip', type: 'video', mimeType: 'video/mp4', fileSize: bytes.length } as
      Awaited<ReturnType<MediaAppServiceImpl['getMedia']>>;
    const options = { operation: 'edit', renderMode: 'fast', references: [{ mediaId: 'clip', role: 'reference' }] } as const;
    const prepare = () => service.prepare('Recolor the sail', FLUX_VIDEO_MODEL,
      { ...options, references: [...options.references] }, { userId: 'owner' });

    media.getMedia.rejects(new AppError(404, 'Unavailable'));
    await assert.rejects(prepare, { status: 404 });
    media.getMedia.resolves({ ...item, fileSize: 50_000_001 });
    await assert.rejects(prepare, { status: 413 });
    sinon.assert.notCalled(media.inspectVideoReferenceClip);

    media.getMedia.resolves(item);
    media.inspectVideoReferenceClip.resolves({ bytes, duration: 5 });
    const result = await prepare();
    assert.equal(result.renderMode, 'fast');
    assert.deepEqual(result.references, [{ mediaId: 'clip', role: 'reference', mimeType: 'video/mp4', bytes }]);
    sinon.assert.calledWithExactly(media.inspectVideoReferenceClip, 'clip', 'owner', 50_000_000, undefined, true);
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
