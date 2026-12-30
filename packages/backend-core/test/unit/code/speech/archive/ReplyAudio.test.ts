import assert from 'node:assert/strict';
import { maxClip, ReplyAudio } from '../../../../../src/infrastructure/code/speech/archive/ReplyAudio.js';

describe('Original reply audio', () => {
  it('does not attach a late tail and minutes of background PCM to the next reply', () => {
    const audio = new ReplyAudio();
    const background = Buffer.alloc(4800);
    for (let offset = 0; offset < background.length; offset += 2) {
      background.writeInt16LE(offset % 6 ? -2 : 3, offset);
    }
    audio.append(Buffer.alloc(4800, 6));
    for (let i = 0; i < 2600; i++) audio.append(background);

    const next = Buffer.from([0, 7, 0, 6, 0, 5]);
    audio.append(next);
    assert.deepEqual(audio.take(), Buffer.concat([Buffer.alloc(5760), next]));
  });

  it('preserves a long pause within a single spoken reply', () => {
    const audio = new ReplyAudio();
    const parts = [Buffer.from([0, 7]), Buffer.alloc(48000 * 21), Buffer.from([0, 3])];
    for (const frame of parts) audio.append(frame);
    assert.deepEqual(audio.take(), Buffer.concat(parts));
  });

  it('keeps speech after a long idle call without replaying minutes of silence', () => {
    const audio = new ReplyAudio();
    const silence = Buffer.alloc(48000);
    for (let i = 0; i < 300; i++) audio.append(silence);
    audio.append(Buffer.from([0, 1, 2, 0]));
    audio.append(silence);
    assert.deepEqual(
      audio.take(),
      Buffer.concat([Buffer.alloc(5760), Buffer.from([0, 1, 2, 0]), Buffer.alloc(5760)]),
    );
  });

  it('keeps the exact samples and timing between speech segments across packets', () => {
    const audio = new ReplyAudio();
    const frames = [Buffer.from([0, 0, 0, 1, 0, 0]), Buffer.alloc(96000), Buffer.from([5, 0, 0, 0])];
    for (const frame of frames) audio.append(frame);
    assert.deepEqual(audio.take(), Buffer.concat(frames));
    assert.equal(audio.take(), undefined);
  });

  it('never presents silence or an overlong partial recording as a saved answer', () => {
    const audio = new ReplyAudio();
    audio.append(Buffer.alloc(4800));
    assert.equal(audio.take(), undefined);
    audio.append(Buffer.alloc(maxClip, 1));
    audio.append(Buffer.from([3, 4]));
    assert.equal(audio.take(), undefined);
    audio.append(Buffer.from([5, 6]));
    assert.deepEqual(audio.take(), Buffer.from([5, 6]));
  });
});
