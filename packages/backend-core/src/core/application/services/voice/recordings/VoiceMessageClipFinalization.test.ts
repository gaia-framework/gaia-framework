import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceMessageClipCoordinator } from './VoiceMessageClipCoordinator.js';
import { KnexVoiceClipRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceClipRepository.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import type { VoiceClipExtractor } from '../../../../domain/ports/speech/VoiceClipExtractor.js';
import type { VoiceMessageClip } from '../../../../domain/models/voice/VoiceMessageClip.js';
import type { VoiceSessionRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';

describe('Bounded post-call clip finalization', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture(count: number, signal?: AbortSignal) {
    const clock = sandbox.useFakeTimers();
    const session = {
      sessionId: 'session',
      userId: 'owner',
      epoch: 1,
      generation: 1
    } as VoiceSessionRecord;
    const entries: VoiceTranscriptEntry[] = Array.from({ length: count }, (_, index) => ({
      id: `entry-${index}`,
      messageId: `message-${index}`,
      sessionId: 'session',
      epoch: 1,
      revision: 1,
      index,
      speaker: 'assistant',
      text: 'Synthetic caption',
      startMs: 1000 + index * 5000,
      endMs: 1200 + index * 5000,
      partial: false,
    }));
    const clips = sandbox.createStubInstance(KnexVoiceClipRepository);
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const saved = new Map<string, VoiceMessageClip>();
    clips.claim.callsFake(async (_session, entry) => saved.get(entry.id)?.status !== 'available');
    clips.current.callsFake(async (_sessionId, _userId, entryId) => saved.get(entryId));
    clips.sources.resolves([
      {
        id: 'source',
        sessionId: 'session',
        epoch: 1,
        segmentId: 'archive',
        startSample: 0,
        endSample: 24_000 * 60,
        offsetSamples: 0,
        digest: 'digest',
        status: 'available'
      }
    ]);
    clips.sourceEndSample.resolves(24_000 * 60);
    clips.complete.callsFake(async (_session, clip) => {
      saved.set(clip.entryId, clip);

      return true;
    });
    sessions.entries.resolves(entries);
    let active = 0;
    let peak = 0;
    const extract = sandbox.stub<Parameters<VoiceClipExtractor['extract']>, ReturnType<VoiceClipExtractor['extract']>>();
    extract.callsFake(async (_session, clip) => {
      active++;
      peak = Math.max(peak, active);

      await new Promise<void>(resolve => setTimeout(resolve, 1000));

      active--;

      return { ...clip, mediaId: `media-${clip.entryId}` };
    });
    const seal = sandbox.stub().resolves();
    const changed = sandbox.stub();
    const coordinator = new VoiceMessageClipCoordinator(session, clips, sessions, { extract }, seal, changed,
      { enabled: true, groupingMs: 0, signal });
    entries.forEach(entry => coordinator.projected(entry));

    return {
      coordinator,
      clips,
      clock,
      extract,
      saved,
      changed,
      seal,
      peak: () => peak,
      active: () => active
    };
  }

  it('finishes eight independent clips in four extraction intervals with at most two active', async () => {
    const f = fixture(8);
    let settled = false;
    const closing = f.coordinator.close().then(() => {
      settled = true;
    });

    await f.clock.tickAsync(3999);

    assert.equal(settled, false);
    assert.equal(f.saved.size, 6);
    assert.equal(f.peak(), 2);

    await f.clock.tickAsync(1);
    await closing;

    assert.equal(f.saved.size, 8);
    assert.equal(f.changed.callCount, 8);
    assert.equal(f.active(), 0);

    assert(f.extract.getCalls().every(call => call.args[1].sources.length > 0));

    assert.equal(f.clock.countTimers(), 0);
  });

  it('publishes final readiness per clip before unrelated extractions finish', async () => {
    const f = fixture(4);
    let finished = false;
    const closing = f.coordinator.close({ sourcesDrained: true }).then(() => { finished = true; });
    await f.clock.tickAsync(1000);
    assert.equal(finished, false);
    assert.equal(f.saved.size, 2);
    assert.equal(f.changed.callCount, 2);
    for (const clip of f.saved.values())
      assert.deepEqual(clip.finalized, { generation: 1, mediaGeneration: 1, boundaryKey: '[]' });
    await f.clock.tickAsync(1000);
    await closing;
    assert.equal(f.saved.size, 4);
  });

  it('never labels in-flight live extraction final when close begins during its await', async () => {
    const f = fixture(2);
    await f.clock.tickAsync(500);
    const closing = f.coordinator.close({ sourcesDrained: true });
    await f.clock.tickAsync(600);
    assert.equal(f.changed.firstCall.args[1].finalized, undefined);
    await f.clock.tickAsync(2000);
    await closing;
  });

  it('keeps final readiness absent when source drain was not confirmed or extraction failed', async () => {
    const f = fixture(2);
    f.extract.onFirstCall().rejects(new Error('storage unavailable'));
    const closing = f.coordinator.close({ sourcesDrained: false });
    await f.clock.tickAsync(2000);
    await closing;
    for (const clip of f.saved.values()) assert.equal(clip.finalized, undefined);
  });

  it('does not certify an extraction failure even after sources drained', async () => {
    const f = fixture(2);
    f.extract.onFirstCall().rejects(new Error('storage unavailable'));
    const closing = f.coordinator.close({ sourcesDrained: true });
    await f.clock.tickAsync(2000);
    await closing;
    const failed = [...f.saved.values()].filter(clip => !clip.mediaId);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].finalized, undefined);
    assert.equal([...f.saved.values()].filter(clip => clip.finalized).length, 1);
  });

  it('shares a close operation and never double-claims the same caption', async () => {
    const f = fixture(3);
    const closing = f.coordinator.close();

    assert.equal(f.coordinator.close(), closing);

    await f.clock.tickAsync(2000);
    await closing;

    assert.equal(f.clips.claim.callCount, 3);
    assert.equal(f.clips.complete.callCount, 3);

    await f.coordinator.close();

    assert.equal(f.clips.claim.callCount, 3);
  });

  it('keeps live extraction serial and waits for it before starting the final batch', async () => {
    const f = fixture(4);

    await f.clock.tickAsync(500);

    assert.equal(f.extract.callCount, 1);
    assert.equal(f.active(), 1);

    const closing = f.coordinator.close();

    await f.clock.tickAsync(599);

    assert.equal(f.extract.callCount, 1);

    await f.clock.tickAsync(1);

    assert.equal(f.extract.callCount, 3);
    assert.equal(f.peak(), 2);

    await f.clock.tickAsync(2000);
    await closing;

    assert.equal(f.clips.complete.callCount, 4);
  });

  it('drains the other clips before reporting a persistence failure', async () => {
    const f = fixture(4);
    let rejected = false;
    f.clips.complete.onFirstCall().rejects(new Error('Synthetic persistence failure'));
    const closing = f.coordinator.close();
    const rejection = assert.rejects(closing, (error: unknown) => {
      rejected = true;

      return error instanceof AggregateError && error.errors.length === 1;
    });

    await f.clock.tickAsync(1999);

    assert.equal(rejected, false);
    assert.equal(f.active(), 2);

    await f.clock.tickAsync(1);
    await rejection;

    assert.equal(f.saved.size, 3);
    assert.equal(f.active(), 0);
    assert.equal(f.clock.countTimers(), 0);
  });

  it('stops queued work on cancellation while draining work already started', async () => {
    const controller = new AbortController();
    const f = fixture(5, controller.signal);
    const closing = f.coordinator.close();

    await f.clock.tickAsync(100);

    controller.abort();

    await f.clock.tickAsync(900);
    await closing;

    assert.equal(f.clips.claim.callCount, 2);
    assert.equal(f.active(), 0);
    assert.equal(f.clock.countTimers(), 0);
  });

  it('preserves the cooldown and bounded retry when another claim owns one clip', async () => {
    const f = fixture(3);
    f.clips.claim.onFirstCall().resolves(false);
    const closing = f.coordinator.close();

    await f.clock.tickAsync(999);

    assert.equal(f.clips.claim.callCount, 2);

    await f.clock.tickAsync(2001);
    await closing;

    assert.equal(f.clips.claim.callCount, 4);
    assert.equal(f.clips.complete.callCount, 3);
    assert.equal(f.saved.size, 3);
    assert.equal(f.peak(), 2);
  });
});
