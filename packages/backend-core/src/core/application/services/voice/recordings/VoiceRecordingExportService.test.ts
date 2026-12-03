import { ZipFile } from 'yazl';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceRecordingExportService } from './VoiceRecordingExportService.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { MediaRepositoryImpl } from '../../../../infrastructure/persistence/repositories/media/MediaRepositoryImpl.js';
import { ObjectStorageServiceAdapter } from '../../../../infrastructure/services/storage/ObjectStorageServiceAdapter.js';
import { createVoiceRecordingZip } from '../../../../infrastructure/services/voice/recordings/VoiceRecordingZip.js';
import type { VoiceRecordingSegment, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { Media } from '../../../../domain/models/media/Media.js';

describe('Voice recording exports', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const segment: VoiceRecordingSegment = {
    id: 'recording',
    sessionId: 'session',
    epoch: 1,
    index: 0,
    kind: 'full_call',
    status: 'available',
    mediaId: 'media',
    startMs: 200,
    endMs: 240,
    sampleRate: 24_000,
    channels: 2,
    timing: 'gaia_monotonic',
    outputProvenance: 'generated',
    gaps: []
  };

  function setup() {
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const media = sandbox.createStubInstance(MediaRepositoryImpl);
    const storage = sandbox.createStubInstance(ObjectStorageServiceAdapter);
    sessions.find.resolves({ sessionId: 'session', conversationId: 'conversation', status: 'closed' } as VoiceSessionRecord);
    sessions.recordings.resolves([segment]);
    const wav = Buffer.alloc(48);
    wav.write('RIFF');
    wav.write('WAVEfmt ', 8);
    wav.writeUInt16LE(2, 22);
    wav.writeUInt32LE(24_000, 24);
    wav.writeUInt32LE(4, 40);
    wav.writeInt16LE(301, 44);
    wav.writeInt16LE(702, 46);
    media.findByIdForUser.resolves({
      id: 'media',
      type: 'audio',
      mimeType: 'audio/wav',
      origin: 'realtime_audio',
      status: 'ready',
      fileSize: wav.length,
      key: 'private-key',
      bucket: 'private-bucket'
    } as Media);
    storage.getObject.resolves(wav);

    return {
      sessions,
      media,
      storage,
      wav,
      service: new VoiceRecordingExportService(sessions, media, storage)
    };
  }

  const signal = () => new AbortController().signal;

  it('exports timestamped recovery sources without claiming a complete sequential recording', async () => {
    const fixture = setup();
    const patch: VoiceRecordingSegment = {
      ...segment, id: 'patch', kind: 'assistant', sourceOnly: true,
      timing: 'provider_timestamp', channels: 1
    };
    fixture.sessions.recordings.resolves([patch]);
    fixture.wav.writeUInt16LE(1, 22);
    const buffers = sandbox.spy(ZipFile.prototype, 'addBuffer');

    const exported = await fixture.service.open('session', 'owner', 'assistant', signal());

    try {
      assert.equal(exported.manifest.complete, false);
      assert.equal(exported.manifest.recordings[0].sourceOnly, true);
      assert(exported.manifest.recordings[0].file);

      let bytes = 0;

      for await (const chunk of createVoiceRecordingZip(exported, signal()))
        bytes += chunk.length;

      assert(bytes > fixture.wav.length);
      const playlist = buffers.getCalls().find(call => call.args[1] === 'playlist.m3u');

      assert.equal(playlist?.args[0].toString(), '#EXTM3U\n');
    } finally {
      exported.release();
    }
  });

  it('exports an uncovered tail as incomplete metadata while retaining the unpadded original WAV', async () => {
    const fixture = setup();
    const gap = {
      track: 'output' as const,
      startMs: 65_200,
      endMs: 65_400,
      reason: 'no_audio_received'
    };
    const recording: VoiceRecordingSegment = {
      ...segment,
      kind: 'assistant',
      channels: 1,
      timing: 'provider_timestamp',
      startMs: 60_400,
      endMs: 65_400,
      gaps: [gap]
    };

    fixture.sessions.recordings.resolves([recording]);

    const pcm = Buffer.alloc(4_800 * 48, 1);
    const wav = Buffer.alloc(44 + pcm.length);

    fixture.wav.copy(wav, 0, 0, 44);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(pcm.length, 40);
    pcm.copy(wav, 44);

    const metadata = await fixture.media.findByIdForUser('media', 'owner');

    fixture.media.findByIdForUser.resolves({
      ...metadata!,
      fileSize: wav.length
    });
    fixture.storage.getObject.resolves(wav);

    const exported = await fixture.service.open('session', 'owner', 'assistant', signal());

    try {
      assert.equal(exported.manifest.complete, false);
      assert.equal(exported.manifest.recordings[0].status, 'available');
      assert.equal(exported.manifest.recordings[0].startMs, 60_400);
      assert.equal(exported.manifest.recordings[0].endMs, 65_400);
      assert.deepEqual(exported.manifest.recordings[0].gaps, [gap]);
      assert.deepEqual(await exported.read(recording), wav);
      assert.equal(wav.length, 44 + 4_800 * 48, 'The declared 5-second interval does not fabricate 200ms of padding');
    } finally {
      exported.release();
    }
  });

  it('authorizes before reading recordings or media and rejects missing selections', async () => {
    const { service, sessions, media, storage } = setup();
    sessions.find.resolves(undefined);

    await assert.rejects(service.open('session', 'foreign', 'full_call', signal()), /not found/);
    sinon.assert.notCalled(sessions.recordings);
    sinon.assert.notCalled(media.findByIdForUser);
    sinon.assert.notCalled(storage.getObject);
  });

  it('keeps gaps, opt-in intervals, unavailable records and epoch order without exporting URLs or storage keys', async () => {
    const { service, sessions } = setup();
    sessions.recordings.resolves([
      {
        ...segment,
        id: 'next',
        epoch: 2,
        status: 'partial',
        startMs: 300,
        gaps: [
          {
            track: 'output',
            startMs: 320,
            endMs: 340,
            reason: 'no_audio_received'
          }
        ],
        states: [
          {
            atMs: 300,
            microphoneMuted: true,
            outputSuppressed: false,
            mediaConnected: true
          }
        ]
      },
      segment,
      {
        ...segment,
        id: 'missing',
        index: 1,
        mediaId: undefined,
        status: 'failed'
      }
    ]);
    const result = await service.open('session', 'owner', 'full_call', signal());

    assert.equal(result.manifest.complete, false);
    assert.deepEqual(result.manifest.recordings.map(item => item.id), ['recording', 'missing', 'next']);
    assert.equal(result.manifest.recordings[0].startMs, 200);
    assert.equal(result.manifest.recordings[1].file, undefined);
    assert.equal(result.manifest.recordings[2].gaps.length, 1);
    assert.equal(result.manifest.recordings[2].states?.[0].microphoneMuted, true);
    assert.ok(!JSON.stringify(result.manifest).includes('private-'));

    result.release();
  });

  it('caps concurrency and makes release idempotent across close/finally races', async () => {
    const { service } = setup();
    const first = await service.open('session', 'owner', 'full_call', signal());

    await assert.rejects(service.open('session', 'owner', 'full_call', signal()), /already in progress/);

    first.release();
    const second = await service.open('session', 'owner', 'full_call', signal());
    first.release();

    await assert.rejects(service.open('session', 'owner', 'full_call', signal()), /already in progress/);

    second.release();
  });

  it('rechecks session and media ownership on each read, and rejects oversized or malformed media', async () => {
    const { service, sessions, media, storage, wav } = setup();
    const result = await service.open('session', 'owner', 'full_call', signal());

    assert.deepEqual(await result.read(segment), wav);
    sinon.assert.calledWith(media.findByIdForUser, 'media', 'owner');
    assert.equal(storage.getObject.firstCall.args[1]?.maxBytes, 5_760_044);

    const originalMedia = await media.findByIdForUser('media', 'owner');
    media.findByIdForUser.resolves({ ...originalMedia!, fileSize: 5_760_045 });
    const reads = storage.getObject.callCount;

    await assert.rejects(result.read(segment), /unavailable/);
    assert.equal(storage.getObject.callCount, reads, 'Oversized objects are rejected before storage reads');

    media.findByIdForUser.resolves(originalMedia);
    const malformed = Buffer.from(wav);
    malformed.writeUInt16LE(1, 22);
    storage.getObject.resolves(malformed);

    await assert.rejects(result.read(segment), /validation/);

    storage.getObject.resolves(wav.subarray(0, 44));

    await assert.rejects(result.read(segment), /validation/);

    media.findByIdForUser.resolves(null);

    await assert.rejects(result.read(segment), /unavailable/);

    sessions.find.resolves(undefined);

    await assert.rejects(result.read(segment), /not found/);

    result.release();
  });

  it('bounds metadata even when a recording contains many detailed gaps', async () => {
    const { service, sessions } = setup();
    const gaps = Array.from({ length: 50_000 }, () => ({
      track: 'output' as const,
      startMs: 1,
      endMs: 2,
      reason: 'interrupted_finalization_with_recovery_context'
    }));
    sessions.recordings.resolves([{ ...segment, gaps }]);

    await assert.rejects(service.open('session', 'owner', 'full_call', signal()), /metadata limit/);

    sessions.recordings.resolves([segment]);
    const retry = await service.open('session', 'owner', 'full_call', signal());
    retry.release();
  });

  it('aborts reads after cancellation and releases failed admission capacity', async () => {
    const { service, storage, sessions } = setup();
    const controller = new AbortController();
    const result = await service.open('session', 'owner', 'full_call', controller.signal);
    controller.abort();

    await assert.rejects(result.read(segment));
    sinon.assert.notCalled(storage.getObject);

    result.release();
    sessions.recordings.resolves([]);

    await assert.rejects(service.open('session', 'owner', 'full_call', signal()), /No recordings/);

    sessions.recordings.resolves([segment]);
    const retry = await service.open('session', 'owner', 'full_call', signal());
    retry.release();
  });

  it('streams a ZIP with manifest/playlist and closes export capacity', async () => {
    const { service } = setup();
    const result = await service.open('session', 'owner', 'full_call', signal());
    const stream = createVoiceRecordingZip(result, signal());
    const chunks: Buffer[] = [];

    for await (const chunk of stream)
      chunks.push(Buffer.from(chunk));

    const zip = Buffer.concat(chunks);

    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);

    for (const name of ['manifest.json', 'README.txt', 'playlist.m3u', 'audio/00001-epoch-1.wav'])
      assert.ok(zip.includes(Buffer.from(name)));

    const retry = await service.open('session', 'owner', 'full_call', signal());
    retry.release();
  });
});
