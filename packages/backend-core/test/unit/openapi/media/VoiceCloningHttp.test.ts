import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { VoiceManagementError } from '../../../../src/core/domain/models/voices/VoiceCloning.js';
import { ConfigService } from '@gaia-framework/config';
import { VoiceAppServiceImpl } from '../../../../src/core/application/services/media/VoiceAppServiceImpl.js';
import { VoiceController } from '../../../../src/core/infrastructure/api/v1/controllers/media/VoiceController.js';
import { VoiceRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/audio/VoiceRouter.js';
import type { AuthMiddleware } from '../../../../src/core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import { AuthMiddlewareImpl } from '../../../../src/infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';

// Exercise actual multipart middleware, controller validation and wire serialization.
describe('Personal voice HTTP contracts', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture(enabled = false) {
    const service = sandbox.createStubInstance(VoiceAppServiceImpl);
    const config = sandbox.createStubInstance(ConfigService);
    config.getBoolean.returns(enabled);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const auth: AuthMiddleware = sandbox.createStubInstance(AuthMiddlewareImpl);
    auth.authenticate = async (req, _res, next) => {
      req.userId = 'owner';
      next();
    };
    const controller = new VoiceController(service, logger, config);
    const api = express().use(new VoiceRouter(controller, auth, config).router);

    return { api, service, config };
  }

  it('advertises disabled cloning without querying the provider', async () => {
    const { api, service } = fixture();

    const response = await request(api).get('/cloning').expect(200);

    assert.deepEqual(response.body, {
      available: false,
      provider: 'elevenlabs',
      reason: 'Voice cloning is disabled on this server.',
    });
    sinon.assert.notCalled(service.cloningAvailability);
  });

  it('preserves the exact response for the legacy provider when MiniMax is unavailable', async () => {
    const { api, service, config } = fixture(true);
    service.cloningAvailability.resolves({ available: true });
    await request(api).get('/cloning').expect(200, { available: true, provider: 'elevenlabs' });

    config.getOptionalBoolean.withArgs('ai.speech.providers.minimax.enabled').returns(true);
    service.cloningAvailability.withArgs('minimax').resolves({ available: false });
    await request(api).get('/cloning').expect(200, { available: true, provider: 'elevenlabs' });
  });

  it('advertises MiniMax independently of the legacy default provider', async () => {
    const { api, service, config } = fixture(true);
    config.getOptionalBoolean.withArgs('ai.speech.providers.minimax.enabled').returns(true);
    service.cloningAvailability.withArgs().resolves({ available: false });
    service.cloningAvailability.withArgs('minimax').resolves({ available: true });
    await request(api)
      .get('/cloning')
      .expect(200, { available: false, provider: 'elevenlabs', providers: ['minimax'] });
  });

  it('lists existing owned voices while new cloning is disabled', async () => {
    const { api, service } = fixture();
    service.listOwnedVoices.resolves([]);

    await request(api).get('/mine').expect(200, { voices: [] });

    sinon.assert.calledOnceWithExactly(service.listOwnedVoices, 'owner');
  });

  it('rejects malformed labels before invoking creation', async () => {
    const { api, service } = fixture(true);

    await request(api)
      .post('/clone')
      .field('description', '')
      .field('labels', '{bad')
      .attach('files', Buffer.from('sample'), { filename: 'sample.wav', contentType: 'audio/wav' })
      .expect(400);

    sinon.assert.notCalled(service.cloneVoice);
  });

  it('bounds file count before provider execution', async () => {
    const { api, service } = fixture(true);
    let upload = request(api).post('/clone').field('description', '');
    for (let index = 0; index < 4; index += 1) {
      upload = upload.attach('files', Buffer.from('sample'), {
        filename: 'sample.wav',
        contentType: 'audio/wav',
      });
    }

    await upload.expect(400);

    sinon.assert.notCalled(service.cloneVoice);
  });

  it('rejects oversized samples before provider execution', async () => {
    const { api, service } = fixture(true);

    await request(api)
      .post('/clone')
      .field('description', '')
      .attach('files', Buffer.alloc(10 * 1024 * 1024 + 1), {
        filename: 'sample.wav',
        contentType: 'audio/wav',
      })
      .expect(413);

    sinon.assert.notCalled(service.cloneVoice);
  });

  it('rejects creation while disabled without contacting the provider', async () => {
    const { api, service } = fixture();

    await request(api)
      .post('/clone')
      .field('description', '')
      .attach('files', Buffer.from('sample'), { filename: 'sample.wav', contentType: 'audio/wav' })
      .expect(503);

    sinon.assert.notCalled(service.cloneVoice);
  });

  it('returns a conflict for an in-flight owner/name reservation', async () => {
    const { api, service } = fixture(true);
    service.cloneVoice.rejects(
      new VoiceManagementError(409, 'A voice with this name is already being created.'),
    );

    const response = await request(api)
      .post('/clone')
      .field('name', 'Personal')
      .field('description', '')
      .attach('files', Buffer.from('sample'), { filename: 'sample.wav', contentType: 'audio/wav' })
      .expect(409);

    assert.equal(response.body.error, 'A voice with this name is already being created.');
    sinon.assert.calledOnce(service.cloneVoice);
  });

  it('accepts multilingual labels within character limits even above the old multipart byte limit', async () => {
    const { api, service } = fixture(true);
    const labels = Object.fromEntries(
      Array.from({ length: 15 }, (_, index) => [`label${index}`, '声'.repeat(200)]),
    );
    const serialized = JSON.stringify(labels);
    assert.ok(serialized.length <= 4096);
    assert.ok(Buffer.byteLength(serialized, 'utf8') > 8192);
    service.cloneVoice.resolves({
      id: 'voice',
      userId: 'owner',
      provider: 'elevenlabs',
      externalVoiceId: 'remote',
      name: 'Personal',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });

    await request(api)
      .post('/clone')
      .field('name', 'Personal')
      .field('description', '')
      .field('labels', serialized)
      .attach('files', Buffer.from('sample'), { filename: 'sample.wav', contentType: 'audio/wav' })
      .expect(200);

    assert.deepEqual(JSON.parse(service.cloneVoice.firstCall.args[4]!), { ...labels, userId: 'owner' });
  });

  for (const length of [5000, 17000]) {
    it(`rejects labels above the character or byte boundary (${length}) before creation`, async () => {
      const { api, service } = fixture(true);
      const labels = JSON.stringify(
        Object.fromEntries(
          Array.from({ length: Math.ceil(length / 200) }, (_, index) => [
            `label${index}`,
            'x'.repeat(200),
          ]),
        ),
      );

      await request(api)
        .post('/clone')
        .field('name', 'Personal')
        .field('description', '')
        .field('labels', labels)
        .attach('files', Buffer.from('sample'), { filename: 'sample.wav', contentType: 'audio/wav' })
        .expect(400);

      sinon.assert.notCalled(service.cloneVoice);
    });
  }

  it('returns the documented not-found envelope for deletion without exposing database details', async () => {
    const { api, service } = fixture();
    service.deleteVoice.rejects(new VoiceManagementError(404, 'Voice not found.'));

    await request(api).delete('/not-a-uuid').expect(404, { error: 'Voice not found.' });

    sinon.assert.calledOnceWithExactly(service.deleteVoice, 'owner', 'not-a-uuid');
  });

  it('overrides caller-supplied ownership and serializes the saved voice', async () => {
    const { api, service } = fixture(true);
    service.cloneVoice.resolves({
      id: 'voice',
      userId: 'owner',
      provider: 'elevenlabs',
      externalVoiceId: 'remote',
      name: 'Mine',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });

    const response = await request(api)
      .post('/clone')
      .field('description', '')
      .field('name', 'Mine')
      .field('labels', JSON.stringify({ userId: 'other' }))
      .attach('files', Buffer.from('sample'), { filename: 'sample.wav', contentType: 'audio/wav' })
      .expect(200);

    assert.equal(service.cloneVoice.firstCall.args[0], 'owner');
    assert.equal(JSON.parse(service.cloneVoice.firstCall.args[4]!).userId, 'owner');
    assert.equal(response.body.createdAt, '2026-01-01T00:00:00.000Z');
  });
});
