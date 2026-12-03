import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { createDocument } from 'zod-openapi';
import { MediaContentController } from '../../../../src/core/infrastructure/api/v1/controllers/media/MediaContentController.js';
import { SpeechController } from '../../../../src/core/infrastructure/api/v1/controllers/media/SpeechController.js';
import { MediaContentRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/library/MediaContentRouter.js';
import { SpeechRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/audio/SpeechRouter.js';
import { mediaContentHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/library/openapi/MediaContentRouter.openapi.js';
import { imagesHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/images/ImagesRouter.openapi.js';
import {
  speechHttpContract,
  transcriptionEvent,
  transcriptionResult,
} from '../../../../src/core/infrastructure/api/v1/routers/media/audio/openapi/SpeechRouter.openapi.js';
import { realtimeHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/live/openapi/RealtimeRouter.openapi.js';
import { startRealtimeBootstrapFixture } from '../../../integration/realtime/support/RealtimeBootstrapFixture.js';
import { SpeechAppServiceImpl } from '../../../../src/core/application/services/media/SpeechAppServiceImpl.js';
import { TranscriptionAppService } from '../../../../src/core/application/services/media/TranscriptionAppService.js';
import { SpeechAudioInspectorImpl } from '../../../../src/core/infrastructure/ai/speech/tts/SpeechAudioInspectorImpl.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import type { AuthMiddleware } from '../../../../src/core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import {
  BlobRangeNotSatisfiableError,
  InvalidBlobDeliveryTokenError,
} from '../../../../src/core/domain/ports/services/storage/SignedBlobContentService.js';
import { RealtimeMediaController } from '../../../../src/modules/realtime-media/infrastructure/api/RealtimeMediaController.js';
import { RealtimeMediaRouter } from '../../../../src/modules/realtime-media/infrastructure/api/RealtimeMediaRouter.js';
import { RealtimeMediaAppServiceImpl } from '../../../../src/modules/realtime-media/application/services/RealtimeMediaAppServiceImpl.js';
import {
  realtimeMediaHttpContract,
  realtimeMediaSession,
} from '../../../../src/modules/realtime-media/infrastructure/api/openapi/RealtimeMediaRouter.openapi.js';

describe('Media HTTP protocol contracts', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('emits ordinary OpenAPI parameters and response headers', () => {
    const content = createDocument({
      openapi: '3.1.1',
      info: { title: 'Media content', version: '1' },
      paths: mediaContentHttpContract.paths,
    });
    const parameters = content.paths?.['/{token}']?.get?.parameters;
    assert(parameters);
    assert.deepEqual(
      parameters.map((parameter) =>
        '$ref' in parameter ? parameter : [parameter.name, parameter.in, parameter.schema],
      ),
      [
        ['token', 'path', { type: 'string', minLength: 1 }],
        ['download', 'query', { type: 'string', const: '1' }],
        ['Range', 'header', { type: 'string' }],
      ],
    );
    const response = content.paths?.['/{token}']?.get?.responses?.['206'];
    assert(response && !('$ref' in response));
    assert.deepEqual(response.headers?.['Content-Range'], { schema: { type: 'string' }, example: 'bytes 0-1023/2048' });
    const images = createDocument({
      openapi: '3.1.1',
      info: { title: 'Images', version: '1' },
      paths: imagesHttpContract.paths,
    });
    const key = images.paths?.['/edits']?.post?.parameters?.[0];
    assert(key && !('$ref' in key));
    assert.equal(key.name, 'Idempotency-Key');
    assert.equal(key.required, true);
    assert.deepEqual(key.schema, { type: 'string', minLength: 1, maxLength: 200, pattern: '^[a-zA-Z0-9_.:-]+$' });
  });

  it('serves capability-authorized range bytes, download headers and bodyless HEAD', async () => {
    const openSignedContent = sandbox.stub().callsFake(async (_token: string, range?: string) => ({
      stream: Readable.from(range ? 'bc' : 'abcd'),
      contentType: 'text/plain',
      contentDisposition: 'inline; filename="sample.txt"',
      downloadContentDisposition: 'attachment; filename="sample.txt"',
      contentLength: range ? 2 : 4,
      totalLength: 4,
      etag: '"sample"',
      lastModified: new Date('2026-10-23T12:00:00Z'),
      ...(range ? { range: { start: 1, end: 2 } } : {}),
    }));
    const app = express();
    app.use(
      new MediaContentRouter(new MediaContentController({ openSignedContent, createSignedContentUrl: sandbox.stub() }))
        .router,
    );
    const partial = await request(app).get('/capability?download=1').set('Range', 'bytes=1-2').expect(206);
    assert.equal(partial.text, 'bc');
    assert.equal(partial.headers['content-range'], 'bytes 1-2/4');
    assert.equal(partial.headers['content-disposition'], 'attachment; filename="sample.txt"');
    assert.equal(partial.headers['cross-origin-resource-policy'], 'cross-origin');
    sinon.assert.calledWithExactly(openSignedContent, 'capability', 'bytes=1-2');
    const head = await request(app).head('/capability').expect(200);
    assert.equal(head.text, undefined);
    assert.equal(head.headers['content-length'], '4');
    openSignedContent.rejects(new InvalidBlobDeliveryTokenError());
    await request(app).get('/invalid').expect(403);
    openSignedContent.rejects(new BlobRangeNotSatisfiableError(4));
    const invalidRange = await request(app).get('/capability').set('Range', 'bytes=8-9').expect(416);
    assert.equal(invalidRange.headers['content-range'], 'bytes */4');
    assert.deepEqual(mediaContentHttpContract.paths['/{token}']?.get?.security, []);
  });

  function speechApp() {
    const transcription = sandbox.createStubInstance(TranscriptionAppService);
    const controller = new SpeechController(
      sandbox.createStubInstance(SpeechAppServiceImpl),
      sandbox.createStubInstance(WinstonLoggerService),
      transcription,
      sandbox.createStubInstance(SpeechAudioInspectorImpl),
    );
    const authenticate = async (req: Request, _res: Response, next: NextFunction) => {
      Object.assign(req, { userId: 'user-example' });
      next();
    };
    const auth = { authenticate } as unknown as AuthMiddleware;
    const config = sandbox.createStubInstance(ConfigService);
    config.getNumber.withArgs('ai.speech.transcription.maxUploadBytes').returns(1024);
    const app = express();
    app.use(new SpeechRouter(controller, auth, config).router);
    return { app, transcription };
  }

  it('parses real multipart fields into a JSON transcript and rejects duplicate upload parts', async () => {
    const { app, transcription } = speechApp();
    transcription.transcribe.resolves({
      text: 'Hello GAIA.',
      words: [{ text: 'Hello', startSeconds: 0, endSeconds: 0.4 }],
    });
    const response = await request(app)
      .post('/stt/recognize')
      .field('languages', '["en"]')
      .field('timestamps', 'true')
      .attach('file', Buffer.from('audio bytes'), 'sample.wav')
      .expect(200);
    assert(transcriptionResult.safeParse(response.body).success);
    assert.deepEqual(transcription.transcribe.firstCall.args[3]?.languages, ['en']);
    assert.equal(transcription.transcribe.firstCall.args[3]?.timestamps, true);
    await request(app)
      .post('/stt/recognize')
      .attach('file', Buffer.from('a'), 'a.wav')
      .attach('audio', Buffer.from('b'), 'b.wav')
      .expect(400);
    assert.equal(transcription.transcribe.callCount, 1);
    assert(speechHttpContract.paths['/stt/recognize']?.post?.requestBody);
  });

  it('streams named SSE JSON events and keeps post-header failures in the event stream', async () => {
    const { app, transcription } = speechApp();
    transcription.stream.callsFake(async function* () {
      yield { type: 'transcript.delta', delta: 'Hello' };
      throw new Error('provider secret must not escape');
    });
    const response = await request(app)
      .post('/stt/recognize')
      .field('stream', 'true')
      .attach('audio', Buffer.from('audio'), 'sample.wav')
      .expect(200);
    assert.match(response.headers['content-type'], /^text\/event-stream/);
    assert.equal(response.headers['x-accel-buffering'], 'no');
    const events = response.text
      .trim()
      .split('\n\n')
      .map((frame) => {
        const [name, data] = frame.split('\n');
        const event: unknown = JSON.parse(data!.slice('data: '.length));
        assert(transcriptionEvent.safeParse(event).success);
        assert.equal(name, `event: ${transcriptionEvent.parse(event).type}`);
        return transcriptionEvent.parse(event);
      });
    assert.deepEqual(events, [
      { type: 'transcript.delta', delta: 'Hello' },
      { type: 'transcript.failure', code: 'speech_recognition_failed', message: 'Transcription failed.' },
    ]);
    assert(!response.text.includes('provider secret'));
  });

  it('returns the ephemeral secret as a JSON string and SDP as HTML text', async () => {
    const fixture = await startRealtimeBootstrapFixture();
    try {
      fixture.provider.handleWebRtcOffer.resolves('v=0\r\ns=answer\r\n');
      const secret = await request(fixture.app).post('/api/v1/realtime/sessions')
        .auth(fixture.token, { type: 'bearer' }).send({ voice: 'marin' }).expect(200);
      assert.equal(secret.body, 'fixture-ephemeral-secret');
      const response = await request(fixture.app).post('/api/v1/realtime')
        .auth(fixture.token, { type: 'bearer' }).type('application/sdp').send('v=0\r\n').expect(200);
      assert.match(response.headers['content-type'], /^text\/html/);
      assert.equal(response.text, 'v=0\r\ns=answer\r\n');
      assert.equal(fixture.provider.handleWebRtcOffer.firstCall.args[0], 'v=0\r\n');
    } finally {
      await fixture.close();
    }
    const document = createDocument({
      openapi: '3.1.1',
      info: { title: 'Realtime', version: '1' },
      paths: realtimeHttpContract.paths,
    });
    const contractResponse = document.paths?.['/sessions']?.post?.responses?.['200'];
    assert(contractResponse && !('$ref' in contractResponse));
    assert.deepEqual(contractResponse.content?.['application/json']?.schema, { type: 'string' });
  });

  it('preserves exact webhook bytes and signature while bypassing account authentication', async () => {
    const service = sandbox.createStubInstance(RealtimeMediaAppServiceImpl);
    service.acceptWebhook.resolves();
    const authenticate = sandbox.stub().callsFake(async (_req: Request, res: Response) => {
      res.status(401).json({ error: 'Unauthorized' });
    });
    const app = express();
    app.use(
      express.json({
        type: ['application/json', 'application/webhook+json'],
        verify: (req, _res, buffer) => {
          Object.assign(req, { rawBody: buffer });
        },
      }),
    );
    app.use(
      new RealtimeMediaRouter(new RealtimeMediaController(service), { authenticate } as unknown as AuthMiddleware)
        .router,
    );
    const raw = '{ "id": "event-example", "event": "room_finished" }';
    const response = await request(app)
      .post('/livekit/webhook')
      .set('Content-Type', 'application/webhook+json')
      .set('Authorization', 'example-livekit-signature')
      .send(raw)
      .expect(200);
    assert.deepEqual(response.body, { accepted: true });
    sinon.assert.calledOnceWithExactly(service.acceptWebhook, raw, 'example-livekit-signature');
    sinon.assert.notCalled(authenticate);
    assert.deepEqual(realtimeMediaHttpContract.paths['/livekit/webhook']?.post?.security, [{ livekitSignature: [] }]);
    await request(app).get('/capabilities').expect(401);
    sinon.assert.calledOnce(authenticate);
  });

  it('serializes realtime-media dates and excludes internal provider keys from creation responses', async () => {
    const service = sandbox.createStubInstance(RealtimeMediaAppServiceImpl);
    const time = new Date('2026-10-23T12:00:00Z');
    service.createSession.resolves({
      id: 'session-example',
      userId: 'user-example',
      deviceId: '8e87dcbc-c9d7-4d82-9d82-a58360108ab3',
      sourceId: 'camera',
      profileId: '720p',
      transport: 'mqtt',
      state: 'starting',
      revision: 1,
      controlRevision: 1,
      provider: 'livekit',
      providerRoomId: 'private-room',
      activeSourceKey: 'private-source',
      idempotencyKey: 'example-session-key',
      leaseExpiresAt: time,
      maximumEndsAt: time,
      createdAt: time,
      updatedAt: time,
    });
    const authenticate = async (req: Request, _res: Response, next: NextFunction) => {
      Object.assign(req, { userId: 'user-example' });
      next();
    };
    const app = express();
    app.use(express.json());
    app.use(
      new RealtimeMediaRouter(new RealtimeMediaController(service), { authenticate } as unknown as AuthMiddleware)
        .router,
    );
    const response = await request(app)
      .post('/sessions')
      .send({
        deviceId: '8e87dcbc-c9d7-4d82-9d82-a58360108ab3',
        sourceId: 'camera',
        profileId: '720p',
        idempotencyKey: 'example-session-key',
        maximumSeconds: '60',
      })
      .expect(201);
    assert(realtimeMediaSession.safeParse(response.body).success);
    assert.equal(response.body.createdAt, time.toISOString());
    assert(!Object.hasOwn(response.body, 'providerRoomId'));
    assert(!Object.hasOwn(response.body, 'idempotencyKey'));
    assert.equal(service.createSession.firstCall.args[1].maximumSeconds, 60);
  });
});
