import { expect } from 'chai';
import sinon from 'sinon';
import nodeMocksHttp, { MockRequest, MockResponse } from 'node-mocks-http';
import { VideosController } from './VideosController.js';
import { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import { VideoAppService } from '../../../../../application/services/media/VideoAppService.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { VideoAppServiceImpl } from '../../../../../application/services/media/VideoAppServiceImpl.js';
import { VideoGenerationFailure } from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import type { MediaDto } from '../../../../../application/dtos/media/responses/MediaDto.js';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';

describe('VideosController', () => {
  let sandbox: sinon.SinonSandbox;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let videoAppServiceStub: sinon.SinonStubbedInstance<VideoAppService>;
  let controller: VideosController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    videoAppServiceStub = sandbox.createStubInstance<VideoAppService>(VideoAppServiceImpl);

    controller = new VideosController(loggerServiceStub, videoAppServiceStub);

    req = nodeMocksHttp.createRequest({
      body: {},
      userId: 'user123',
    });
    res = nodeMocksHttp.createResponse({ eventEmitter: EventEmitter });
    sinon.stub(res, 'status').callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, 'json').callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('generateVideoFromPrompt', () => {
    for (const extra of [
      { duration: 5.5 },
      { duration: 46 },
      { aspectRation: '9:16' },
      { references: [{ mediaId: 'owned', role: 'firstFrame', url: 'https://untrusted.test' }] },
    ]) {
      it(`rejects unsupported or misspelled controls before paid generation: ${Object.keys(extra)[0]}`, async () => {
        req.body = { prompt: 'A marble', ...extra };
        await controller.generateVideoFromPrompt(req, res);
        expect(res.statusCode).to.equal(400);
        expect(videoAppServiceStub.generateVideo.called).to.equal(false);
      });
    }

    it('forwards a supported five-second duration to the selected Wan model', async () => {
      const model = 'alibaba/happywan';
      req.body = { prompt: 'A marble', model, duration: 5 };
      videoAppServiceStub.generateVideo.resolves({ urls: ['/delivery'], media: [] });

      await controller.generateVideoFromPrompt(req, res);

      sinon.assert.calledOnceWithExactly(
        videoAppServiceStub.generateVideo, 'user123', 'A marble', model, { duration: 5 },
        sinon.match.instanceOf(AbortSignal),
      );
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal({ videos: ['/delivery'], media: [] });
    });

    it('passes additive controls and cancellation without changing the binary-media response shape', async () => {
      req.body = {
        prompt: 'A marble',
        model: 'google/gemini-omni-1.1-flash',
        aspectRatio: '9:16',
        resolution: '360p',
        references: [{ mediaId: 'owned', role: 'firstFrame' }],
      };
      videoAppServiceStub.generateVideo.resolves({ urls: ['/delivery'], media: [] });
      await controller.generateVideoFromPrompt(req, res);
      expect(videoAppServiceStub.generateVideo.firstCall.args[3]).to.deep.equal({
        aspectRatio: '9:16',
        resolution: '360p',
        references: [{ mediaId: 'owned', role: 'firstFrame' }],
      });
      expect(videoAppServiceStub.generateVideo.firstCall.args[4]).to.be.instanceOf(AbortSignal);
      expect(res._getJSON).to.deep.equal({ videos: ['/delivery'], media: [] });
    });

    it('passes a 16-second Vidu request to the application service', async () => {
      req.body = { prompt: 'A boat', model: 'vidu/viduq3-pro', duration: 16 };
      videoAppServiceStub.generateVideo.resolves({ urls: ['/delivery'], media: [] });

      await controller.generateVideoFromPrompt(req, res);

      expect(videoAppServiceStub.generateVideo.firstCall.args[3]).to.deep.equal({ duration: 16 });
    });

    it('returns sanitized typed uncertain outcomes without logging provider details', async () => {
      req.body = { prompt: 'A marble' };
      videoAppServiceStub.generateVideo.rejects(
        new VideoGenerationFailure('video_timeout', 504, 'Stopped; outcome uncertain.', true),
      );
      await controller.generateVideoFromPrompt(req, res);
      expect(res.statusCode).to.equal(504);
      expect(res._getJSON).to.include({ code: 'video_timeout', uncertain: true });
      expect(loggerServiceStub.error.called).to.equal(false);
    });

    it('cancels a disconnected request and suppresses a late successful response', async () => {
      req.body = { prompt: 'A marble' };
      videoAppServiceStub.generateVideo.callsFake(
        async (_user, _prompt, _model, _options, signal) => {
          req.emit('aborted');
          expect(signal?.aborted).to.equal(true);
          return { urls: ['/late'], media: [] };
        },
      );
      await controller.generateVideoFromPrompt(req, res);
      expect(res.json.called).to.equal(false);
      expect(req.listenerCount('aborted')).to.equal(0);
    });

    it('finishes and notifies the owner after a real library request disconnects', async () => {
      const progress = new EventEmitter();
      const started = once(progress, 'start');
      const closed = once(progress, 'disconnect');
      const finish = once(progress, 'finish');
      const completed = once(progress, 'complete');
      const createNotification = sandbox.stub().resolves();
      controller = new VideosController(loggerServiceStub, videoAppServiceStub, { createNotification });
      videoAppServiceStub.generateVideo.callsFake(async (_user, _prompt, _model, _options, signal) => {
        progress.emit('start');
        await finish;
        expect(signal?.aborted).not.to.equal(true);
        return { urls: ['/delivery'], media: [{ id: 'clip-1' } as MediaDto] };
      });
      const app = express();
      app.use(express.json());
      app.post('/videos', async (request, response) => {
        const authenticated = request as AuthenticatedRequest;
        authenticated.userId = 'user123';
        response.once('close', () => progress.emit('disconnect'));
        await controller.generateVideoFromPrompt(authenticated, response);
        progress.emit('complete');
      });
      const server = createServer(app).listen(0, '127.0.0.1');
      try {
        await once(server, 'listening');
        const { port } = server.address() as AddressInfo;
        const tab = new AbortController();
        const submission = fetch(`http://127.0.0.1:${port}/videos?delivery=library`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: 'Animate the lamp.' }), signal: tab.signal,
        });
        await started;
        tab.abort();
        await submission.catch(() => undefined);
        await closed;
        progress.emit('finish');
        await completed;

        sinon.assert.calledOnce(videoAppServiceStub.generateVideo);
        sinon.assert.calledOnceWithMatch(createNotification, {
          userId: 'user123', sourceId: 'clip-1', type: 'media.video_saved',
          action: { href: '/library?video=clip-1' },
        });
      } finally {
        progress.emit('finish');
        server.closeAllConnections();
        server.close();
      }
    });

    it('reports a confirmed library provider failure once and preserves its status', async () => {
      const createNotification = sandbox.stub().resolves();
      controller = new VideosController(loggerServiceStub, videoAppServiceStub, { createNotification });
      req.query = { delivery: 'library' };
      req.body = { prompt: 'Animate the lamp.' };
      videoAppServiceStub.generateVideo.rejects(new VideoGenerationFailure('video_provider_failed', 502, 'Render failed.'));

      await controller.generateVideoFromPrompt(req, res);

      expect(res.statusCode).to.equal(502);
      expect(res._getJSON).to.include({ completionNotified: true, code: 'video_provider_failed' });
      sinon.assert.calledOnceWithMatch(createNotification, { userId: 'user123', type: 'media.video_failed' });
    });

    it('preserves a saved result if notification delivery is unavailable', async () => {
      const createNotification = sandbox.stub().rejects(new Error('Delivery unavailable'));
      controller = new VideosController(loggerServiceStub, videoAppServiceStub, { createNotification });
      req.query = { delivery: 'library' };
      req.body = { prompt: 'Animate the lamp.' };
      videoAppServiceStub.generateVideo.resolves({ urls: ['/delivery'], media: [{ id: 'clip-1' } as MediaDto] });

      await controller.generateVideoFromPrompt(req, res);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.media[0].id).to.equal('clip-1');
      expect(res._getJSON).not.to.have.property('completionNotified');
      sinon.assert.calledOnce(videoAppServiceStub.generateVideo);
    });

    it('should return 400 if request data is invalid', async () => {
      req.body = { prompt: 123 }; // invalid type
      await controller.generateVideoFromPrompt(req, res);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.match(/Invalid request data:/);
    });

    it('should return 401 if userId is missing', async () => {
      req.body = { prompt: 'Make a video' };
      req.userId = undefined;
      await controller.generateVideoFromPrompt(req, res);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal('Unauthorized: Missing userId');
    });

    it('should call videoAppService.generateVideo and return videos', async () => {
      req.body = { prompt: 'Make a video', model: 'modelA' };
      const result = { urls: ['https://video1.url'], media: [] };
      videoAppServiceStub.generateVideo.resolves(result);

      await controller.generateVideoFromPrompt(req, res);

      expect(
        videoAppServiceStub.generateVideo.calledOnceWith('user123', 'Make a video', 'modelA'),
      ).to.equal(true);
      expect(res._getJSON).to.deep.equal({ videos: result.urls, media: result.media });
    });

    it('should handle errors and log them', async () => {
      req.body = { prompt: 'Make a video' };
      videoAppServiceStub.generateVideo.rejects(new Error('fail'));
      await controller.generateVideoFromPrompt(req, res);

      expect(loggerServiceStub.error.calledWithMatch('Video generation request failed')).to.equal(
        true,
      );
      expect(loggerServiceStub.error.firstCall.args).to.deep.equal([
        'Video generation request failed',
        { category: 'video_generation_failed' },
      ]);
      expect(res.statusCode).to.equal(502);
      expect(res._getJSON).to.deep.equal({
        error: 'Video generation failed',
        code: 'video_generation_failed',
      });
    });
  });
});
