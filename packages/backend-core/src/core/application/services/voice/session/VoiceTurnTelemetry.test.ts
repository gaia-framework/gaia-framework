import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceTurnTelemetry } from './VoiceTurnTelemetry.js';

describe('Voice turn timing', () => {
  it('observes delivery exactly once per submission without treating acceptance as playback', () => {
    const delivered = sinon.spy();
    let now = 0;
    const turn = new VoiceTurnTelemetry(undefined, () => now);
    turn.start('submission', 'first', delivered);
    turn.activity('acknowledgement', 'first');
    turn.playback('rtc', 12, false);
    turn.interrupt();
    turn.start('submission', 'second', delivered);
    turn.playback('rtc', 13, true);
    turn.playback('rtc', 14, true);
    turn.interrupt();
    turn.start('submission', 'third', delivered);
    now = 120_001;
    turn.close();
    assert.deepEqual(delivered.args.flat(), [
      'submitted', 'interrupted', 'submitted', 'playback_progress', 'submitted', 'observation_expired',
    ]);
  });

  it('separates transcript and task anchors, ignores silence and duplicate or unrelated reports', () => {
    let now = 45;
    const metrics = { incrementCounter: sinon.spy(), recordHistogram: sinon.spy() };
    const turn = new VoiceTurnTelemetry(metrics, () => now);
    turn.start('transcript');
    now += 100;
    turn.activity('delegation');
    turn.audio(new Uint8Array([0]));
    now += 25;
    turn.audio(new Uint8Array([1]));
    turn.audio(new Uint8Array([2]));
    turn.start('submission', 'private-command');
    turn.activity('acknowledgement', 'other');
    now += 50;
    turn.activity('acknowledgement', 'private-command');
    turn.playback('pcm', 120, false);
    turn.playback('pcm', 120, true);
    now += 20;
    turn.playback('pcm', 121, true);
    turn.interrupt();
    turn.activity('caption');
    assert.deepEqual(metrics.recordHistogram.args.map(args => args.slice(1)), [
      [100, { stage: 'transcript_to_delegation' }],
      [125, { stage: 'transcript_to_audio' }],
      [50, { stage: 'submission_to_acknowledgement' }],
      [70, { stage: 'submission_to_playback' }],
    ]);
    sinon.assert.calledOnceWithExactly(metrics.incrementCounter, 'voice_interruptions_total');
  });
});
