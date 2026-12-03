import assert from 'node:assert/strict';
import { VoiceReceiptTelemetry } from './VoiceReceiptTelemetry.js';

describe('Live image receipt observations', () => {
  function fixture() {
    let now = 1000;
    const samples: Record<string, unknown>[] = [];
    const telemetry = new VoiceReceiptTelemetry({
      sessionId: 's',
      userId: 'u',
      conversationId: 'c',
      epoch: 2,
      generation: 3
    },
      sample => samples.push(sample), () => now);
    const receipt = {
      messageId: 'm',
      commandId: 'image-receipt:m',
      epoch: 2,
      acceptedAt: 800,
      attemptedAt: 1000
    };

    return {
      telemetry,
      receipt,
      samples,
      time: (value: number) => {
        now = value;
      }
    };
  }

  it('records separate delivery and subsequent activity stages once without claiming semantic attribution', () => {
    const s = fixture();
    s.telemetry.track(s.receipt);
    s.telemetry.track(s.receipt);
    s.telemetry.activity('first_caption');

    assert.equal(s.samples.length, 1);

    s.time(1100);
    s.telemetry.sent(s.receipt.commandId);
    s.time(1200);
    s.telemetry.acknowledged(s.receipt.commandId);
    s.telemetry.acknowledged(s.receipt.commandId);
    s.time(1300);
    s.telemetry.activity('first_caption');
    s.telemetry.activity('first_caption');
    s.time(1400);
    s.telemetry.activity('first_audio');
    s.time(1500);
    s.telemetry.playback('pcm', 2400, true);
    s.telemetry.playback('pcm', 4800, true);

    assert.deepEqual(s.samples.map(sample => sample.stage), [
      'input_accepted',
      'context_sent',
      'provider_acknowledged',
      'first_caption',
      'first_audio',
      'playback_progress'
    ]);
    assert.deepEqual(s.samples.map(sample => sample.sinceInputAcceptedMs), [0, 300, 400, 500, 600, 700]);

    assert(s.samples.every(sample => sample.attribution === 'post_receipt_activity_not_semantic_attribution'));
    assert(s.samples.every(sample => !('text' in sample) && !('content' in sample)));
  });

  it('fences obsolete epochs and worker command identities, and does not treat silent or muted reports as playback', () => {
    const s = fixture();
    s.telemetry.track({ ...s.receipt, epoch: 1 });

    assert.equal(s.samples.length, 0);

    s.telemetry.track(s.receipt);
    s.telemetry.sent(s.receipt.commandId);
    s.telemetry.acknowledged('old-command');
    s.telemetry.activity('first_audio', {}, 'old-command');
    s.telemetry.playback('rtc', 0, true);
    s.telemetry.playback('rtc', 12, false);
    s.telemetry.playback('rtc', 12, true);

    assert.equal(s.samples.length, 2);

    s.telemetry.playback('rtc', 0, true);
    s.telemetry.playback('rtc', 1, true);

    assert.equal(s.samples.at(-1)?.stage, 'playback_progress');
  });

  it('bounds observations and reports missing stages on expiration and teardown', () => {
    const s = fixture();

    for (let index = 0; index < 33; index++)
      s.telemetry.track({ ...s.receipt, commandId: `image-receipt:${index}` });

    assert.equal(s.samples.filter(sample => sample.reason === 'capacity').length, 1);

    s.time(122000);
    s.telemetry.activity('first_audio');

    assert.equal(s.samples.filter(sample => sample.reason === 'observation_timeout').length, 32);
    assert.equal(s.telemetry.observing, false);

    s.telemetry.track({ ...s.receipt, attemptedAt: 122000 });
    s.telemetry.close('ended');

    assert.equal(s.samples.at(-1)?.reason, 'ended');
    assert.equal(s.telemetry.observing, false);
  });

  it('uses the API observation clock for elapsed timing, retaining worker clock data only as provenance', () => {
    const s = fixture();
    s.telemetry.track(s.receipt);
    s.telemetry.sent(s.receipt.commandId);
    s.time(1400);
    s.telemetry.activity('first_audio', { workerObservedAt: 900000 }, s.receipt.commandId);

    assert.equal(s.samples.at(-1)?.sinceInputAcceptedMs, 600);
    assert.equal(s.samples.at(-1)?.workerObservedAt, 900000);
  });
});
