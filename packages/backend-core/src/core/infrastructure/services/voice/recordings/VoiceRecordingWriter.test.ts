import { expect } from 'chai';
import sinon from 'sinon';
import { VoiceRecordingWriter } from './VoiceRecordingWriter.js';
import { DefaultContentMediaService } from '../../../../application/services/media/DefaultContentMediaService.js';
import { KnexVoiceSessionRepository } from '../../../persistence/repositories/voice/KnexVoiceSessionRepository.js';
import type { VoiceRecordingSegment, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { VoiceSpoolBudget } from './VoiceSpoolBudget.js';

describe('GAIA-owned voice recordings', () => {
  const record: VoiceSessionRecord = {
    sessionId: 'session',
    userId: 'owner',
    conversationId: 'conversation',
    epoch: 1,
    generation: 1,
    modelId: 'openai:gpt-live-1.1',
    voice: 'marin',
    status: 'active',
    contextRevision: 0,
    startedAt: 0,
    updatedAt: 0,
    ownerId: 'test',
    leaseExpiresAt: 100_000,
    recordingStatus: 'off',
    usageComplete: false
  };
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  it('archives assistant audio independently and captures input only after opt-in with distinct stereo channels', async () => {
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    repository.saveRecording.resolves();
    repository.recordings.resolves([]);
    const stored: Buffer[] = [];
    media.storeBinaryMedia.callsFake(async input => {
      stored.push(Buffer.from(input.data));

      return { type: 'audio', mediaId: `media-${stored.length}` };
    });
    const writer = new VoiceRecordingWriter(record, {
      assistantEnabled: true,
      fullCallAllowed: true,
      segmentMs: 1_000,
      maxPendingBytes: 1_048_576
    }, media, repository, () => undefined);
    writer.append('input', Uint8Array.of(1, 0), 0);
    writer.append('output', Uint8Array.of(2, 0), 0);
    writer.setFullCallEnabled(true, 100);
    writer.append('input', Uint8Array.of(3, 0), 100);
    writer.append('output', Uint8Array.of(4, 0), 100);
    writer.setFullCallEnabled(false, 200);
    writer.append('input', Uint8Array.of(5, 0), 200);
    writer.append('output', Uint8Array.of(6, 0), 200);

    await writer.close(300);

    const stereo = stored.find(wav => wav.readUInt16LE(22) === 2)!;
    const mono = stored.find(wav => wav.readUInt16LE(22) === 1)!;

    expect(stereo.readInt16LE(44)).to.equal(3);
    expect(stereo.readInt16LE(46)).to.equal(4);
    expect(stereo).to.have.lengthOf(48);
    expect(mono.readInt16LE(44)).to.equal(2);
    expect(mono.readInt16LE(44 + 100 * 48)).to.equal(4);
    expect(mono.readInt16LE(44 + 200 * 48)).to.equal(6);
    expect(repository.saveRecording.getCalls().some(call => call.args[1].mediaId)).to.equal(true);
  });

  it('rejects full-call recording when server policy forbids it', async () => {
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const writer = new VoiceRecordingWriter(record, {
      assistantEnabled: false,
      fullCallAllowed: false,
      segmentMs: 1_000,
      maxPendingBytes: 1_048_576
    }, media, repository, () => undefined);

    expect(() => writer.setFullCallEnabled(true, 0)).to.throw('server policy');

    writer.append('input', Uint8Array.of(1, 0), 0);

    await writer.close(100);

    sinon.assert.notCalled(media.storeBinaryMedia);
  });

  it('trims a microphone batch crossing the accepted opt-in boundary instead of backfilling it', async () => {
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    repository.recordings.resolves([]);
    repository.saveRecording.resolves();
    let stored: Buffer | undefined;
    media.storeBinaryMedia.callsFake(async input => {
      stored = Buffer.from(input.data);

      return { type: 'audio', mediaId: 'recording' };
    });
    const writer = new VoiceRecordingWriter(record, {
      assistantEnabled: false,
      fullCallAllowed: true,
      segmentMs: 1000,
      maxPendingBytes: 1048576
    }, media, repository, () => {});
    writer.setFullCallEnabled(true, 100);
    const batch = Buffer.alloc(960);

    for (let sample = 0; sample < 480; sample++)
      batch.writeInt16LE(sample < 240 ? 111 : 222, sample * 2);

    writer.append('input', batch, 90);

    await writer.close(110);

    expect(stored!.byteLength).to.equal(44 + 240 * 4);

    for (let offset = 44; offset < stored!.length; offset += 4) {
      expect(stored!.readInt16LE(offset)).to.equal(222);
      expect(stored!.readInt16LE(offset + 2)).to.equal(0);
    }
  });

  it('bounds actual spool files, reports pressure and admits no more audio after degradation', async () => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'gaia-voice-spool-pressure-'));
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    repository.saveRecording.resolves();
    repository.recordings.resolves([]);
    const spool = new VoiceSpoolBudget(root, 8);
    let degraded!: () => void;
    const pressure = new Promise<void>(resolve => {
      degraded = resolve;
    });
    const changed = sandbox.spy((update: { status: string; fullCallActive: boolean }) => {
      if (update.status === 'partial')
        degraded();
    });
    const writer = new VoiceRecordingWriter(record, {
      assistantEnabled: true,
      fullCallAllowed: true,
      segmentMs: 1_000,
      maxPendingBytes: 1_048_576,
      spoolDirectory: root,
      spoolBudget: spool
    }, media, repository, changed);

    try {
      writer.append('output', Uint8Array.of(1, 0, 2, 0), 0);
      writer.append('output', new Uint8Array(8), 0);

      await pressure;

      writer.append('output', new Uint8Array(100), 0);

      expect(() => writer.setFullCallEnabled(true, 1)).to.throw('unavailable');

      await writer.close(1);

      const segments = await fs.readdir(root);

      expect(segments).to.have.length(1);

      const bytes = await fs.readFile(path.join(root, segments[0], 'output.pcm'));

      expect([...bytes]).to.deep.equal([1, 0, 2, 0]);
      expect(changed.lastCall.args[0].fullCallActive).to.equal(false);
      expect(repository.saveRecording.getCalls().some(call => call.args[1].status === 'partial')).to.equal(true);
      sinon.assert.notCalled(media.storeBinaryMedia);

      // A fresh process accounts for unfinished files before admitting another recorder.
      const restarted = new VoiceSpoolBudget(root, 8);

      await restarted.initialize();

      restarted.reserve(4);

      expect(() => restarted.reserve(1)).to.throw('full');
    } finally {
      expect(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep + 'gaia-voice-spool-pressure-')).to.equal(true);

      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('preserves mute, output suppression and media changes across full-call segment rotation', async () => {
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    repository.recordings.resolves([]);
    repository.saveRecording.resolves();
    media.storeBinaryMedia.resolves({ type: 'audio', mediaId: 'recording' });
    const writer = new VoiceRecordingWriter(record, {
      assistantEnabled: false,
      fullCallAllowed: true,
      segmentMs: 1000,
      maxPendingBytes: 1048576
    }, media, repository, () => {});
    writer.setMediaState({ microphoneMuted: true }, 0);
    writer.setFullCallEnabled(true, 100);
    writer.setMediaState({ microphoneMuted: false }, 200);
    writer.setMediaState({ microphoneMuted: false }, 201);
    writer.setMediaState({ outputSuppressed: true, mediaConnected: false }, 300);
    writer.append('output', Uint8Array.of(2, 0), 1100);
    writer.setMediaState({ mediaConnected: true }, 1200);

    await writer.close(1300);

    const complete = [...new Map(repository.saveRecording.getCalls().map(call => [call.args[1].id, call.args[1]])).values()]
      .filter(item => item.status === 'available').sort((a, b) => a.index - b.index);

    expect(complete).to.have.length(2);
    expect(complete[0].states).to.deep.equal([
      {
        atMs: 100,
        microphoneMuted: true,
        outputSuppressed: false,
        mediaConnected: true
      },
      {
        atMs: 200,
        microphoneMuted: false,
        outputSuppressed: false,
        mediaConnected: true
      },
      {
        atMs: 300,
        microphoneMuted: false,
        outputSuppressed: true,
        mediaConnected: false
      },
    ]);
    expect(complete[1].states).to.deep.equal([
      {
        atMs: 1100,
        microphoneMuted: false,
        outputSuppressed: true,
        mediaConnected: false
      },
      {
        atMs: 1200,
        microphoneMuted: false,
        outputSuppressed: true,
        mediaConnected: true
      },
    ]);
  });

  it('preserves database degradation when finalization recovers an older spool manifest', async () => {
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    repository.saveRecording.resolves();
    repository.recordings.callsFake(async () => [
      {
        ...repository.saveRecording.firstCall.args[1],
        status: 'partial',
        gaps: [
          {
            startMs: 10,
            endMs: 20,
            track: 'output',
            reason: 'recording_storage_failed'
          }
        ]
      }
    ]);
    media.storeBinaryMedia.resolves({ type: 'audio', mediaId: 'recovered-audio' });
    const changed = sandbox.spy();
    const writer = new VoiceRecordingWriter(record, {
      assistantEnabled: true,
      fullCallAllowed: false,
      segmentMs: 1_000,
      maxPendingBytes: 1_048_576
    }, media, repository, changed);
    writer.append('output', Uint8Array.of(2, 0), 0);

    await writer.close(100);

    expect(changed.lastCall.args[0].status).to.equal('partial');
    expect(changed.lastCall.args[0].segment.gaps).to.deep.include({
      startMs: 10,
      endMs: 20,
      track: 'output',
      reason: 'recording_storage_failed'
    });
  });

  it('does not publish a recording deleted during upload and leaves its media pending reference cleanup', async () => {
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    repository.recordings.resolves([]);
    repository.wasDeleted.resolves(false);
    media.storeBinaryMedia.callsFake(async (_input, context) => {
      expect(context.requiresReference).to.equal(true);

      repository.wasDeleted.resolves(true);

      return { type: 'audio', mediaId: 'orphan-pending-cleanup' };
    });
    const changed = sandbox.spy();
    const writer = new VoiceRecordingWriter(record, {
      assistantEnabled: true,
      fullCallAllowed: false,
      segmentMs: 1_000,
      maxPendingBytes: 1_048_576
    }, media, repository, changed);
    writer.append('output', Uint8Array.of(2, 0), 0);

    await writer.close(100);

    sinon.assert.calledOnce(media.storeBinaryMedia);
    expect(repository.saveRecording.getCalls().some(call => call.args[1].status === 'available')).to.equal(false);
    sinon.assert.notCalled(changed);
  });

  it('rotates at the actual sample cursor when delivery timestamps overlap without losing PCM', async () => {
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    repository.saveRecording.resolves();
    repository.recordings.resolves([]);
    const stored: Buffer[] = [];
    media.storeBinaryMedia.callsFake(async input => {
      stored.push(Buffer.from(input.data));

      return { type: 'audio', mediaId: `rotated-${stored.length}` };
    });
    const writer = new VoiceRecordingWriter(record, {
      assistantEnabled: true,
      fullCallAllowed: false,
      segmentMs: 1_000,
      maxPendingBytes: 4_194_304
    }, media, repository, () => undefined);
    const chunk = Buffer.alloc(4_800, 1);

    for (let index = 0; index < 100; index++)
      writer.append('output', chunk, index * 99.5);

    await writer.close(10_000);

    expect(stored).to.have.length(10);
    expect(stored.every(wav => wav.length <= 48_044)).to.equal(true);
    expect(stored.reduce((sum, wav) => sum + wav.length - 44, 0)).to.equal(480_000);
    expect(stored.every(wav => wav.subarray(44).every(value => value === 1))).to.equal(true);
  });

  function tailGapFixture(fullCall = false) {
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);

    repository.saveRecording.resolves();
    repository.recordings.resolves([]);

    const stored: Buffer[] = [];
    const finalized: VoiceRecordingSegment[] = [];
    const written: { pcm: Uint8Array; offsetSamples: number }[] = [];

    media.storeBinaryMedia.callsFake(async input => {
      stored.push(Buffer.from(input.data));

      return { type: 'audio', mediaId: `tail-${stored.length}` };
    });

    const writer = new VoiceRecordingWriter(record, {
      assistantEnabled: !fullCall,
      fullCallAllowed: fullCall,
      segmentMs: 5_000,
      maxPendingBytes: 4_194_304,
      assistantSampleWritten: async (_segment, pcm, offsetSamples) => {
        written.push({ pcm, offsetSamples });
      }
    }, media, repository, update => {
      if (update.segment)
        finalized.push(structuredClone(update.segment));
    });

    return {
      writer,
      stored,
      finalized,
      written
    };
  }

  for (const ending of ['rotation', 'seal', 'close'] as const) {
    it(`declares the uncovered assistant tail on ${ending} without padding or changing source samples`, async () => {
      const { writer, stored, finalized, written } = tailGapFixture();
      const pcm = Buffer.alloc(4_800 * 48, 1);

      writer.append('output', pcm, 60_400);

      if (ending === 'rotation')
        writer.append('output', Uint8Array.of(2, 0), 65_400);
      else if (ending === 'seal')
        await writer.sealAssistant(65_400);

      await writer.close(ending === 'rotation' ? 65_400 + 1 / 24 : 65_400);
      await writer.close(66_400);
      await writer.sealAssistant(66_400);

      expect(finalized[0].startMs).to.equal(60_400);
      expect(finalized[0].endMs).to.equal(65_400);
      expect(finalized[0].status).to.equal('available');
      expect(finalized[0].gaps).to.deep.equal([
        {
          track: 'output',
          startMs: 65_200,
          endMs: 65_400,
          reason: 'no_audio_received'
        }
      ]);
      expect(stored[0].subarray(44)).to.deep.equal(pcm);
      expect(stored[0].readUInt32LE(40)).to.equal(pcm.length);
      expect(written[0]).to.deep.equal({ pcm, offsetSamples: 0 });
      expect(stored).to.have.length(ending === 'rotation' ? 2 : 1);
      expect(finalized).to.have.length(stored.length);

      if (ending === 'rotation') {
        expect(finalized[1].gaps).to.deep.equal([]);
        expect(stored[1].subarray(44)).to.deep.equal(Buffer.from([2, 0]));
        expect(written[1].offsetSamples).to.equal(0);
      }
    });
  }

  it('declares a short unreceived interval without mislabeling actual zero PCM', async () => {
    const { writer, stored, finalized, written } = tailGapFixture();
    const speech = Buffer.alloc(100 * 48, 1);
    const receivedSilence = Buffer.alloc(100 * 48);

    writer.append('output', speech, 0);
    writer.append('output', receivedSilence, 120);

    await writer.close(220);

    expect(finalized[0].gaps).to.deep.equal([
      {
        track: 'output',
        startMs: 100,
        endMs: 120,
        reason: 'no_audio_received'
      }
    ]);
    expect(stored[0].subarray(44)).to.deep.equal(Buffer.concat([speech, Buffer.alloc(20 * 48), receivedSilence]));
    expect(written.map(item => item.offsetSamples)).to.deep.equal([0, 120 * 24]);
    expect(written.map(item => item.pcm)).to.deep.equal([speech, receivedSilence]);
  });

  it('retains distinct short holes on both full-call tracks', async () => {
    const { writer, finalized } = tailGapFixture(true);
    const pcm = Buffer.alloc(100 * 48, 1);

    writer.setFullCallEnabled(true, 0);
    writer.append('input', pcm, 0);
    writer.append('output', pcm, 0);
    writer.append('input', pcm, 120);
    writer.append('output', pcm, 140);

    await writer.close(240);

    expect(finalized[0].gaps).to.deep.equal([
      {
        track: 'input',
        startMs: 100,
        endMs: 120,
        reason: 'no_audio_received'
      },
      {
        track: 'output',
        startMs: 100,
        endMs: 140,
        reason: 'no_audio_received'
      },
      {
        track: 'input',
        startMs: 220,
        endMs: 240,
        reason: 'no_audio_received'
      }
    ]);
  });

  it('keeps internal and trailing gaps disjoint and leaves fully received tails gap-free', async () => {
    const { writer, stored, finalized, written } = tailGapFixture();
    const pcm = Buffer.alloc(100 * 48, 1);

    writer.append('output', pcm, 0);
    writer.append('output', pcm, 300);

    await writer.sealAssistant(600);
    writer.append('output', pcm, 600);
    await writer.close(700);

    expect(finalized[0].gaps).to.deep.equal([
      {
        track: 'output',
        startMs: 100,
        endMs: 300,
        reason: 'no_audio_received'
      },
      {
        track: 'output',
        startMs: 400,
        endMs: 600,
        reason: 'no_audio_received'
      }
    ]);
    expect(finalized[1].gaps).to.deep.equal([]);
    expect(stored[0]).to.be.instanceOf(Buffer).with.lengthOf(44 + 400 * 48);
    expect(stored[0].subarray(44, 44 + pcm.length)).to.deep.equal(pcm);
    expect(stored[0].subarray(44 + 300 * 48)).to.deep.equal(pcm);
    expect(written.map(item => item.offsetSamples)).to.deep.equal([0, 7_200, 0]);
  });

  it('adds no zero or negative tail when ordered PCM extends beyond overlapping delivery times', async () => {
    const { writer, stored, finalized } = tailGapFixture();
    const pcm = Buffer.alloc(100 * 48, 1);

    writer.append('output', pcm, 0);
    writer.append('output', pcm, 90);

    await writer.close(180);

    expect(finalized[0].endMs).to.equal(190);
    expect(finalized[0].gaps).to.deep.equal([]);
    expect(stored[0].subarray(44)).to.deep.equal(Buffer.concat([pcm, pcm]));
  });

  it('marks each uncovered stereo track tail without extending either recorded track', async () => {
    const { writer, stored, finalized } = tailGapFixture(true);

    writer.setFullCallEnabled(true, 0);
    writer.append('input', Buffer.alloc(300 * 48, 1), 0);
    writer.append('output', Buffer.alloc(100 * 48, 2), 0);
    writer.setFullCallEnabled(false, 500);

    await writer.close(600);

    expect(finalized[0].gaps).to.deep.equal([
      {
        track: 'input',
        startMs: 300,
        endMs: 500,
        reason: 'no_audio_received'
      },
      {
        track: 'output',
        startMs: 100,
        endMs: 500,
        reason: 'no_audio_received'
      }
    ]);
    expect(stored[0]).to.be.instanceOf(Buffer).with.lengthOf(44 + 300 * 96);
    expect(stored[0].readInt16LE(44)).to.equal(257);
    expect(stored[0].readInt16LE(46)).to.equal(514);
    expect(stored[0].readInt16LE(44 + 100 * 96 + 2)).to.equal(0);
  });

  it('preserves the actual cursor and source-only identity when sealing an archive patch', async () => {
    const { writer, stored, finalized, written } = tailGapFixture();
    const pcm = Buffer.alloc(100 * 48, 1);

    writer.appendArchivePatch(pcm, 1_000);

    await writer.sealAssistant(1_200);
    await writer.sealAssistant(1_300);
    await writer.close(1_400);

    expect(finalized).to.have.length(1);
    expect(finalized[0].sourceOnly).to.equal(true);
    expect(finalized[0].gaps).to.deep.equal([
      {
        track: 'output',
        startMs: 1_100,
        endMs: 1_200,
        reason: 'no_audio_received'
      }
    ]);
    expect(stored[0].subarray(44)).to.deep.equal(pcm);
    expect(written).to.deep.equal([{ pcm, offsetSamples: 0 }]);
  });
});
