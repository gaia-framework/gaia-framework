import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import { createRequest, createResponse } from 'node-mocks-http';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import { ConfigService } from '@gaia-framework/config';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';
import type { Media } from '../../../../src/core/domain/models/media/Media.js';
import { ImagesController } from '../../../../src/core/infrastructure/api/v1/controllers/media/ImagesController.js';
import { VideosController } from '../../../../src/core/infrastructure/api/v1/controllers/media/VideosController.js';
import { ImageEditingController } from '../../../../src/core/infrastructure/api/v1/controllers/media/ImageEditingController.js';
import { SpeechController } from '../../../../src/core/infrastructure/api/v1/controllers/media/SpeechController.js';
import { imagesHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/images/ImagesRouter.openapi.js';
import { videosHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/videos/VideosRouter.openapi.js';
import { speechHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/audio/openapi/SpeechRouter.openapi.js';
import { audioHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/audio/openapi/AudioRouter.openapi.js';
import { ImageServiceImpl } from '../../../../src/core/domain/services/media/ImageServiceImpl.js';
import { VideoServiceImpl } from '../../../../src/core/domain/services/media/VideoServiceImpl.js';
import { ImageAppServiceImpl } from '../../../../src/core/application/services/media/ImageAppServiceImpl.js';
import { VideoAppServiceImpl } from '../../../../src/core/application/services/media/VideoAppServiceImpl.js';
import { DefaultContentMediaService } from '../../../../src/core/application/services/media/DefaultContentMediaService.js';
import { MediaDeliveryServiceImpl } from '../../../../src/core/application/services/media/MediaDeliveryServiceImpl.js';
import { MediaRepositoryImpl } from '../../../../src/core/infrastructure/persistence/repositories/media/MediaRepositoryImpl.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { ImageEditingAppServiceImpl } from '../../../../src/core/application/services/media/ImageEditingAppServiceImpl.js';
import { ImageEditInputServiceImpl } from '../../../../src/core/infrastructure/services/media/ImageEditInputServiceImpl.js';
import { ImageEditingProviderFactoryImpl } from '../../../../src/core/infrastructure/ai/images/editing/ImageEditingProviderFactoryImpl.js';
import { OpenAIImageEditingProvider } from '../../../../src/core/infrastructure/ai/images/editing/OpenAICompatibleImageEditingProvider.js';
import { KnexImageEditOperationRepository } from '../../../../src/core/infrastructure/persistence/repositories/media/KnexImageEditOperationRepository.js';
import { MediaUploadServiceImpl } from '../../../../src/core/application/services/media/MediaUploadServiceImpl.js';
import { SpeechAppServiceImpl } from '../../../../src/core/application/services/media/SpeechAppServiceImpl.js';
import { SpeechSynthesisError } from '../../../../src/core/domain/errors/SpeechSynthesisError.js';
import { validateImageEditRequest } from '../../../../src/core/domain/services/media/ImageEditPolicy.js';
import { defaultImageEditLimits } from '../../../../src/core/domain/models/images/ImageEditing.js';

import { setImmediate } from 'node:timers/promises';
import { MediaController } from '../../../../src/core/infrastructure/api/v1/controllers/media/MediaController.js';
import { MediaRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/library/MediaRouter.js';
import { MediaFormatPolicyImpl } from '../../../../src/core/infrastructure/services/media/MediaFormatPolicyImpl.js';
import { MediaAppServiceImpl } from '../../../../src/core/application/services/media/MediaAppServiceImpl.js';
import { mediaHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/library/openapi/MediaRouter.openapi.js';
import { VoiceSessionRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/live/VoiceSessionRouter.js';
import { VoiceRecordingExportService } from '../../../../src/core/application/services/voice/recordings/VoiceRecordingExportService.js';
import { KnexVoiceSessionRepository } from '../../../../src/core/infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { voiceSessionHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/live/openapi/VoiceSessionRouter.openapi.js';
import type { VoiceRecordingSegment } from '../../../../src/core/domain/models/voice/VoiceSession.js';
import express, { type Request, type Response } from 'express';
import { Readable } from 'node:stream';
import request from 'supertest';
import { TranscriptionAppService } from '../../../../src/core/application/services/media/TranscriptionAppService.js';
import { transcriptionFailure } from '../../../../src/core/infrastructure/ai/speech/stt/TranscriptionHttp.js';

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}

function validator(contract: HttpApiContract, path: string, suffix: string, method = 'post') {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(createDocument({ openapi: '3.1.1', info: { title: 'Media services', version: 'test' }, paths: contract.paths }), 'https://gaia.example/media-services');
  const escaped = path.replaceAll('~', '~0').replaceAll('/', '~1');
  const validate = ajv.getSchema(`https://gaia.example/media-services#/paths/${escaped}/${method}/${suffix}`);
  assert(validate, `${path} ${suffix} schema exists`);
  return validate;
}

function assertResponse(contract: HttpApiContract, path: string, response: ReturnType<typeof createResponse<Response>>, method = 'post') {
  const validate = validator(contract, path, `responses/${response.statusCode}/content/application~1json/schema`, method);
  assert.equal(validate(response._getJSONData()), true, JSON.stringify(validate.errors));
}

const at = new Date('2026-10-24T12:00:00.000Z');

function media(type: 'image' | 'video', id = 'media-output'): Media {
  return { id, userId: 'owner', type, mimeType: type === 'image' ? 'image/png' : 'video/mp4', fileName: type === 'image' ? 'output.png' : 'output.mp4',
    bucket: 'private', key: id, contentHash: 'a'.repeat(64), fileSize: 5, origin: 'generated', status: 'ready', referenceState: 'independent',
    uploadLeaseToken: null, uploadLeaseExpiresAt: null, uploadAttempts: 1, lastUploadError: null,
    createdAt: at, updatedAt: at, metadata: null, duration: null, resolution: null, prompt: null, generationModel: null, listedAt: null };
}

describe('Media application results match HTTP contracts', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('describes Muse Video references, audio modes and limits without widening other models', () => {
    const validate = validator(videosHttpContract, '/', 'requestBody/content/application~1json/schema');
    const references = Array.from({ length: 31 }, (_, index) => ({
      mediaId: 'saved-' + index, role: 'reference',
    }));
    const request = {
      model: 'meta/muse-video-2.0', prompt: 'Continue the previous video.',
      operation: 'extend', aspectRatio: '3:4', duration: 30, resolution: '720p',
      references, audioReferenceMode: 'voice',
    };

    assert.equal(validate(request), true, JSON.stringify(validate.errors));
    assert.equal(validate({ ...request, audioReferenceMode: 'soundtrack' }), false);
    assert.equal(validate({ ...request, operation: 'edit' }), false);
    const edit = { ...request, operation: 'edit', references: references.slice(0, 30), audioReferenceMode: 'soundtrack' };
    assert.equal(validate(edit), true, JSON.stringify(validate.errors));

    for (const invalid of [
      { duration: 3 }, { duration: 31 }, { audio: false }, { renderMode: 'fast' },
      { resolution: '1080p' }, { aspectRatio: 'adaptive' }, { references: [] },
      { references: [{ mediaId: 'first', role: 'firstFrame' }] },
    ]) {
      assert.equal(validate({ ...edit, ...invalid }), false, JSON.stringify(invalid));
    }

    const wan = { model: 'alibaba/happywan', prompt: 'Animate', references: references.slice(0, 1) };
    assert.equal(validate(wan), true, JSON.stringify(validate.errors));
    assert.equal(validate({ ...wan, audioReferenceMode: 'voice' }), false);
  });

  it('keeps video delivery flags optional and typed on the shared media error', () => {
    const validate = validator(videosHttpContract, '/', 'responses/400/content/application~1json/schema');
    const failure = { error: 'Video request rejected' };

    assert.equal(validate(failure), true);
    assert.equal(validate({ ...failure, uncertain: false, completionNotified: true }), true);
    assert.equal(validate({ ...failure, completionNotified: 'yes' }), false);
  });

  for (const type of ['image', 'video'] as const) {
    it(`returns full ${type} media DTOs through the application service, mapper and controller`, async () => {
      const content = sandbox.createStubInstance(DefaultContentMediaService);
      content.storeContentMedia.resolves([{ type, mediaId: 'media-output' }]);
      const repository = sandbox.createStubInstance(MediaRepositoryImpl);
      repository.updateGenerationDetails.resolves(media(type));
      const delivery = sandbox.createStubInstance(MediaDeliveryServiceImpl);
      delivery.createDeliveryUrl.resolves({ url: 'https://gaia.example/media/content/synthetic', expiresAt: at });
      const logger = sandbox.createStubInstance(WinstonLoggerService);
      const response = createResponse<Response>({ eventEmitter: EventEmitter });
      const req = createRequest({ userId: 'owner', body: { prompt: 'A forest' } });
      if (type === 'image') {
        const provider = sandbox.createStubInstance(ImageServiceImpl);
        provider.generateImages.resolves(['data:image/png;base64,cG5n']);
        provider.getDefaultModel.returns('synthetic/image');
        const application = new ImageAppServiceImpl(provider, logger, content, repository, delivery);
        await new ImagesController(logger, application).generateImagesFromPrompt(req, response);
      } else {
        const provider = sandbox.createStubInstance(VideoServiceImpl);
        provider.generateVideo.resolves(new Uint8Array([1, 2, 3]));
        provider.getDefaultModel.returns('synthetic/video');
        const application = new VideoAppServiceImpl(provider, logger, content, repository, delivery);
        const createNotification = sandbox.stub().resolves();
        Object.assign(req, { query: { delivery: 'library' } });
        await new VideosController(logger, application, { createNotification }).generateVideoFromPrompt(req, response);
        assert.equal(response._getJSONData().completionNotified, true);
        sinon.assert.calledOnceWithMatch(createNotification, { userId: 'owner', sourceId: 'media-output' });
      }
      assert.equal(response.statusCode, 200);
      const body = response._getJSONData();
      assert.equal(body.media[0].id, 'media-output');
      assert.equal('mediaId' in body.media[0], false);
      assert.equal(body.media[0].signedUrl, 'https://gaia.example/media/content/synthetic');
      assertResponse(type === 'image' ? imagesHttpContract : videosHttpContract, '/', response);
    });
  }

  it('documents the actual image policy checks without changing runtime validation', () => {
    const validate = validator(imagesHttpContract, '/edits', 'requestBody/content/application~1json/schema');
    for (const sample of [
      { inputMediaIds: ['source'], prompt: 'Make it blue' }, { inputMediaIds: ['source'], prompt: '  Make it blue  ' },
      { inputMediaIds: ['source'], prompt: ' \t\n' }, { inputMediaIds: [''], prompt: 'Blue' },
      { inputMediaIds: ['source', 'source'], prompt: 'Blue' }, { inputMediaIds: ['invalid/id'], prompt: 'Blue' },
      { inputMediaIds: ['source'], prompt: 'Blue', maskMediaId: 'mask' }, { inputMediaIds: ['source'], prompt: 'Blue', maskMediaId: '../invalid' },
    ]) {
      let accepted = true;
      try { validateImageEditRequest(sample, defaultImageEditLimits); } catch { accepted = false; }
      assert.equal(validate(sample), accepted, JSON.stringify(sample));
    }
  });

  it('accepts only authenticated, source-bound mask uploads and returns the documented media ID', async () => {
    const application = sandbox.createStubInstance(ImageEditingAppServiceImpl);
    application.uploadMask.resolves({ mediaId: 'mask' });
    const controller = new ImageEditingController(application);
    const body = { maskSourceMediaId: 'source', dataUrl: 'data:image/png;base64,YQ==' };
    for (const [userId, input, status] of [[undefined, body, 401], ['owner', { ...body, maskSourceMediaId: '../other' }, 400],
      ['owner', body, 200]] as const) {
      const response = createResponse<Response>({ eventEmitter: EventEmitter });
      await controller.uploadMask(createRequest({ userId, body: input }), response);
      assert.equal(response.statusCode, status);
      assertResponse(imagesHttpContract, '/edits/masks', response);
    }
    sinon.assert.calledOnceWithMatch(application.uploadMask, 'owner', 'source', body.dataUrl);
  });

  it('returns the documented 410 when a completed image edit replay output was removed', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.withArgs('ai.images.editing.defaultModel').returns('openai/gpt-image-2');
    config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('synthetic-key');
    const provider = sandbox.createStubInstance(OpenAIImageEditingProvider);
    provider.getModels.returns(new OpenAIImageEditingProvider(config).getModels());
    provider.editImages.resolves([{ data: Buffer.from('png'), mimeType: 'image/png' }]);
    const providers = sandbox.createStubInstance(ImageEditingProviderFactoryImpl);
    providers.getModels.returns([]);
    providers.getProvider.returns(provider);
    const inputs = sandbox.createStubInstance(ImageEditInputServiceImpl);
    inputs.authorize.resolves([media('image', 'source')]);
    inputs.read.resolves([{ data: Buffer.from('png'), mimeType: 'image/png' }]);
    const operations = sandbox.createStubInstance(KnexImageEditOperationRepository);
    operations.claim.callsFake(async input => ({ claimed: true, operation: { ...input, status: 'processing' } }));
    operations.complete.resolves(true);
    const uploads = sandbox.createStubInstance(MediaUploadServiceImpl);
    uploads.store.resolves(media('image'));
    const repository = sandbox.createStubInstance(MediaRepositoryImpl);
    const application = new ImageEditingAppServiceImpl(config, providers, inputs, operations, uploads, unused(), repository, unused());
    const body = { inputMediaIds: ['source'], prompt: 'Make it blue' };
    const result = await application.edit('owner', body, { idempotencyKey: 'synthetic-key' });
    operations.find.resolves({ ...operations.claim.firstCall.args[0], status: 'completed', result });
    repository.findByIdsForUser.resolves([]);
    const response = createResponse<Response>({ eventEmitter: EventEmitter });
    await new ImageEditingController(application).edit(createRequest({ userId: 'owner', body, headers: { 'idempotency-key': 'synthetic-key' } }), response);
    assert.equal(response.statusCode, 410);
    assert.equal(response._getJSONData().code, 'image_edit_result_unavailable');
    assertResponse(imagesHttpContract, '/edits', response);
    sinon.assert.calledOnce(provider.editImages);

    const validateKey = validator(imagesHttpContract, '/edits', 'parameters/0/schema');
    for (const key of ['has space', 'invalid/key', 'x'.repeat(201)]) {
      const failure = createResponse<Response>({ eventEmitter: EventEmitter });
      await new ImageEditingController(application).edit(createRequest({ userId: 'owner', body, headers: { 'idempotency-key': key } }), failure);
      assert.equal(failure.statusCode, 422);
      assert.equal(failure._getJSONData().code, 'image_edit_invalid_key');
      assert.equal(validateKey(key), false);
    }
  });

  it('documents synthesized-audio timeout and cancellation errors on direct and audio-alias operations', async () => {
    const service = sandbox.createStubInstance(SpeechAppServiceImpl);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const controller = new SpeechController(service, logger, unused(), unused());
    for (const category of ['timeout', 'cancelled'] as const) {
      service.synthesizeResult.rejects(new SpeechSynthesisError(category));
      const response = createResponse<Response>({ eventEmitter: EventEmitter });
      await controller.synthesize(createRequest({ userId: 'owner', body: { text: 'Hello', voiceName: 'synthetic' } }), response);
      assert.equal(response.statusCode, category === 'timeout' ? 504 : 408);
      assertResponse(speechHttpContract, '/tts/synthesize', response);
      assertResponse(audioHttpContract, '/speech/tts/synthesize', response);
    }
  });

  it('validates multipart image uploads and returns an owned Library item', async () => {
    const delivery = sandbox.createStubInstance(MediaDeliveryServiceImpl);
    delivery.createDeliveryUrl.resolves({ url: 'https://gaia.example/media/content/synthetic', expiresAt: at });
    const uploads = sandbox.createStubInstance(MediaUploadServiceImpl);
    uploads.store.resolves({
      ...media('image'), origin: 'uploaded', listedAt: at, fileName: 'forest.png',
    });
    const application = new MediaAppServiceImpl(
      unused(), unused(), unused(), delivery, new MediaFormatPolicyImpl(), uploads,
    );
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { userId: req.get('x-test-user') });
      next();
    });
    app.use('/media', new MediaRouter(new MediaController(application)).router);
    const path = '/media/images';
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTtUAAAAASUVORK5CYII=', 'base64');
    const post = () => request(app).post(path).set('x-test-user', 'owner');

    const responses = [
      await request(app).post(path).expect(401),
      await post().attach('file', png, 'forest.png').expect(400),
      await post().attach('image', Buffer.from('<svg/>'), 'forest.png').expect(415),
      await post().attach('image', Buffer.alloc(20 * 1024 * 1024 + 1), 'forest.png').expect(413),
      await post().attach('image', png, 'forest.png').expect(201),
    ];
    for (const response of responses) {
      const validate = validator(mediaHttpContract, '/images', `responses/${response.status}/content/application~1json/schema`);
      assert.equal(validate(response.body), true, JSON.stringify(validate.errors));
    }
    sinon.assert.calledOnceWithMatch(uploads.store, {
      userId: 'owner', type: 'image', mimeType: 'image/png', origin: 'uploaded',
      displayFileName: 'forest.png', listedAt: sinon.match.date,
    });
  });

  it('reports unsupported image/audio originals and unavailable deletion storage through the real media service', async () => {
    const repository = sandbox.createStubInstance(MediaRepositoryImpl);
    repository.findByIdForUser.resolves(media('video'));
    repository.claimDeletion.resolves(media('image'));
    const storage = { deleteObject: sandbox.stub().rejects(new Error('Synthetic storage outage')) } as unknown as ConstructorParameters<typeof MediaAppServiceImpl>[2];
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const controller = new MediaController(new MediaAppServiceImpl(logger, repository, storage, unused(), unused(), unused()));
    for (const [method, path] of [['downloadImage', '/{id}/download'], ['downloadAudio', '/{id}/audio/download']] as const) {
      const response = createResponse<Response>({ eventEmitter: EventEmitter });
      await controller[method](createRequest({ userId: 'owner', params: { id: 'media-output' } }), response);
      assert.equal(response.statusCode, 415);
      assertResponse(mediaHttpContract, path, response, 'get');
    }
    const response = createResponse<Response>({ eventEmitter: EventEmitter });
    await controller.deleteMedia(createRequest({ userId: 'owner', params: { id: 'media-output' } }), response);
    assert.equal(response.statusCode, 503);
    assert.equal(response._getJSONData().code, 'content_storage_unavailable');
    assertResponse(mediaHttpContract, '/{id}', response, 'delete');
    sinon.assert.notCalled(repository.completeDeletion);
  });

  for (const type of ['image', 'audio'] as const) {
    it(`preserves the real four-reader ${type} download admission limit`, async () => {
      const repository = sandbox.createStubInstance(MediaRepositoryImpl);
      repository.findByIdForUser.resolves(type === 'image' ? media('image') : { ...media('image'), type: 'audio', mimeType: 'audio/wav' });
      let rejectReads!: (reason: Error) => void;
      const held = new Promise<Buffer>((_resolve, reject) => { rejectReads = reject; });
      const getObject = sandbox.stub().returns(held);
      const storage = { getObject } as unknown as ConstructorParameters<typeof MediaAppServiceImpl>[2];
      const application = new MediaAppServiceImpl(unused(), repository, storage, unused(), unused(), unused());
      const reads = Array.from({ length: 4 }, () => type === 'image' ? application.downloadImage('media-output', 'owner') : application.downloadAudio('media-output', 'owner'));
      try {
        await setImmediate();
        sinon.assert.callCount(getObject, 4);
        const response = createResponse<Response>({ eventEmitter: EventEmitter });
        const controller = new MediaController(application);
        await (type === 'image' ? controller.downloadImage : controller.downloadAudio).call(controller, createRequest({ userId: 'owner', params: { id: 'media-output' } }), response);
        assert.equal(response.statusCode, 429);
        assertResponse(mediaHttpContract, type === 'image' ? '/{id}/download' : '/{id}/audio/download', response, 'get');
      } finally {
        rejectReads(new Error('Release controlled reads'));
        await Promise.allSettled(reads);
      }
    });
  }

  it('returns export-size and admission errors from the actual voice export service and router', async () => {
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    sessions.find.resolves({
      sessionId: 'session-1', conversationId: 'conversation-1', userId: 'owner', ownerId: 'worker-1',
      epoch: 1, generation: 1, contextRevision: 1, modelId: 'synthetic', voice: 'synthetic', status: 'closed',
      startedAt: 1, updatedAt: 2, leaseExpiresAt: 3, recordingStatus: 'available', usageComplete: true,
    });
    const segment: VoiceRecordingSegment = {
      id: 'segment-1', sessionId: 'session-1', epoch: 1, index: 1, kind: 'full_call', status: 'finalizing',
      startMs: 0, endMs: 1000, sampleRate: 24000, channels: 1, timing: 'gaia_monotonic', outputProvenance: 'generated', gaps: [],
    };
    const exports = new VoiceRecordingExportService(sessions, unused(), unused());
    const api = express().use((req, _res, next) => { Object.assign(req, { userId: 'owner' }); next(); }, new VoiceSessionRouter(unused(), unused(), exports, unused()).router);
    const path = '/sessions/{sessionId}/recordings/export';
    const check = (status: number, body: unknown) => {
      const validate = validator(voiceSessionHttpContract, path, `responses/${status}/content/application~1json/schema`, 'get');
      assert.equal(validate(body), true, JSON.stringify(validate.errors));
    };
    sessions.recordings.resolves(Array.from({ length: 10_001 }, (_unused, index) => ({ ...segment, id: `segment-${index}`, index })));
    const excess = await request(api).get('/sessions/session-1/recordings/export').expect(413);
    check(excess.status, excess.body);
    sessions.recordings.resolves([segment]);
    const active = await exports.open('session-1', 'owner', 'full_call', new AbortController().signal);
    try {
      const busy = await request(api).get('/sessions/session-1/recordings/export').expect(429);
      check(busy.status, busy.body);
    } finally { active.release(); }
  });

  it('preserves additional provider client-error statuses before transcription streaming begins', async () => {
    const transcription = sandbox.createStubInstance(TranscriptionAppService);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const controller = new SpeechController(unused(), logger, transcription, unused());
    for (const status of [404, 409, 408]) {
      transcription.transcribe.rejects(transcriptionFailure(status));
      const response = createResponse<Response>({ eventEmitter: EventEmitter });
      const req = createRequest<Request>({ body: {} });
      req.files = [{
        fieldname: 'audio', buffer: Buffer.from('synthetic audio'), originalname: 'audio.wav', mimetype: 'audio/wav',
        encoding: '7bit', size: 15, destination: '', filename: 'audio.wav', path: '', stream: Readable.from('synthetic audio'),
      }];
      await controller.recognize(req, response);
      assert.equal(response.statusCode, status);
      for (const [contract, path] of [[speechHttpContract, '/stt/recognize'], [audioHttpContract, '/speech/stt/recognize']] as const) {
        const key = contract.paths[path]?.post?.responses[String(status) as '400'] ? String(status) : '4XX';
        const validate = validator(contract, path, `responses/${key}/content/application~1json/schema`);
        assert.equal(validate(response._getJSONData()), true, JSON.stringify(validate.errors));
      }
    }
  });
});
