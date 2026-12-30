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
    const audio = new GoogleLiveAudio(
      (event) => events.push(event),
      () => {},
    );

    return { audio, clock, events };
  }

  it('keeps late microphone batches intact after a partial flush and resumes idle silence', () => {
    const clock = sandbox.useFakeTimers();
    const sent: Buffer[] = [];
    const audio = new GoogleLiveAudio(
      () => {},
      (data) => sent.push(Buffer.from(data, 'base64')),
      true,
    );
    const packet = Buffer.alloc(4800, 12);

    audio.append(packet);
    clock.tick(150);
    audio.tick(clock.now, true);
    assert.equal(sent.length, 1);
    assert(sent[0].length > 3000 && sent[0].length < 3200);

    for (let i = 0; i < 20; i++) {
      audio.append(packet);
      clock.tick(110);
      audio.tick(clock.now, true);
    }

    assert.equal(sent.length, 21);
    assert(sent.every((frame) => frame.some((byte) => byte !== 0)));
    clock.tick(100);
    audio.tick(clock.now, true);
    assert(sent.at(-1)?.equals(Buffer.alloc(3200)));
    clock.tick(100);
    audio.tick(clock.now, true);
    assert.equal(sent.length, 23);
  });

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
    const frames = events.filter((event) => event.type === 'archive_audio');
    assert.ok(Math.abs(frames.at(-1)!.endMs - 120_000) <= 60);
    assert.ok(frames.every((frame) => frame.pcm.byteLength <= 2880));
    assert.equal(frames[0].startMs, 0);
    assert.ok(frames.every((frame, index) => !index || frame.startMs === frames[index - 1].endMs));
    assert.equal(events.filter((event) => event.type === 'audio').length, frames.length);
  });

  it('forwards successive Duplex bursts to the Code playback clock without clipping or reordering', () => {
    const clock = sandbox.useFakeTimers();
    const playback: Buffer[] = [];
    const archive: Buffer[] = [];
    const audio = new GoogleLiveAudio(
      (event) => {
        if (event.type === 'audio') playback.push(Buffer.from(event.pcm));
        if (event.type === 'archive_audio') archive.push(Buffer.from(event.pcm));
      },
      () => {},
      true,
    );
    const expected: Buffer[] = [];

    // Model ten seconds of stalled delivery over a long conversation.
    for (let burst = 1; burst <= 10; burst++) {
      const pcm = Buffer.alloc(2 * 48_000, burst);
      expected.push(pcm);
      audio.enqueue(pcm.toString('base64'));
      for (let elapsed = 0; elapsed < 1000; elapsed += 20) {
        audio.tick(clock.now, true);
        clock.tick(20);
      }
      clock.tick(1000);
    }

    assert.ok(playback.every((packet) => packet.length <= 4800));
    assert.deepEqual(Buffer.concat(playback), Buffer.concat(expected));
    assert.deepEqual(archive, playback);
    assert.equal(audio.position, 20_000);
  });

  it('retains held approval timing even when the client handles playout', () => {
    const clock = sandbox.useFakeTimers();
    const packets: number[] = [];
    const audio = new GoogleLiveAudio(
      (event) => {
        if (event.type === 'audio') packets.push(event.pcm.byteLength);
      },
      () => {},
      true,
    );

    audio.enqueue(Buffer.alloc(4800, 10).toString('base64'), true);
    audio.tick(clock.now, true, true);
    assert.deepEqual(packets, []);
    audio.releaseApproval(clock.now);
    audio.tick(clock.now, true);
    clock.tick(10);
    audio.tick(clock.now, true);
    assert.deepEqual(packets, [960]);
  });

  it('trims only leading digital silence and preserves even the quietest nonzero samples', () => {
    const { audio, events } = setup();
    const speech = Buffer.alloc(960);
    speech.writeInt16LE(1, 958);
    audio.enqueue(Buffer.alloc(9 * 48_000).toString('base64'));
    assert.equal(audio.position, 1000);
    audio.enqueue(Buffer.concat([speech, Buffer.alloc(48_000)]).toString('base64'));
    audio.tick(0, true);
    const first = events.find((event) => event.type === 'audio');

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

    const frames = events.filter((event) => event.type === 'audio');
    assert.equal(frames.length, 2);
    assert.deepEqual(frames[1].pcm, speech);
    assert.equal(audio.position, 40);
  });

  it('rejects malformed PCM separately from an excessive non-silent backlog', () => {
    const { audio } = setup();
    for (const invalid of ['!!!', 'mg==', 'AA=AA', 'AA..A=']) {
      assert.throws(
        () => audio.enqueue(invalid),
        (error) => error instanceof GoogleLiveAudioError && error.reason === 'invalid_audio',
      );
    }

    audio.enqueue(Buffer.alloc(8 * 48_000, 1).toString('base64'));
    assert.throws(
      () => audio.enqueue('AQE='),
      (error) => error instanceof GoogleLiveAudioError && error.reason === 'audio_backlog',
    );
    assert.equal(audio.position, 8000);
  });
});
