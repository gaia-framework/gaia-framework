import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import nodeMocksHttp from 'node-mocks-http';
import sinon from 'sinon';
import { MusicController } from './MusicController.js';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { MusicAppService } from '../../../../../application/services/media/MusicAppService.js';
import { MusicGenerationFailure } from '../../../../../domain/ports/ai/music/MusicGenerationProvider.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';

describe('MusicController', () => {
  function fixture(library = true) {
    const music = sinon.createStubInstance(MusicAppService);
    music.generate.resolves({
      id: 'demo/track', userId: 'owner', type: 'audio', mimeType: 'audio/mpeg', fileName: 'track.mp3',
      bucket: 'private', key: 'track', contentHash: 'hash', fileSize: 1234, origin: 'generated',
      metadata: { music: true, musicContinuation: 'secret', songText: '# Daybreak\nIntro' },
      status: 'ready', referenceState: 'independent', uploadLeaseToken: null, uploadLeaseExpiresAt: null,
      uploadAttempts: 1, lastUploadError: null, createdAt: new Date(), updatedAt: new Date(),
    });
    const createDeliveryUrl = sinon.stub().resolves({ url: '/stream', expiresAt: new Date() });
    const createNotification = sinon.stub().resolves({});
    const controller = new MusicController(
      music, { createDeliveryUrl }, { createNotification }, sinon.createStubInstance(WinstonLoggerService),
    );
    const req = nodeMocksHttp.createRequest<AuthenticatedRequest>({
      userId: 'owner', body: { prompt: '  Soft bells  ' }, query: library ? { delivery: 'library' } : {},
    });
    const res = nodeMocksHttp.createResponse({ eventEmitter: EventEmitter });
    return { controller, req, res, music, createDeliveryUrl, createNotification };
  }

  it('returns an empty catalog without a default when music is disabled', () => {
    const { controller, res, music } = fixture();
    music.models.returns([]);
    controller.listModels(res);

    assert.deepEqual(res._getJSONData(), { models: [], defaultModel: '' });
    sinon.assert.notCalled(music.generate);
  });

  it('uses the first registered music model as the default without invoking a provider', () => {
    const { controller, res, music } = fixture();
    music.models.returns([{
      id: 'fixture/song', provider: 'fixture', providerModel: 'song', displayName: 'Song', type: 'music',
      capabilities: {
        formats: ['mp3', 'wav'], audioReference: true, editing: true,
        minReferenceSeconds: 3, maxReferenceSeconds: 307, maxReferenceBytes: 67108864, uploadPartBytes: 8388608,
      },
    }]);
    controller.listModels(res);

    assert.deepEqual(res._getJSONData(), { models: music.models(), defaultModel: 'fixture/song' });
    sinon.assert.notCalled(music.generate);
  });

  it('rejects an invalid delivery mode or request before calling a provider', async () => {
    for (const query of [{ delivery: 'queue' }, { delivery: 'library' }]) {
      const { controller, req, res, music, createNotification } = fixture();
      req.query = query;
      if (query.delivery === 'library') req.body.continuation = 'invalid';
      await controller.generate(req, res);
      assert.equal(res.statusCode, 400);
      sinon.assert.notCalled(music.generate);
      sinon.assert.notCalled(createNotification);
    }
  });

  it('delivers one notification and returns only the public track and playback link', async () => {
    const { controller, req, res, music, createNotification } = fixture();
    await controller.generate(req, res);
    sinon.assert.calledOnceWithExactly(music.generate, 'owner', { prompt: 'Soft bells' }, undefined);
    sinon.assert.calledOnceWithMatch(createNotification, {
      type: 'media.music_saved', userId: 'owner', action: { href: '/library?music=demo%2Ftrack' },
    });
    const result = res._getJSONData();
    assert.equal(result.completionNotified, true);
    assert.equal(result.media[0].signedUrl, '/stream');
    assert.deepEqual(result.media[0].metadata, { music: true, songTitle: 'Daybreak', songText: 'Intro' });
    assert.doesNotMatch(JSON.stringify([result, createNotification.args]), /private|secret/);
  });

  it('finishes a library request after disconnect without writing to the closed response', async () => {
    const { controller, req, res, music, createDeliveryUrl, createNotification } = fixture();
    const completion = controller.generate(req, res);
    res.emit('close');
    await completion;
    assert.equal(music.generate.firstCall.args[2], undefined);
    sinon.assert.calledOnce(createNotification);
    sinon.assert.notCalled(createDeliveryUrl);
    assert.equal(res._isEndCalled(), false);
  });

  it('propagates an ordinary request disconnect and skips library notifications', async () => {
    const { controller, req, res, music, createNotification } = fixture(false);
    const completion = controller.generate(req, res);
    res.emit('close');
    await completion;
    assert.equal(music.generate.firstCall.args[2]?.aborted, true);
    sinon.assert.notCalled(createNotification);
  });

  it('never reports generation failure after a successful save if the delivery link fails', async () => {
    const { controller, req, res, music, createNotification, createDeliveryUrl } = fixture();
    createDeliveryUrl.rejects(new Error('internal'));
    await controller.generate(req, res);
    sinon.assert.calledOnce(music.generate);
    sinon.assert.calledOnceWithMatch(createNotification, { type: 'media.music_saved' });
    assert.equal(res.statusCode, 502);
    assert.match(res._getJSONData().error, /Music saved/);
    assert.equal(res._getJSONData().completionNotified, true);
  });

  it('returns an uncertain outcome once if the provider response is lost', async () => {
    const { controller, req, res, music, createNotification } = fixture();
    music.generate.rejects(new MusicGenerationFailure('music_provider_failed', 502, 'Check your library.', true));
    await controller.generate(req, res);
    sinon.assert.calledOnce(music.generate);
    sinon.assert.calledOnceWithMatch(createNotification, { type: 'media.music_failed' });
    assert.equal(res.statusCode, 502);
    assert.equal(res._getJSONData().uncertain, true);
    assert.equal(res._getJSONData().completionNotified, true);
  });
});
