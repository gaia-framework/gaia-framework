import { describe, expect, it } from 'vitest';
import { voiceRequestPresentation } from './VoiceRequestPresentation';
import type { VoicePendingRequest } from '@gaia-framework/browser-sdk';

describe('Revision-ordered request presentation', () => {
  it('does not resurrect a resolved question when old events or recovery snapshots arrive', () => {
    const pending: VoicePendingRequest = {
      id: 'ordered',
      revision: 1,
      state: 'awaiting_clarification',
      summary: 'Weather',
      question: { id: 'q', text: 'Which state?' }
    };
    voiceRequestPresentation.update('c', 's', [pending]);
    const admitted: VoicePendingRequest = {
      ...pending,
      revision: 2,
      state: 'admitted',
      question: undefined,
      runId: 'run'
    };
    voiceRequestPresentation.update('c', 's', [admitted]);
    voiceRequestPresentation.update('c', 's', [pending]);
    const before = voiceRequestPresentation.getSnapshot();

    expect(before.find(value => value.request.id === pending.id)?.request).toBe(admitted);

    voiceRequestPresentation.update('c', 's', [admitted]);

    expect(voiceRequestPresentation.getSnapshot()).toBe(before);
  });
});
