import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunExperience } from './RunExperience';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Local Run measurement', () => {
  it('deduplicates stages and drops queued observations when the session changes', async () => {
    vi.useFakeTimers();
    const recordRunExperience = vi.fn().mockResolvedValue(undefined);
    const experience = new RunExperience({
      getRunExperienceConfig: async () => ({ sampleRate: 1, inspectionEnabled: true }),
      recordRunExperience,
    });
    const disconnect = experience.connect();
    await Promise.resolve();
    experience.start('private', ['first_text', 'final_render']);
    vi.advanceTimersByTime(52);
    experience.finish('private', 'first_text');
    experience.finish('private', 'first_text');
    vi.advanceTimersByTime(42);
    experience.finish('private', 'final_render');
    expect(experience.tracking('private')).toBe(false);
    expect(recordRunExperience).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1600);
    expect(recordRunExperience.mock.calls[0][0]).toEqual({
      platform: 'web', samples: [{ stage: 'first_text', durationMs: 52 }, { stage: 'final_render', durationMs: 94 }],
    });
    experience.start('next-user', ['approval_visible']);
    experience.finish('next-user', 'approval_visible');
    disconnect();
    await vi.advanceTimersByTimeAsync(2000);
    expect(recordRunExperience).toHaveBeenCalledTimes(1);
  });

  it('keeps late samples distinct from legacy reports and batches actual losses without identifiers', async () => {
    vi.useFakeTimers();
    const recordRunExperience = vi.fn().mockResolvedValue(undefined);
    const experience = new RunExperience({
      getRunExperienceConfig: async () => ({
        sampleRate: 1, inspectionEnabled: true, coverageEnabled: true, conversationInspectionEnabled: true,
      }),
      recordRunExperience,
    });
    const capability = vi.fn();
    const disconnect = experience.connect(capability);
    await Promise.resolve();
    expect(capability).toHaveBeenCalledWith(true);

    experience.start('private', ['first_text', 'final_render']);
    await vi.advanceTimersByTimeAsync(1500);
    expect(recordRunExperience.mock.calls[0][0]).toEqual({
      platform: 'web', samples: [], coverage: [
        { stage: 'first_text', outcome: 'started', count: 1 },
        { stage: 'final_render', outcome: 'started', count: 1 },
      ],
    });
    experience.finish('private', 'first_text');
    await vi.advanceTimersByTimeAsync(1500);
    expect(recordRunExperience.mock.calls[1][0].coverage).toEqual([]);

    experience.forget('private');
    for (let i = 0; i < 26; i++) {
      experience.start('private-' + i, ['first_text']);
      experience.finish('private-' + i, 'first_text');
    }
    await vi.advanceTimersByTimeAsync(1500);
    const batch = recordRunExperience.mock.calls[2][0];
    expect(batch.samples).toHaveLength(24);
    expect(batch.coverage).toEqual([
      { stage: 'final_render', outcome: 'discarded', count: 1 },
      { stage: 'first_text', outcome: 'started', count: 26 },
      { stage: 'first_text', outcome: 'dropped', count: 2 },
    ]);
    expect(JSON.stringify(batch)).not.toContain('private');
    disconnect();
  });

  it('counts a recovered approval once even when its live event is replayed after display', async () => {
    vi.useFakeTimers();
    const recordRunExperience = vi.fn().mockResolvedValue(undefined);
    const experience = new RunExperience({
      getRunExperienceConfig: async () => ({ sampleRate: 1, inspectionEnabled: true }),
      recordRunExperience,
    });
    const disconnect = experience.connect();
    await Promise.resolve();

    for (const requestId of ['a', 'a', 'b']) {
      experience.approvalReceived(requestId);
      vi.advanceTimersByTime(12);
      experience.finish('approval:' + requestId, 'approval_visible');
    }
    await vi.advanceTimersByTimeAsync(1600);

    expect(recordRunExperience.mock.calls[0][0].samples).toEqual([
      { stage: 'approval_visible', durationMs: 12 }, { stage: 'approval_visible', durationMs: 12 },
    ]);
    disconnect();
  });

  it('drops in-flight sends and pending renders across hidden intervals', async () => {
    vi.useFakeTimers();
    const experience = new RunExperience({
      getRunExperienceConfig: async () => ({ sampleRate: 1, inspectionEnabled: true }),
      recordRunExperience: vi.fn(),
    });
    const disconnect = experience.connect();
    await Promise.resolve();
    const sentAt = performance.now();
    experience.start('rendering', ['final_render']);

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(5000);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));

    experience.start('late', ['first_text'], sentAt);
    experience.start('visible', ['first_text']);
    expect(experience.tracking('rendering')).toBe(false);
    expect(experience.tracking('late')).toBe(false);
    expect(experience.tracking('visible')).toBe(true);
    disconnect();
  });

  it('remains silent on old servers and ignores stale config responses', async () => {
    let first = true;
    const recordRunExperience = vi.fn();
    const experience = new RunExperience({
      getRunExperienceConfig: async () => {
        if (!first) throw new Error('unsupported');
        first = false;
        return { sampleRate: 1, inspectionEnabled: true };
      },
      recordRunExperience,
    });
    experience.connect()();
    const disconnect = experience.connect();
    await Promise.resolve();
    experience.start('private', ['first_activity']);
    expect(experience.tracking('private')).toBe(false);
    disconnect();
    expect(recordRunExperience).not.toHaveBeenCalled();
  });
});
