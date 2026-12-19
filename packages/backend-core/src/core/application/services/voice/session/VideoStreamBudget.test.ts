import assert from 'node:assert/strict';
import { VideoStreamBudget } from './VideoStreamBudget.js';
import { VoiceSessionCommandSchema } from '../../../../infrastructure/api/v1/requests/voice/VoiceSessionCommandSchema.js';

describe('negotiated camera stream', () => {
  it('tolerates a short burst without allowing sustained overrun', () => {
    for (const fps of [30, 60]) {
      const budget = new VideoStreamBudget();
      for (let i = 0; i < fps * 5; i++)
        assert.equal(budget.admit(fps, 2500, Math.floor(i * 1000 / fps)), true);

      const burst = Array.from({ length: 10 }, () => budget.admit(fps, 2500, 5000));
      assert.ok(burst.filter(Boolean).length <= 6);
      assert.equal(budget.admit(fps, 2500, 5100), true);
    }
  });

  it('bounds encoded bytes independently of the frame rate', () => {
    const budget = new VideoStreamBudget();
    assert.ok(budget.admit(60, 174764, 0));
    assert.ok(!budget.admit(60, 174764, 17));
    assert.ok(budget.admit(60, 174764, 1000));
  });

  it('requires one bounded frame type and explicit sequence and capture time', () => {
    const valid = (payload: unknown) => VoiceSessionCommandSchema.safeParse({
      type: 'voice.input.video', version: 1, sessionId: 's', id: 'i', generation: 1, epoch: 1, payload
    }).success;
    const frame = { h264: 'AAAAAWcA', timestampMs: 12, sequence: 0 };
    assert.ok(valid(frame));
    assert.ok(valid({ jpeg: '/9j/2Q==' }));
    for (const change of [{ h264: 'abcdabcd' }, { jpeg: '/9j/2Q==' }, { sequence: -1 },
      { timestampMs: -1 }, { timestampMs: undefined }, { h264: frame.h264 + 'A'.repeat(175000) }])
      assert.ok(!valid({ ...frame, ...change }));
  });
});
