import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioPacer } from '../src/AudioPacer.js';

test('mute purges queued speech and never replays it on unmute', () => {
  const frames: Int16Array[] = [];
  const pacer = new AudioPacer(24000, frame => frames.push(frame), () => {});
  pacer.setMuted(false);
  pacer.append(new Int16Array(960).fill(500));
  pacer.tick(10);
  pacer.setMuted(true);
  pacer.tick(20);
  pacer.setMuted(false);
  pacer.tick(30);

  assert.equal(frames[0][0], 500);

  assert(frames.slice(1).every(frame => frame.every(sample => sample === 0)));

  assert.equal(pacer.stats().discardedSamples, 720);

  pacer.close();
});

test('late ticks and overload discard stale speech instead of catching up', t => {
  t.mock.method(performance, 'now', () => 0);
  const frames: Int16Array[] = [];
  let discarded = 0;
  const pacer = new AudioPacer(24000, frame => frames.push(frame), samples => {
    discarded += samples;
  });
  pacer.setMuted(false);
  pacer.append(new Int16Array(4800).fill(1));
  pacer.append(new Int16Array(240).fill(2));
  pacer.tick(10);

  assert.equal(frames[0][0], 2);
  assert.equal(discarded, 4800);

  pacer.append(new Int16Array(960).fill(3));
  pacer.tick(1000);
  assert(frames[1].every(sample => sample === 0));

  assert.equal(pacer.stats().queuedSamples, 0);

  pacer.close();
});

test('closing from delivery cannot restart the native pacing timer', async () => {
  let frames = 0;
  const pacer = new AudioPacer(24000, () => {
    frames++;
    pacer.close();
  }, () => {});
  pacer.start();

  await new Promise(resolve => setTimeout(resolve, 60));

  assert.equal(frames, 1);
  assert.equal(pacer.stats().queuedSamples, 0);
});

test('a late timer preserves fresh speech and catches up by at most two frames', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const frames: Int16Array[] = [];
  const pacer = new AudioPacer(24000, frame => frames.push(frame), () => {});
  pacer.setMuted(false);
  pacer.start();
  now = 24;
  pacer.append(new Int16Array(240).fill(10));
  pacer.append(new Int16Array(240).fill(20));
  pacer.append(new Int16Array(240).fill(30));
  now = 25;
  t.mock.timers.tick(10);

  assert.deepEqual(frames.map(frame => frame[0]), [10, 20]);
  assert.equal(pacer.stats().discardedSamples, 0);

  now = 30;
  t.mock.timers.tick(5);

  assert.deepEqual(frames.map(frame => frame[0]), [10, 20, 30]);

  pacer.close();
});

test('a long stall expires old samples while retaining newly arrived speech', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const frames: Int16Array[] = [];
  const pacer = new AudioPacer(24000, frame => frames.push(frame), () => {});
  pacer.setMuted(false);
  pacer.start();
  pacer.append(new Int16Array(240).fill(10));
  now = 499;
  pacer.append(new Int16Array(240).fill(20));
  now = 500;
  t.mock.timers.tick(10);

  assert.deepEqual(frames.map(frame => frame[0]), [20]);
  assert.equal(pacer.stats().discardedSamples, 240);

  pacer.close();
});

test('reports mute, closure, queue pressure and expired audio as distinct discard causes', t => {
  t.mock.method(performance, 'now', () => 0);
  const drops: Array<{ samples: number; reason?: string }> = [];
  const pacer = new AudioPacer(24000, () => {}, (...args: [number, string?]) => drops.push({ samples: args[0], reason: args[1] }));
  pacer.setMuted(false);
  pacer.append(new Int16Array(240));
  pacer.setMuted(true);
  pacer.setMuted(false);
  pacer.append(new Int16Array(4800));
  pacer.append(new Int16Array(240));
  pacer.tick(500);
  pacer.append(new Int16Array(240));
  pacer.close();

  assert.deepEqual(drops, [
    { samples: 240, reason: 'microphone_muted' },
    { samples: 4800, reason: 'microphone_queue_limit' },
    { samples: 240, reason: 'microphone_stale_audio' },
    { samples: 240, reason: 'microphone_closed' }
  ]);
});
