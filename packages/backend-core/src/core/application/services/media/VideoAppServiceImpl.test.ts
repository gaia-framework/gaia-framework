import { expect } from 'chai';
import { withinRun, type Operation } from '../../../../shared/utils/diagnostics/RunOperations.js';
import sinon from 'sinon';
import type { Media } from '../../../domain/models/media/Media.js';
import type { MediaRepository } from '../../../domain/ports/repositories/media/MediaRepository.js';
import type { ContentMediaService } from '../../../domain/ports/services/media/ContentMediaService.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import type { VideoService } from '../../../domain/services/media/VideoService.js';
import type { MediaDeliveryService } from './MediaDeliveryService.js';
import { VideoAppServiceImpl } from './VideoAppServiceImpl.js';
import { VideoServiceImpl } from '../../../domain/services/media/VideoServiceImpl.js';
import { DefaultContentMediaService } from './DefaultContentMediaService.js';
import { MediaRepositoryImpl } from '../../../infrastructure/persistence/repositories/media/MediaRepositoryImpl.js';
import { MediaDeliveryServiceImpl } from './MediaDeliveryServiceImpl.js';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';

describe('VideoAppServiceImpl', () => {
  for (const phase of ['storage', 'metadata', 'delivery', 'timeout'] as const) {
    it(`keeps a completed generation nonretryable when ${phase} fails`, async () => {
      const sandbox = sinon.createSandbox();
      try {
        const videos = sandbox.createStubInstance(VideoServiceImpl);
        videos.getDefaultModel.returns('video-model');
        videos.generateVideo.resolves(new Uint8Array([1, 2, 3]));
        const media = sandbox.createStubInstance(DefaultContentMediaService);
        media.storeContentMedia.resolves([{ type: 'video', mediaId: 'saved' }]);
        const repository = sandbox.createStubInstance(MediaRepositoryImpl);
        repository.updateGenerationDetails.resolves({ id: 'saved' } as Media);
        const delivery = sandbox.createStubInstance(MediaDeliveryServiceImpl);
        const logger = sandbox.createStubInstance(WinstonLoggerService);
        const signal = new AbortController();
        if (phase === 'storage') {
          media.storeContentMedia.rejects(new Error('private storage info'));
        }
        if (phase === 'metadata') {
          repository.updateGenerationDetails.rejects(new Error('private database info'));
        }
        if (phase === 'delivery') {
          delivery.createDeliveryUrl.rejects(new Error('private signed URL'));
        }
        if (phase === 'timeout') {
          media.storeContentMedia.callsFake(async () => {
            signal.abort(new DOMException('fixture deadline', 'TimeoutError'));
            throw new Error('aborted storage');
          });
        }
        const service = new VideoAppServiceImpl(videos, logger, media, repository, delivery);
        let failure: unknown;
        const operations: Operation[] = [];
        try {
          await withinRun(() => service.generateVideo('owner', 'synthetic', undefined, {}, signal.signal),
            batch => operations.push(...batch.operations));
        } catch (error) {
          failure = error;
        }
        expect(failure).to.include({
          code: phase === 'timeout' ? 'video_timeout' : 'video_persistence_failed',
          uncertain: true,
          status: phase === 'timeout' ? 504 : 502,
        });
        expect((failure as Error).message).not.to.include('private');
        expect(videos.generateVideo.calledOnce).to.equal(true);
        const stages = operations.filter(op => op.kind === 'media').map(op => [op.name, op.status]);
        expect(stages).to.deep.equal(phase === 'delivery'
          ? [['video_provider', 'completed'], ['video_save', 'completed'], ['video_delivery', 'failed']]
          : [['video_provider', 'completed'], ['video_save', 'failed']]);
        expect(JSON.stringify(operations)).not.to.include('private');
      } finally {
        sandbox.restore();
      }
    });
  }

  it('registers generated video bytes and returns compatible URLs plus typed media', async () => {
    const sandbox = sinon.createSandbox();
    const videoService = {
      generateVideo: sandbox.stub().resolves(new Uint8Array([1, 2, 3])),
      getDefaultModel: sandbox.stub().returns('video-model'),
    } as unknown as sinon.SinonStubbedInstance<VideoService>;
    const logger = { info: sandbox.stub() } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const contentMedia = {
      storeContentMedia: sandbox.stub().resolves([{ type: 'video', mediaId: 'media-1' }]),
    } as unknown as sinon.SinonStubbedInstance<ContentMediaService>;
    const registered: Media = {
      id: 'media-1',
      userId: 'user-1',
      type: 'video',
      mimeType: 'video/mp4',
      fileName: 'video.mp4',
      bucket: 'private',
      key: 'video.mp4',
      contentHash: 'hash',
      fileSize: 3,
      origin: 'generated',
      status: 'ready',
      referenceState: 'independent',
      uploadLeaseToken: null,
      uploadLeaseExpiresAt: null,
      uploadAttempts: 1,
      lastUploadError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      listedAt: new Date(),
      prompt: 'A cat',
      generationModel: 'video-model',
    };
    const repository = {
      updateGenerationDetails: sandbox.stub().resolves(registered),
    } as unknown as sinon.SinonStubbedInstance<MediaRepository>;
    const delivery = {
      createDeliveryUrl: sandbox
        .stub()
        .resolves({ url: 'https://delivery.example/media-1', expiresAt: new Date() }),
    } as sinon.SinonStubbedInstance<MediaDeliveryService>;
    const service = new VideoAppServiceImpl(
      videoService,
      logger,
      contentMedia,
      repository,
      delivery,
    );

    const result = await service.generateVideo('user-1', 'A cat', 'alibaba/happywan');
    expect(contentMedia.storeContentMedia.firstCall.args[1].origin).to.equal('generated');

    expect(result.urls).to.deep.equal(['https://delivery.example/media-1']);
    expect(result.media[0]).to.include({ id: 'media-1', type: 'video' });
    sandbox.restore();
  });
});
