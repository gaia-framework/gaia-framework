import assert from 'node:assert/strict';
import { withinRun, type Operation } from '../../../../shared/utils/diagnostics/RunOperations.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sinon from 'sinon';
import type { Media } from '../../../domain/models/media/Media.js';
import { musicRequest } from '../../../domain/models/media/MusicRequest.js';
import type { GenerateMusicParams, GeneratedMusic, MusicGenerationModelInfo } from '../../../domain/ports/ai/music/MusicGenerationProvider.js';
import { MusicProviderRegistry } from '../../../domain/services/media/MusicProviderRegistry.js';
import { pcmToWav } from '../../../infrastructure/services/audio/TranscriptionWav.js';
import { MediaMapper } from '../../mappers/media/MediaMapper.js';
import type { StoreMediaUploadInput } from './MediaUploadService.js';
import { MusicAppService } from './MusicAppService.js';

describe('MusicAppService', () => {
  const prompt = 'A quiet instrumental with piano and bass.';
  const source: Media = {
    id: 'track', userId: 'owner', type: 'audio', mimeType: 'audio/wav', fileName: 'song.wav',
    bucket: 'private', key: 'song.wav', contentHash: 'hash', fileSize: 1024,
    status: 'ready', origin: 'generated', referenceState: 'independent', generationModel: 'fixture/song',
    metadata: { music: true, editable: true, musicContinuation: 'private-session' },
    uploadLeaseToken: null, uploadLeaseExpiresAt: null, uploadAttempts: 1, lastUploadError: null,
    createdAt: new Date(), updatedAt: new Date(),
  };

  function fixture() {
    const model: MusicGenerationModelInfo = {
      id: 'fixture/song', provider: 'fixture', providerModel: 'song', displayName: 'Song', type: 'music',
      capabilities: {
        formats: ['wav'], audioReference: true, editing: true, minReferenceSeconds: 3, maxReferenceSeconds: 307,
        maxReferenceBytes: 64 * 1024 ** 2, uploadPartBytes: 8 * 1024 ** 2,
      },
    };
    const registry = new MusicProviderRegistry();
    const generateMusic = sinon.stub<[GenerateMusicParams], Promise<GeneratedMusic>>();
    registry.register({ id: model.provider, getModels: () => [model], generateMusic });

    const findByIdForUser = sinon.stub().resolves(source);
    const getObject = sinon.stub();
    const validate = sinon.stub().resolves({ mimeType: 'audio/wav', extension: 'wav' });
    const store = sinon.stub<[StoreMediaUploadInput], Promise<Media>>();
    const service = new MusicAppService(
      registry, { findByIdForUser } as never, { getObject } as never, { validate }, { store },
    );

    return { service, model, findByIdForUser, getObject, generateMusic, validate, store };
  }

  it('presents titles and timed sections without private state or score controls', () => {
    const songText = '# Sunrise\n> Opening piano\n> is_full_song: false\n> duration_secs: 54\n> mosic: 4.5\n> bpm: 118\n\n## Verse [0:10]\nA lyric';
    const track = { ...source, metadata: { ...source.metadata, songText } };
    const delivery = { url: '/audio', expiresAt: new Date() };
    assert.deepEqual(MediaMapper.toDto(track, delivery).metadata, {
      music: true, editable: true, songTitle: 'Sunrise', songText: 'Opening piano\n118 BPM\n\nVerse [0:10]\nA lyric',
    });
    assert.equal(track.metadata.songText, songText);
    const ordinary = { ...source, metadata: { songText } };
    assert.deepEqual(MediaMapper.toDto(ordinary, delivery).metadata, { songText });
  });

  it('requires a nonblank prompt, at most one source and no client-supplied continuation', () => {
    assert.deepEqual(musicRequest.parse({ prompt: '  Piano  ' }), { prompt: 'Piano' });
    for (const input of [
      { prompt: '  ' },
      { prompt: 'A'.repeat(8001) },
      { prompt, referenceMediaId: source.id, editMediaId: source.id },
      { prompt, continuation: 'untrusted-state' },
    ]) {
      assert.equal(musicRequest.safeParse(input).success, false);
    }
  });

  it('rejects unknown models, unsupported formats and cancellation before looking up attachments', async () => {
    const { service, findByIdForUser, generateMusic } = fixture();
    const request = { prompt, referenceMediaId: source.id };

    await assert.rejects(service.generate('owner', { ...request, model: 'absent/song' }), { code: 'music_model_unavailable' });
    await assert.rejects(service.generate('owner', { ...request, format: 'mp3' }), { code: 'music_format_unsupported' });
    await assert.rejects(service.generate('owner', request, AbortSignal.abort()), { name: 'AbortError' });

    sinon.assert.notCalled(findByIdForUser);
    sinon.assert.notCalled(generateMusic);
  });

  it('prevents an unrelated provider from claiming a saved music model ID after restart', () => {
    const { model, generateMusic } = fixture();
    const registry = new MusicProviderRegistry();
    assert.throws(() => registry.register({
      id: 'other', getModels: () => [{ ...model, provider: 'other' }], generateMusic,
    }), /Invalid or duplicate music model/);
    assert.deepEqual(registry.models(), []);
  });

  it('checks ownership and readiness for references and edits before reading or generating', async () => {
    const { service, findByIdForUser, getObject, generateMusic } = fixture();
    for (const input of [{ referenceMediaId: source.id }, { editMediaId: source.id }]) {
      for (const record of [null, { ...source, status: 'deletion_pending' }, { ...source, type: 'video' }]) {
        findByIdForUser.resolves(record);
        await assert.rejects(service.generate('caller', { prompt, ...input }), { code: 'music_source_unavailable', status: 404 });
      }
    }

    sinon.assert.alwaysCalledWithExactly(findByIdForUser, source.id, 'caller');
    sinon.assert.notCalled(getObject);
    sinon.assert.notCalled(generateMusic);
  });

  it('rejects edits of uploads, other models and songs missing their continuation', async () => {
    const { service, findByIdForUser, getObject, generateMusic } = fixture();
    for (const overrides of [{ generationModel: 'other/song' }, { origin: 'uploaded' }, { metadata: {} }]) {
      findByIdForUser.resolves({ ...source, ...overrides });
      await assert.rejects(service.generate('owner', { prompt, editMediaId: source.id }), { code: 'music_edit_unavailable' });
    }

    sinon.assert.notCalled(getObject);
    sinon.assert.notCalled(generateMusic);
  });

  it('validates reference type and declared size before downloading', async () => {
    const { service, model, findByIdForUser, getObject, generateMusic } = fixture();
    const request = { prompt, referenceMediaId: source.id };
    findByIdForUser.resolves({ ...source, mimeType: 'audio/ogg' });
    await assert.rejects(service.generate('owner', request), { code: 'music_reference_format', status: 415 });

    findByIdForUser.resolves({ ...source, fileSize: model.capabilities.maxReferenceBytes + 1 });
    await assert.rejects(service.generate('owner', request), { code: 'music_reference_too_large', status: 413 });

    sinon.assert.notCalled(getObject);
    sinon.assert.notCalled(generateMusic);
  });

  it('edits using the original private continuation and marks post-generation validation failures uncertain', async () => {
    const { service, generateMusic, getObject, validate, store } = fixture();
    generateMusic.resolves({ bytes: Buffer.from('invalid'), mimeType: 'audio/wav' });
    validate.rejects(new Error('sensitive processing details'));

    const operations: Operation[] = [];
    await assert.rejects(withinRun(() => service.generate('owner', { prompt, editMediaId: source.id }),
      batch => operations.push(...batch.operations)), {
      code: 'music_save_failed', status: 502, uncertain: true,
    });
    assert.deepEqual(operations.filter(op => op.kind === 'media').map(op => [op.name, op.status]), [
      ['music_provider', 'completed'], ['music_save', 'failed'],
    ]);
    assert.doesNotMatch(JSON.stringify(operations), /sensitive|private-session/);
    sinon.assert.calledOnce(generateMusic);
    const [params] = generateMusic.firstCall.args;
    assert.equal(params.continuation, source.metadata?.musicContinuation);
    assert.equal(params.reference, undefined);
    assert.equal(params.format, 'wav');
    sinon.assert.notCalled(getObject);
    sinon.assert.notCalled(store);
  });

  describe('audio inspection and persistence', function () {
    this.timeout(30_000);

    before(async function () {
      const run = promisify(execFile);
      try {
        for (const binary of [process.env.FFMPEG_PATH || 'ffmpeg', process.env.FFPROBE_PATH || 'ffprobe']) {
          await run(binary, ['-version'], { timeout: 5000, windowsHide: true });
        }
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return this.skip();
        throw error;
      }
    });

    it('measures the actual duration of saved references before dispatch', async () => {
      const { service, getObject, generateMusic } = fixture();
      getObject.resolves(pcmToWav(Buffer.alloc(48_000)));
      await assert.rejects(service.generate('owner', { prompt, referenceMediaId: source.id }), {
        code: 'music_reference_too_short', status: 422,
      });
      sinon.assert.notCalled(generateMusic);
    });

    it('does not regenerate or disclose storage errors when saving a completed track fails', async () => {
      const { service, generateMusic, store } = fixture();
      generateMusic.resolves({ bytes: pcmToWav(Buffer.alloc(48_000)), mimeType: 'audio/wav' });
      store.rejects(new Error('private storage location'));

      await assert.rejects(service.generate('owner', { prompt }), {
        code: 'music_save_failed', status: 502, uncertain: true, message: /Do not repeat automatically/,
      });
      sinon.assert.calledOnce(generateMusic);
      sinon.assert.calledOnce(store);
    });

    it('persists a private editable track after disconnect without disclosing its continuation', async () => {
      const { service, model, getObject, generateMusic, store } = fixture();
      const controller = new AbortController();
      const bytes = pcmToWav(Buffer.alloc(3 * 48_000));
      getObject.resolves(bytes);
      generateMusic.callsFake(async () => {
        controller.abort();
        return { bytes, mimeType: 'audio/wav', continuation: 'next-session', songText: 'Piano solo' };
      });
      store.callsFake(async input => ({ ...source, metadata: input.metadata }));

      const saved = await service.generate('owner', { prompt, referenceMediaId: source.id }, controller.signal);
      sinon.assert.calledOnceWithExactly(getObject, { key: source.key, bucket: source.bucket }, {
        maxBytes: model.capabilities.maxReferenceBytes, abortSignal: controller.signal,
      });
      const [params] = generateMusic.firstCall.args;
      assert.deepEqual(params.reference, { bytes, mimeType: 'audio/wav' });
      assert.equal(params.continuation, undefined);

      sinon.assert.calledOnce(store);
      const [input] = store.firstCall.args;
      assert.equal(input.userId, 'owner');
      assert.equal(input.origin, 'generated');
      assert.equal(input.referenceState, 'independent');
      assert.equal(input.generationModel, model.id);
      assert.equal(input.duration, 3);
      assert.equal(input.prompt, prompt);
      assert.ok(input.listedAt instanceof Date);

      const dto = MediaMapper.toDto(saved, { url: 'https://delivery.example/song', expiresAt: new Date() });
      assert.deepEqual(dto.metadata, { music: true, editable: true, songText: 'Piano solo' });
      assert.equal(saved.metadata?.musicContinuation, 'next-session');
    });
  });
});
