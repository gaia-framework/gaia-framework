import { expect } from 'chai';
import { decodeVoiceAudioFrame, encodeVoiceAudioFrame } from './VoiceAudioFrame.js';
import { BoundedVoiceQueue } from './BoundedVoiceQueue.js';

describe('GAIA voice audio framing', () => {
  it('uses the documented little-endian vector and supports sliced buffers', () => {
    const bytes = encodeVoiceAudioFrame({
      sequence: 7,
      sampleOffset: 960,
      capturedAtMs: 40,
      pcm: Uint8Array.of(0, 128, 255, 127)
    });

    expect(Buffer.from(bytes).toString('hex')).to.equal('4741495601002000070000000000000000008e400000000000004440040000000080ff7f');

    const padded = new Uint8Array(bytes.length + 5);
    padded.set(bytes, 5);

    expect(decodeVoiceAudioFrame(padded.subarray(5))).to.deep.equal({
      sequence: 7,
      sampleOffset: 960,
      capturedAtMs: 40,
      pcm: Uint8Array.of(0, 128, 255, 127)
    });
  });

  it('rejects legacy PCM, invalid lengths, odd samples, versions and nonfinite clocks', () => {
    expect(() => decodeVoiceAudioFrame(Uint8Array.of(0, 1))).to.throw(Error, 'Truncated voice audio frame');

    for (const pcm of [new Uint8Array(0), new Uint8Array(3), new Uint8Array(4_802)]) {
      expect(() => encodeVoiceAudioFrame({
        sequence: 0,
        sampleOffset: 0,
        capturedAtMs: 0,
        pcm
      })).to.throw(Error, 'Invalid voice audio frame');
    }

    const bytes = encodeVoiceAudioFrame({
      sequence: 0,
      sampleOffset: 0,
      capturedAtMs: 0,
      pcm: new Uint8Array(2)
    });
    bytes[4] = 2;

    expect(() => decodeVoiceAudioFrame(bytes)).to.throw(Error, 'Unsupported voice audio framing');

    bytes[4] = 1;
    new DataView(bytes.buffer).setFloat64(20, Infinity, true);

    expect(() => decodeVoiceAudioFrame(bytes)).to.throw(Error, 'Invalid voice audio frame');
  });

  it('bounds accepted archival work while maintaining order independently from enqueue', async () => {
    const completed: number[] = [];

    let release: () => void = () => undefined;

    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const queue = new BoundedVoiceQueue(10, error => {
      throw error;
    });

    expect(queue.enqueue(6, async () => {
      await pending;

      completed.push(1);
    })).to.equal(true);
    expect(queue.enqueue(4, async () => {
      completed.push(2);
    })).to.equal(true);
    expect(queue.enqueue(1, async () => {
      completed.push(3);
    })).to.equal(false);
    expect(completed).to.deep.equal([]);

    release();

    await queue.drain();

    expect(completed).to.deep.equal([1, 2]);
    expect(queue.sizeBytes).to.equal(0);
  });
});
