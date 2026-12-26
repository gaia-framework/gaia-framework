import assert from 'node:assert/strict';
import { maxClip, ReplyAudio } from '../../../../src/infrastructure/code/speech/ReplyAudio.js';

describe('Original reply audio', () => {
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
