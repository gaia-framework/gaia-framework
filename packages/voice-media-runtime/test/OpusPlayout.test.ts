import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createDecoder, createEncoder } from 'libopus-wasm';
import { OpusPlayout } from '../src/OpusPlayout.js';

async function stream(t: TestContext) {
  const encoder = await createEncoder({ sampleRate: 24000, channels: 1, frameSize: 240 });
  t.after(() => encoder.free());

  const decoder = await createDecoder({ sampleRate: 24000, channels: 1 });
  const sizes: number[] = [];
  const playout = new OpusPlayout(decoder, audio => sizes.push(audio.byteLength / 2));
  t.after(() => playout.close());

  const packet = encoder.encode(new Int16Array(240));
  const receive = (sequenceNumber: number, timestamp: number, ssrc = 1) =>
    playout.receive({ sequenceNumber, timestamp, ssrc }, packet);

  return { receive, sizes };
}

test('short Opus losses keep the audio clock aligned across RTP wrap without replaying late packets', async t => {
  const { receive, sizes } = await stream(t);
  receive(65534, 0x100000000 - 960);
  receive(1, 480);
  receive(1, 480);
  receive(0, 0);
  receive(2, 960);

  assert.deepEqual(sizes, [240, 480, 240, 240]);
});

test('Opus playout never fills intentional silence, unbounded gaps, malformed offsets or stream changes', async t => {
  const { receive, sizes } = await stream(t);
  receive(1, 0);
  receive(2, 1440);
  receive(50, 48000);
  receive(52, 48481);
  receive(54, 49441, 2);

  assert.deepEqual(sizes, [240, 240, 240, 240, 240]);
});
