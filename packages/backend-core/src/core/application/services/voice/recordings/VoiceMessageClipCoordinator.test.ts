import { expect } from 'chai';
import sinon from 'sinon';
import { VoiceMessageClipCoordinator } from './VoiceMessageClipCoordinator.js';
import { KnexVoiceClipRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceClipRepository.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import type { VoiceClipExtractor } from '../../../../domain/ports/speech/VoiceClipExtractor.js';
import type { VoiceSessionRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceAudioSource, VoiceMessageClip } from '../../../../domain/models/voice/VoiceMessageClip.js';

const session: VoiceSessionRecord = {
  sessionId: 'session',
  userId: 'user',
  conversationId: 'conversation',
  epoch: 1,
  generation: 1,
  modelId: 'openai:gpt-live-1.1',
  voice: 'marin',
  status: 'active',
  contextRevision: 0,
  startedAt: 0,
  updatedAt: 0,
  ownerId: 'worker',
  leaseExpiresAt: 30000,
  recordingStatus: 'active',
  usageComplete: false
};
const entry: VoiceTranscriptEntry = {
  id: 'entry',
  messageId: 'message',
  sessionId: 'session',
  epoch: 1,
  speaker: 'assistant',
  index: 0,
  revision: 1,
  text: 'CEDAR-842',
  startMs: 1000,
  endMs: 1200,
  partial: true
};

function source(id: string, start: number, end: number): VoiceAudioSource {
  return {
    id,
    segmentId: id,
    sessionId: 'session',
    epoch: 1,
    startSample: start * 24,
    endSample: end * 24,
    offsetSamples: 0,
    digest: id,
    status: 'available'
  };
}

describe('Voice message clip finalization', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture(signal?: AbortSignal, record = session) {
    const clock = sandbox.useFakeTimers();
    const clips = sandbox.createStubInstance(KnexVoiceClipRepository);
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    let saved: VoiceMessageClip | undefined;
    let retryAt = 0;
    let sources = [source('early', 1000, 2800)];
    clips.claim.callsFake(async (_identity, _entry, _owner, now) => now >= retryAt && saved?.status !== 'available');
    clips.current.callsFake(async () => saved);
    clips.sources.callsFake(async () => sources);
    Object.assign(clips, { sourceEndSample: async () => Math.max(...sources.map(item => item.endSample)) });
    clips.complete.callsFake(async (_identity, clip) => {
      saved = structuredClone(clip);
      retryAt = Date.now() + 1000;

      return true;
    });
    sessions.entries.resolves([entry]);
    const extract = sandbox.stub();
    extract.callsFake(async (
      _identity: VoiceSessionRecord,
      clip: VoiceMessageClip
    ) =>
      ({ ...clip, mediaId: 'immutable-media-' + extract.callCount }));
    const extractor: VoiceClipExtractor = { extract };
    const changed = sandbox.stub();
    const coordinator = new VoiceMessageClipCoordinator(record, clips, sessions, extractor, async () => undefined,
      changed, { enabled: true, groupingMs: 1500, signal });

    return {
      coordinator,
      clock,
      clips,
      changed,
      saved: () => saved,
      addTail: () => {
        sources = [...sources, source('late', 2800, 4200)];
      }
    };
  }

  it('never extracts a caption from session-only output, including during recovery', async () => {
    const f = fixture(undefined, { ...session, assistantRecordingScope: 'session' });

    f.coordinator.projected(entry);
    await f.coordinator.close();

    expect(f.saved()).to.include({ status: 'disabled', reason: 'timing_unavailable' });
    sinon.assert.notCalled(f.clips.sources);
  });

  it('repairs late audio after bounded retries without changing caption identity or polling unchanged coverage', async () => {
    const f = fixture();

    try {
      f.coordinator.projected(entry);

      await f.clock.tickAsync(5000);

      expect(f.saved()?.status).to.equal('partial');

      const first = f.saved()!;
      const attempts = f.clips.complete.callCount;

      await f.clock.tickAsync(10000);

      expect(f.clips.complete.callCount).to.equal(attempts, 'Unchanged missing audio does not loop');

      f.addTail();

      await f.coordinator.reconsiderCoverage(2800 * 24, 4200 * 24);
      await f.clock.tickAsync(2000);

      expect(f.saved()).to.include({
        id: first.id,
        entryId: first.entryId,
        revision: first.revision,
        status: 'available',
        endSample: 4200 * 24
      });
      expect(f.saved()?.mediaId).not.to.equal(first.mediaId);

      await f.coordinator.reconsiderCoverage(2800 * 24, 4200 * 24);
      await f.clock.tickAsync(2000);

      expect(f.clips.complete.callCount).to.equal(attempts + 1, 'Available clips are not re-extracted');
    } finally {
      await f.coordinator.close();
    }
  });

  it('retains fresh coverage arriving during the last bounded extraction attempt', async () => {
    const f = fixture();
    f.clips.complete.onCall(2).callsFake(async () => {
      f.addTail();

      await f.coordinator.reconsiderCoverage(2800 * 24, 4200 * 24);

      return false; // Source persistence invalidated the in-flight extraction owner.
    });

    try {
      f.coordinator.projected(entry);

      await f.clock.tickAsync(7000);

      expect(f.saved()).to.include({ status: 'available', endSample: 4200 * 24 });
      expect(f.clips.complete.callCount).to.equal(4);
    } finally {
      await f.coordinator.close();
    }
  });

  it('uses the final recorded range when closing or recovering an ended call', async () => {
    const f = fixture();
    f.coordinator.projected(entry);

    await f.coordinator.close();

    expect(f.saved()).to.include({ status: 'available', endSample: 2800 * 24 });

    await f.clock.tickAsync(10000);

    expect(f.clips.complete.callCount).to.equal(1);
  });

  it('finishes the recorded range when End Call races the previous extraction retry delay', async () => {
    const f = fixture();

    try {
      f.coordinator.projected(entry);

      await f.clock.tickAsync(1500);

      expect(f.saved()).to.include({ status: 'partial', endSample: 4200 * 24 });

      let finished = false;
      const closing = f.coordinator.close().then(() => {
        finished = true;
      });

      await f.clock.tickAsync(999);

      expect(finished).to.equal(false);

      await f.clock.tickAsync(1);
      await closing;

      expect(f.clips.complete.callCount).to.equal(2);
      expect(f.saved()).to.include({ status: 'available', endSample: 2800 * 24 });
    } finally {
      await f.coordinator.close();
    }
  });

  it('reclaims the final pass after the last live retry was removed from the pending queue', async () => {
    const f = fixture();
    f.coordinator.projected(entry);

    await f.clock.tickAsync(3500);

    expect(f.clips.complete.callCount).to.equal(3);

    // Worker recovery projects canonical captions again after sealing the archive.
    f.coordinator.projected(entry);
    const closing = f.coordinator.close();

    await f.clock.tickAsync(1000);
    await closing;

    expect(f.clips.complete.callCount).to.equal(4);
    expect(f.saved()).to.include({ status: 'available', endSample: 2800 * 24 });
  });

  it('keeps the final pass when close overlaps the last live extraction', async () => {
    const f = fixture();
    let release!: () => void;
    const lastExtraction = new Promise<void>(resolve => {
      release = resolve;
    });
    f.clips.sources.onCall(2).callsFake(async () => {
      await lastExtraction;

      return [source('early', 1000, 2800)];
    });
    f.coordinator.projected(entry);

    await f.clock.tickAsync(3500);

    expect(f.clips.complete.callCount).to.equal(2);

    const closing = f.coordinator.close();
    release();

    await f.clock.tickAsync(1000);
    await closing;

    expect(f.clips.complete.callCount).to.equal(4);
    expect(f.saved()).to.include({ status: 'available', endSample: 2800 * 24 });
  });

  it('cancels the final retry wait without starting another extraction', async () => {
    const controller = new AbortController();
    const f = fixture(controller.signal);
    f.coordinator.projected(entry);

    await f.clock.tickAsync(1500);

    const closing = f.coordinator.close();
    controller.abort();

    await closing;

    expect(f.clips.complete.callCount).to.equal(1);
    expect(f.clock.countTimers()).to.equal(0);
  });

  it('keeps a trailing gap when a bounded read ends before the rest of the recording', async () => {
    const f = fixture();
    f.clips.sources.resolves([source('bounded-window', 0, 4000)]);
    Object.assign(f.clips, { sourceEndSample: async () => 6000 * 24 });
    f.coordinator.projected(entry);

    await f.coordinator.close();

    expect(f.saved()).to.include({ status: 'partial', endSample: 4200 * 24 });
    expect(f.saved()?.gaps).to.deep.equal([{ startSample: 4000 * 24, endSample: 4200 * 24 }]);
  });

  it('does not infer end-of-recording from a legacy adapter without final-range evidence', async () => {
    const f = fixture();
    Object.assign(f.clips, { sourceEndSample: undefined });
    f.coordinator.projected(entry);

    await f.coordinator.close();

    expect(f.saved()).to.include({ status: 'partial', endSample: 4200 * 24 });
  });
});
