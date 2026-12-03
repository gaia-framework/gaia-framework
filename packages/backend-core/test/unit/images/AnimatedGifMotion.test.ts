import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { animatedGifFramesDiffer } from '../../acceptance/providers/support/AnimatedGifMotion.ts';

describe('animated GIF acceptance motion', () => {
  it('accepts a change that starts after the second frame', () => {
    const frames = Buffer.from([
      1, 1,
      1, 1,
      1, 2,
    ]);

    assert.equal(animatedGifFramesDiffer(frames, 2, 3), true);
  });

  it('accepts an immediate change between the first two frames', () => {
    const frames = Buffer.from([
      1, 1,
      2, 2,
    ]);

    assert.equal(animatedGifFramesDiffer(frames, 2, 2), true);
  });

  it('rejects frames that never change', () => {
    const frames = Buffer.from([
      1, 1,
      1, 1,
      1, 1,
    ]);

    assert.equal(animatedGifFramesDiffer(frames, 2, 3), false);
  });

  it('rejects a single frame', () => {
    const frames = Buffer.from([1, 1, 2, 2]);

    assert.equal(animatedGifFramesDiffer(frames, 2, 1), false);
  });

  it('rejects a buffer shorter than the declared frames', () => {
    const frames = Buffer.from([1, 1]);

    assert.equal(animatedGifFramesDiffer(frames, 2, 2), false);
  });
});
