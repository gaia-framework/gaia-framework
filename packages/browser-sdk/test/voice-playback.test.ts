import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserVoiceAudioPlayer } from '../dist/index.js';

function audioEnvironment(t: TestContext) {
  const sources: ScheduledSource[] = [];
  let context: AudioContextFixture | undefined;
  class AudioContextFixture {
    currentTime = 0;
    state = 'running';
    destination = {};

    constructor() {
      context = this;
    }

    async resume() {
    }

    async close() {
    }

    createBuffer(_channels: number, samples: number) {
      return { getChannelData: () => new Float32Array(samples) };
    }

    createBufferSource() {
      const source: ScheduledSource = {
        startsAt: 0, buffer: undefined, onended: null, connect() {
        }, disconnect() {
        }, stop() {
        },
        start(at: number) {
          this.startsAt = at;
        }
      };
      sources.push(source);

      return source;
    }
  }
  const previous = globalThis.AudioContext;
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, writable: true, value: AudioContextFixture });
  t.after(() => {
    globalThis.AudioContext = previous;
  });

  return {
    sources, context: () => {
      assert(context, 'Audio context not initialized');

      return context;
    }
  };
}

const pcm = (samples = 2400) => Buffer.alloc(samples * 2, 1).toString('base64');

test('idle output distinguishes silent keepalive PCM from queued speech', async (t) => {
  const fixture = audioEnvironment(t);
  const player = new BrowserVoiceAudioPlayer();
  assert.equal(player.isQuiet, false);

  await player.start();
  player.enqueue(Buffer.alloc(4800).toString('base64'), 0);
  assert.equal(player.isQuiet, true);
  player.enqueue(Buffer.alloc(4800, 48).toString('base64'), 1);
  assert.equal(player.isQuiet, false);
  fixture.sources[1].onended?.();
  assert.equal(player.isQuiet, true);
  fixture.context().state = 'suspended';
  assert.equal(player.isQuiet, false);

  await player.close();
});

test('short output schedules at 150ms without a response-complete event', async (t) => {
  const fixture = audioEnvironment(t);
  const player = new BrowserVoiceAudioPlayer();

  await player.start();

  player.enqueue(pcm(), 0);

  assert.equal(fixture.sources[0].startsAt, .15);
  fixture.context().currentTime = .2;
  const report = player.report();

  assert.equal(report.playedSamples, 1200);
  assert.equal(report.queuedSamples, 1200);
  player.clear();

  assert.equal(player.report().discardedSamples, 1200);
  assert.equal(player.report().playedSamples, 1200);

  await player.close();
});

test('speaker mute accounts for discarded in-flight audio and replacement resets epoch counters', async (t) => {
  const fixture = audioEnvironment(t);
  const player = new BrowserVoiceAudioPlayer();

  await player.start();

  player.enqueue(pcm(), 4, true);
  player.enqueue(pcm(), 4, true);

  assert.equal(fixture.sources.length, 0);
  assert.deepEqual(player.report(), { receivedSequence: 4, playedSamples: 0, queuedSamples: 0, discardedSamples: 2400 });
  player.reset();
  player.enqueue(pcm(), 0);

  assert.equal(player.report().discardedSamples, 0);
  assert.equal(player.report().receivedSequence, 0);

  await player.close();
});

test('playback overload clears stale queued speech and rejects the incoming range', async (t) => {
  audioEnvironment(t);
  const player = new BrowserVoiceAudioPlayer();

  await player.start();

  player.enqueue(pcm(24000), 0);
  player.enqueue(pcm(24000), 1);

  assert.throws(() => player.enqueue(pcm(), 2), error => {
    assert(error instanceof Error && 'audioDiagnostics' in error);
    assert.match(error.message, /keep up/);
    assert.deepEqual(error.audioDiagnostics, {
      receivedSequence: 1, playedSamples: 0, queuedSamples: 48000, discardedSamples: 0,
      incomingSamples: 2400, contextTime: 0, contextRunning: true, contextSuspended: false
    });
    assert(Object.values(error.audioDiagnostics as object).every(value => typeof value === 'number' || typeof value === 'boolean'));

    return true;
  });
  assert.deepEqual(player.report(), { receivedSequence: 2, queuedSamples: 0, playedSamples: 0, discardedSamples: 50400 });
  player.enqueue(pcm(), 2);

  assert.equal(player.report().queuedSamples, 0, 'A duplicate discarded range cannot be replayed');
  assert.throws(() => player.enqueue(pcm(24001), 3), error => {
    assert(error instanceof Error);
    assert.match(error.message, /Invalid voice output/);
    assert.equal('audioDiagnostics' in error, false);

    return true;
  });

  await player.close();
});

test('overload diagnostics retain partial rendering and suspended context state before clearing', async (t) => {
  const fixture = audioEnvironment(t);
  const player = new BrowserVoiceAudioPlayer();

  await player.start();

  player.enqueue(pcm(24000), 0);
  player.enqueue(pcm(24000), 1);
  fixture.context().currentTime = .65;
  fixture.context().state = 'suspended';

  assert.throws(() => player.enqueue(pcm(14400), 2), error => {
    assert(error instanceof Error && 'audioDiagnostics' in error);
    assert.deepEqual(error.audioDiagnostics, {
      receivedSequence: 1, playedSamples: 12000, queuedSamples: 36000, discardedSamples: 0,
      incomingSamples: 14400, contextTime: .65, contextRunning: false, contextSuspended: true
    });

    return true;
  });
  assert.deepEqual(
    player.report(),
    { receivedSequence: 2, playedSamples: 12000, queuedSamples: 0, discardedSamples: 50400 }
  );

  await player.close();
});

test('a valid one-second delivery burst keeps original samples and the normal 150ms start', async (t) => {
  const fixture = audioEnvironment(t);
  const player = new BrowserVoiceAudioPlayer();

  await player.start();

  player.enqueue(pcm(24000), 0);

  assert.equal(fixture.sources[0].startsAt, .15);
  assert.equal(player.report().discardedSamples, 0);
  fixture.context().currentTime = .65;

  assert.equal(player.report().playedSamples, 12000);
  assert.equal(player.report().queuedSamples, 12000);

  await player.close();
});

interface ScheduledSource {
  startsAt: number;
  buffer: {
    getChannelData(): Float32Array;
  } | undefined;
  onended: (() => void) | null;
  connect(): void;
  disconnect(): void;
  stop(): void;
  start(at: number): void;
}
