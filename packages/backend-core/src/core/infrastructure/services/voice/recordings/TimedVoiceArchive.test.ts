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
import type { VoiceSessionRecord, VoiceRecordingSegment, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceAudioSource, VoiceMessageClip } from '../../../../domain/models/voice/VoiceMessageClip.js';
import type { MediaRepository } from '../../../../domain/ports/repositories/media/MediaRepository.js';
import { ObjectStorageServiceAdapter } from '../../storage/ObjectStorageServiceAdapter.js';
import { voiceClipCoverage } from '../../../../domain/services/voice/VoiceClipCoverage.js';

describe('Timestamped assistant archives and message clips', () => {
  it('seals early, deduplicates ranges, extracts the intended samples across segments and marks conflicts', async () => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'gaia-timed-archive-test-'));
    const sandbox = sinon.createSandbox();
    const session: VoiceSessionRecord = {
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
      leaseExpiresAt: Date.now() + 30000,
      recordingStatus: 'off',
      usageComplete: false
    };
    const segments = new Map<string, VoiceRecordingSegment>();
    const sources = new Map<string, VoiceAudioSource>();
    const files = new Map<string, Buffer>();
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const clips = sandbox.createStubInstance(KnexVoiceClipRepository);
    const content = sandbox.createStubInstance(DefaultContentMediaService);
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

      return sources.size > 1;
    });
    clips.sources.callsFake(async (_identity, start, end) => [...sources.values()].filter(source => source.endSample > start
      && source.startSample < end));
    content.storeBinaryMedia.callsFake(async input => {
      const mediaId = `audio-${files.size}`;
      files.set(mediaId, Buffer.from(input.data));

      return { type: 'audio', mediaId };
    });
    const spool = new VoiceSpoolBudget(root, 1_000_000);
    const coverageChanged = sandbox.stub().resolves();
    const archive = new TimedVoiceArchive(session, clips, content, sessions, {
      assistantEnabled: true,
      fullCallAllowed: false,
      maxPendingBytes: 4_000_000,
      segmentMs: 60000,
      spoolDirectory: root,
      spoolBudget: spool
    }, () => undefined, coverageChanged);

    try {
      const first = Buffer.alloc(4800);
      const second = Buffer.alloc(4800);

      for (let sample = 0; sample < 2400; sample++) {
        first.writeInt16LE(sample, sample * 2);
        second.writeInt16LE(10000 + sample, sample * 2);
      }

      archive.append(first, 1000, 1100);
      archive.append(first, 1000, 1100);

      await archive.seal();

      assert.equal(files.size, 1, 'Clip eligibility seals the archive before 60 seconds');
      assert.equal(clips.saveSources.callCount, 1, 'Ordered audio persists one source batch');
      sinon.assert.notCalled(coverageChanged);
      assert.equal(clips.sources.callCount, 0, 'Ordered audio and recent duplicates need no database read');

      archive.append(second, 1100, 1200);

      await archive.seal();

      assert.equal(sources.size, 2, 'Reflected duplicate does not duplicate source audio');
      sinon.assert.calledOnceWithExactly(coverageChanged, 1100 * 24, 1200 * 24);

      assert([...segments.values()].every(segment => segment.timing === 'provider_timestamp'));
      const entry: VoiceTranscriptEntry = {
        id: 'entry',
        messageId: 'message',
        sessionId: 'session',
        epoch: 1,
        speaker: 'assistant',
        index: 0,
        revision: 1,
        text: 'Synthetic clip',
        startMs: 1050,
        endMs: 1150,
        partial: false
      };
      // Adjacent assistant captions constrain both optional padding boundaries.
      const neighbors = [
        {
          ...entry,
          id: 'before',
          startMs: 1000,
          endMs: 1050
        },
        {
          ...entry,
          id: 'after',
          startMs: 1150,
          endMs: 1200
        }
      ];
      const coverage = voiceClipCoverage(entry, [...sources.values()], neighbors);

      assert.equal(coverage.status, 'available');
      assert.equal(coverage.sources.length, 2);

      const clip: VoiceMessageClip = {
        ...coverage,
        id: 'clip',
        sessionId: 'session',
        epoch: 1,
        entryId: 'entry',
        revision: 1
      };
      const media = {
        findByIdsForUser: async (ids: string[], userId: string) => userId === 'owner'
          ? ids.filter(id => files.has(id)).map(id => ({
            id,
            status: 'ready',
            bucket: 'private',
            key: id
          })) : []
      } as MediaRepository;
      const storage = sandbox.createStubInstance(ObjectStorageServiceAdapter);
      storage.getObject.callsFake(async location => files.get(location.key)!);
      const extractor = new VoiceMessageClipExtractor(sessions, media, storage, content, spool);
      const extracted = await extractor.extract(session, clip, AbortSignal.timeout(10000));

      assert.deepEqual(
        readMonoVoiceWav(files.get(extracted.mediaId)!),
        Buffer.concat([first.subarray(2400), second.subarray(0, 2400)])
      );
      assert.equal(extracted.status, 'available', 'All selected samples are present even without a quiet tail');
      assert.equal(extracted.reason, undefined);

      const phrase = Buffer.alloc(48000);

      for (let sample = 0; sample < 24000; sample++)
        phrase.writeInt16LE(sample % 2 ? 1000 : -1000, sample * 2);

      archive.append(phrase, 2000, 3000);

      for (let from = 3200; from < 6000; from += 1000) {
        const to = Math.min(6000, from + 1000);
        archive.append(Buffer.alloc((to - from) * 48), from, to);
      }

      await archive.seal();

      const partialEntry = {
        ...entry,
        id: 'partial-entry',
        startMs: 2150,
        endMs: 2900
      };
      const partial: VoiceMessageClip = {
        ...clip,
        ...voiceClipCoverage(partialEntry, [...sources.values()], []),
        id: 'partial-clip',
        entryId: partialEntry.id
      };

      assert.equal(partial.status, 'partial');
      assert.equal(partial.reason, 'missing_audio');

      const trimmed = await extractor.extract(session, partial, AbortSignal.timeout(10000));

      assert.equal(trimmed.endSample, 3500 * 24);
      assert.equal(trimmed.status, 'partial');
      assert.deepEqual(trimmed.gaps, partial.gaps);
      assert.deepEqual(readMonoVoiceWav(files.get(trimmed.mediaId)!), Buffer.concat([phrase, Buffer.alloc(24000)]));

      const archivedPhrase = [...segments.values()].find(segment => segment.startMs === 2000);

      if (archivedPhrase?.mediaId)
        assert(readMonoVoiceWav(files.get(archivedPhrase.mediaId)!).subarray(0, phrase.length).equals(phrase));

      archive.append(Buffer.alloc(4800, 3), 1000, 1100);

      await archive.seal();

      const conflict = voiceClipCoverage(entry, [...sources.values()], neighbors);

      assert.equal(conflict.status, 'partial');
      assert.equal(conflict.reason, 'conflicting_audio');
    } finally {
      await archive.close();

      sandbox.restore();
      assert(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep + 'gaia-timed-archive-test-'));

      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
