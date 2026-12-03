import { flushLatencyDiagnostics } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import sinon from 'sinon';
import { TimedVoiceArchive } from './TimedVoiceArchive.js';
import { VoiceMessageClipExtractor, readMonoVoiceWav } from './VoiceMessageClipExtractor.js';
import { VoiceSpoolBudget } from './VoiceSpoolBudget.js';
import { KnexVoiceSessionRepository } from '../../../persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { KnexVoiceClipRepository } from '../../../persistence/repositories/voice/KnexVoiceClipRepository.js';
import { DefaultContentMediaService } from '../../../../application/services/media/DefaultContentMediaService.js';
import { ObjectStorageServiceAdapter } from '../../storage/ObjectStorageServiceAdapter.js';
import type { VoiceSessionRecord, VoiceRecordingSegment, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceAudioSource, VoiceMessageClip } from '../../../../domain/models/voice/VoiceMessageClip.js';
import type { MediaRepository } from '../../../../domain/ports/repositories/media/MediaRepository.js';
import { voiceClipCoverage } from '../../../../domain/services/voice/VoiceClipCoverage.js';

describe('Late reflected audio persistence', () => {
  it('repairs only received gaps without altering older segments, including after a seal', async () => {
    await withArchive(async fixture => {
      const { archive, files, extract, segments } = fixture;
      archive.append(samples(1, 100), 1000, 1100);
      archive.append(samples(5, 100), 1400, 1500);

      await archive.seal();

      const originals = new Map(files);
      archive.append(samples(3, 100), 1200, 1300);

      await archive.seal();

      assert([...segments.values()].some(segment => segment.sourceOnly));

      const partial = await extract(1000, 1500);

      assert.equal(partial.clip.status, 'partial');
      assert.deepEqual(partial.clip.gaps, [
        { startSample: 1100 * 24, endSample: 1200 * 24 },
        { startSample: 1300 * 24, endSample: 1400 * 24 }
      ]);
      assert.deepEqual(partial.pcm, Buffer.concat([
        samples(1, 100), samples(0, 100), samples(3, 100), samples(0, 100), samples(5, 100)
      ]));

      archive.append(samples(4, 100), 1300, 1400);
      archive.append(samples(2, 100), 1100, 1200);
      archive.append(samples(3, 100), 1200, 1300);

      await archive.seal();

      const complete = await extract(1000, 1500);

      assert.equal(complete.clip.status, 'available');
      assert.deepEqual(complete.clip.gaps, []);
      assert.deepEqual(complete.pcm, Buffer.concat([1, 2, 3, 4, 5].map(value => samples(value, 100))));

      for (const [id, bytes] of originals)
        assert.deepEqual(files.get(id), bytes, 'Previously uploaded objects remain immutable');
    });
  });

  it('saves uncovered portions of an overlapping frame while retaining disputed ranges', async () => {
    await withArchive(async ({ archive, extract, files }) => {
      archive.append(samples(1, 200), 1000, 1200);
      archive.append(samples(3, 200), 1300, 1500);
      archive.append(samples(2, 300), 1100, 1400);

      await archive.seal();

      const count = files.size;
      archive.append(samples(2, 300), 1100, 1400);

      await archive.seal();

      assert.equal(files.size, count, 'A repeated late frame is not uploaded twice');

      archive.append(samples(4, 100), 1500, 1600);

      await archive.seal();

      const result = await extract(1000, 1600);

      assert.equal(result.clip.status, 'partial');
      assert.equal(result.clip.reason, 'conflicting_audio');
      assert.deepEqual(result.clip.gaps, [
        { startSample: 1100 * 24, endSample: 1200 * 24 },
        { startSample: 1300 * 24, endSample: 1400 * 24 }
      ]);
      assert.deepEqual(result.pcm, Buffer.concat([
        samples(1, 100), samples(0, 100), samples(2, 100),
        samples(0, 100), samples(3, 100), samples(4, 100)
      ]));
    });
  });

  it('deduplicates a split frame after the recent-frame cache expires', async () => {
    await withArchive(async ({ archive, extract, files }) => {
      const original = Buffer.concat([samples(1, 100), samples(2, 100)]);
      archive.append(original, 1000, 1200);

      for (let index = 0; index < 257; index++)
        archive.append(samples(3, 100), 1200 + index * 100, 1300 + index * 100);

      await archive.seal();

      const count = files.size;
      archive.append(original, 1000, 1200);

      await archive.seal();

      assert.equal(files.size, count);

      const result = await extract(1000, 1200);

      assert.equal(result.clip.status, 'available');
      assert.deepEqual(result.pcm, original);
    }, 100);
    // This case writes hundreds of real spool files; Windows filesystem latency
    // can exceed Mocha's default even when deduplication and extraction succeed.
  }).timeout(10_000);
});

describe('Persisted source diagnostics', () => {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env.GAIA_LATENCY_DIAGNOSTICS;
    process.env.GAIA_LATENCY_DIAGNOSTICS = 'true';
  });
  afterEach(() => {
    if (previous === undefined)
      delete process.env.GAIA_LATENCY_DIAGNOSTICS;
    else
      process.env.GAIA_LATENCY_DIAGNOSTICS = previous;
  });

  it('summarizes actual missing samples and a partial late fill after successful persistence', async () => {
    await withArchive(async ({ archive, diagnosticLogs }) => {
      archive.append(samples(1, 100), 1000, 1100);
      archive.append(samples(3, 100), 1300, 1400);

      await archive.seal();

      archive.append(samples(2, 100), 1100, 1200);

      await archive.close();
      flushLatencyDiagnostics();

      const summary = diagnosticLogs.find(log => log.stage === 'voice.source.source_commit');

      assert.equal(summary?.trackedGapSamples, 2400);
      assert.equal(summary?.lateFrames, 1);
      assert.equal(summary?.phase, 'final');
    });
  });

  it('keeps committed conflicts separate from available ranges', async () => {
    await withArchive(async ({ archive, diagnosticLogs }) => {
      archive.append(samples(1, 200), 1000, 1200);

      await archive.seal();

      archive.append(samples(2, 100), 1100, 1200);

      await archive.close();
      flushLatencyDiagnostics();

      const summary = diagnosticLogs.find(log => log.stage === 'voice.source.source_commit');

      assert.equal(summary?.conflictingRanges, 1);
      assert.equal(summary?.samples, 4800);
    });
  });

  it('counts malformed frames without claiming committed audio', async () => {
    await withArchive(async ({ archive, diagnosticLogs }) => {
      archive.append(samples(1, 100), 1000, 1200);

      await archive.close();
      flushLatencyDiagnostics();

      const summary = diagnosticLogs.find(log => log.stage === 'voice.source.source_commit');

      assert.equal(summary?.invalidArchiveAudio, 1);
      assert.equal(summary?.frames, 0);
    });
  });

  it('records a failed source save without claiming that its ranges committed', async () => {
    await withArchive(async ({ archive, clips, diagnosticLogs }) => {
      clips.saveSources.rejects(new Error('Synthetic source persistence failure'));
      archive.append(samples(1, 100), 1000, 1100);

      await archive.close();
      flushLatencyDiagnostics();

      const summary = diagnosticLogs.find(log => log.stage === 'voice.source.source_commit');

      assert.equal(summary?.commitFailed, 1);
      assert.equal(summary?.frames, 0);
    });
  });
});

function samples(value: number, milliseconds: number): Buffer {
  const bytes = Buffer.alloc(milliseconds * 48);

  for (let index = 0; index < bytes.length; index += 2)
    bytes.writeInt16LE(value, index);

  return bytes;
}

async function createFixture(segmentMs: number) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'gaia-late-archive-test-'));
  const sandbox = sinon.createSandbox();
  const session: VoiceSessionRecord = {
    sessionId: 'session', userId: 'owner', conversationId: 'conversation',
    epoch: 1, generation: 1, modelId: 'openai:gpt-live-1.1', voice: 'marin',
    status: 'active', contextRevision: 0, startedAt: 0, updatedAt: 0,
    ownerId: 'test', leaseExpiresAt: Date.now() + 30000,
    recordingStatus: 'off', usageComplete: false
  };
  const diagnosticLogs: Array<Record<string, unknown>> = [];
  const segments = new Map<string, VoiceRecordingSegment>();
  const sources = new Map<string, VoiceAudioSource>();
  const files = new Map<string, Buffer>();
  const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
  const clips = sandbox.createStubInstance(KnexVoiceClipRepository);
  const content = sandbox.createStubInstance(DefaultContentMediaService);
  const storage = sandbox.createStubInstance(ObjectStorageServiceAdapter);

  sessions.saveRecording.callsFake(async (_identity, segment) => {
    segments.set(segment.id, structuredClone(segment));
  });
  sessions.recordings.callsFake(async () => [...segments.values()]);
  sessions.wasDeleted.resolves(false);
  clips.saveSource.callsFake(async (_identity, source) => {
    sources.set(source.id, source);
  });
  clips.saveSources.callsFake(async (_identity, batch) => {
    for (const source of batch)
      sources.set(source.id, source);

    return true;
  });
  clips.sources.callsFake(async (_identity, start, end) => [...sources.values()]
    .filter(source => source.endSample > start && source.startSample < end));
  content.storeBinaryMedia.callsFake(async input => {
    const mediaId = 'audio-' + files.size;
    files.set(mediaId, Buffer.from(input.data));

    return { type: 'audio', mediaId };
  });
  storage.getObject.callsFake(async location => files.get(location.key)!);

  const media = {
    findByIdsForUser: async (ids: string[], userId: string) => userId === session.userId
          ? ids.filter(id => files.has(id)).map(id => ({ id, status: 'ready', bucket: 'private', key: id })) : []
  } as MediaRepository;
  const spool = new VoiceSpoolBudget(root, 8_000_000);
  const archive = new TimedVoiceArchive(session, clips, content, sessions, {
    assistantEnabled: true, fullCallAllowed: false, maxPendingBytes: 8_000_000,
    segmentMs, spoolDirectory: root, spoolBudget: spool,
    logger: { info: (_message, fields) => diagnosticLogs.push(fields as Record<string, unknown>) }
  }, () => undefined);
  const extractor = new VoiceMessageClipExtractor(sessions, media, storage, content, spool);

  return {
    archive,
    clips,
    diagnosticLogs,
    files,
    segments,
    async extract(startMs: number, endMs: number) {
      const entry: VoiceTranscriptEntry = {
        id: 'entry', messageId: 'message', sessionId: session.sessionId, epoch: session.epoch,
        speaker: 'assistant', index: 0, revision: 1, text: 'Synthetic audio',
        startMs, endMs, partial: false
      };
      const neighbors = [
        { ...entry, id: 'before', startMs: startMs - 100, endMs: startMs },
        { ...entry, id: 'after', startMs: endMs, endMs: endMs + 100 }
      ];
      const clip: VoiceMessageClip = {
        ...voiceClipCoverage(entry, [...sources.values()], neighbors),
        id: 'clip', sessionId: session.sessionId, epoch: session.epoch, entryId: entry.id, revision: 1
      };
      const extracted = await extractor.extract(session, clip, AbortSignal.timeout(10000));

      return { clip: extracted, pcm: readMonoVoiceWav(files.get(extracted.mediaId)!) };
    },
    async close() {
      await archive.close();

      sandbox.restore();
      assert(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep + 'gaia-late-archive-test-'));

      await fs.rm(root, { recursive: true, force: true });
    }
  };
}

async function withArchive(
  run: (fixture: Awaited<ReturnType<typeof createFixture>>) => Promise<void>,
  segmentMs = 60000
): Promise<void> {
  const fixture = await createFixture(segmentMs);

  try {
    await run(fixture);
  } finally {
    await fixture.close();
  }
}
