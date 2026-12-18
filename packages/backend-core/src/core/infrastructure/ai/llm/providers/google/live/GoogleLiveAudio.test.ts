import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { GoogleLiveAudio, GoogleLiveAudioError } from './GoogleLiveAudio.js';

describe('Google Live audio pacing', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function setup() {
    const clock = sandbox.useFakeTimers();
    const events: VoiceProviderEvent[] = [];
    const audio = new GoogleLiveAudio(event => events.push(event), () => {});

    return { audio, clock, events };
  }

  it('keeps two minutes of continuous Duplex speech aligned through late ticks and stalls', () => {
    const { audio, clock, events } = setup();
    const chunk = Buffer.alloc(4800, 1).toString('base64');
    let next = 0;

    // A 27 ms timer under load cannot keep up at one 20 ms frame per tick.
    while (clock.now < 120_000) {
      while (next <= clock.now) {
        audio.enqueue(chunk);
        next += 100;
      }
      audio.tick(clock.now, true);
      clock.tick(clock.now === 27_000 ? 440 : 27);
    }
    const frames = events.filter(event => event.type === 'archive_audio');
    assert.ok(Math.abs(frames.at(-1)!.endMs - 120_000) <= 60);
    assert.ok(frames.every(frame => frame.pcm.byteLength <= 2880));
    assert.equal(frames[0].startMs, 0);
    assert.ok(frames.every((frame, index) => !index || frame.startMs === frames[index - 1].endMs));
    assert.equal(events.filter(event => event.type === 'audio').length, frames.length);
  });

  it('trims only leading digital silence and preserves even the quietest nonzero samples', () => {
    const { audio, events } = setup();
    const speech = Buffer.alloc(960);
    speech.writeInt16LE(1, 958);
    audio.enqueue(Buffer.alloc(9 * 48_000).toString('base64'));
    assert.equal(audio.position, 1000);
    audio.enqueue(Buffer.concat([speech, Buffer.alloc(48_000)]).toString('base64'));
    audio.tick(0, true);
    const first = events.find(event => event.type === 'audio');

    assert.deepEqual(first?.pcm, speech);
  });

  it('drops queued speech on interruption and plays the next model turn immediately', () => {
    const { audio, events } = setup();
    const speech = Buffer.alloc(960, 5);
    audio.enqueue(Buffer.alloc(4800, 10).toString('base64'));
    audio.tick(0, true);
    audio.clear();
    audio.enqueue(speech.toString('base64'));
    audio.tick(0, true);

    const frames = events.filter(event => event.type === 'audio');
    assert.equal(frames.length, 2);
    assert.deepEqual(frames[1].pcm, speech);
    assert.equal(audio.position, 40);
  });

  it('rejects malformed PCM separately from an excessive non-silent backlog', () => {
    const { audio } = setup();
    for (const invalid of ['!!!', 'mg==', 'AA=AA', 'AA..A=']) {
      assert.throws(() => audio.enqueue(invalid),
        error => error instanceof GoogleLiveAudioError && error.reason === 'invalid_audio');
    }

    audio.enqueue(Buffer.alloc(8 * 48_000, 1).toString('base64'));
    assert.throws(() => audio.enqueue('AQE='),
      error => error instanceof GoogleLiveAudioError && error.reason === 'audio_backlog');
    assert.equal(audio.position, 8000);
  });
});
