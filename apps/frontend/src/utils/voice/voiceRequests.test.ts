import { describe, it, expect } from 'vitest';
import { mergeVoiceRequests } from './voiceRequests';

describe('request recovery ordering', () => {
  it('does not restore a question when an older snapshot arrives after admission', () => {
    const admitted = {
      id: 'one',
      revision: 3,
      state: 'admitted' as const,
      summary: 'Weather',
      runId: 'run'
    };
    const question = {
      id: 'one',
      revision: 2,
      state: 'awaiting_clarification' as const,
      summary: 'Weather',
      question: { id: 'q', text: 'Which state?' }
    };

    expect(mergeVoiceRequests([admitted], [question])).toEqual([admitted]);
    expect(mergeVoiceRequests([question], [admitted])).toEqual([admitted]);
  });

  it('retains independent requests while applying cancellation to its own target', () => {
    const first = {
      id: 'one',
      revision: 1,
      state: 'collecting' as const,
      summary: 'Weather'
    };
    const other = { ...first, id: 'two' };
    const cancelled = { ...first, revision: 2, state: 'cancelled' as const };

    expect(mergeVoiceRequests([first, other], [cancelled])).toEqual([cancelled, other]);
  });
});
