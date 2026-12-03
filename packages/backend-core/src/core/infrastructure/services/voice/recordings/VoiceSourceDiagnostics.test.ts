import { expect } from 'chai';
import { VoiceSourceRanges } from './VoiceSourceDiagnostics.js';

describe('Voice source diagnostic intervals', () => {
  it('reports an observed loss and clears it only when late samples fill the interval', () => {
    const ranges = new VoiceSourceRanges();

    ranges.observe(0, 4800);
    ranges.observe(9600, 14400);

    expect(ranges.snapshot()).to.include({
      trackedGapCount: 1,
      trackedGapSamples: 4800,
      continuityKnown: true
    });

    ranges.observe(4800, 9600);

    expect(ranges.snapshot()).to.include({
      trackedGapCount: 0,
      trackedGapSamples: 0,
      lateFrames: 1
    });
  });

  it('does not treat conflicting metadata as available source coverage', () => {
    const ranges = new VoiceSourceRanges();

    ranges.observe(0, 4800);
    ranges.observe(9600, 14400);
    ranges.conflict();

    expect(ranges.snapshot()).to.include({ conflictingRanges: 1, trackedGapSamples: 4800 });
  });

  it('counts fixed rejection reasons without advancing the committed sample interval', () => {
    const ranges = new VoiceSourceRanges();

    ranges.reject('invalidReflectedAudio');
    ranges.reject('invalidArchiveAudio');
    ranges.reject('queueCapacity');
    ranges.reject('commitFailed');

    expect(ranges.snapshot()).to.include({
      frames: 0,
      invalidReflectedAudio: 1,
      invalidArchiveAudio: 1,
      queueCapacity: 1,
      commitFailed: 1
    });
    expect(ranges.snapshot().lastEndSample).to.be.undefined;
  });

  it('retains unknown continuity after bounded range storage saturates, even after late fill', () => {
    const ranges = new VoiceSourceRanges(2);

    ranges.observe(0, 10);
    ranges.observe(20, 30);
    ranges.observe(40, 50);
    ranges.observe(0, 50);

    expect(ranges.snapshot()).to.include({
      continuityKnown: false,
      trackedGapCount: 1,
      trackedGapSamples: 10,
      highWaterSample: 50
    });
  });

  it('ignores invalid numeric intervals and merges overlapping observations', () => {
    const ranges = new VoiceSourceRanges();

    ranges.observe(Number.NaN, 10);
    ranges.observe(10, 10);
    ranges.observe(0, 10);
    ranges.observe(5, 20);

    expect(ranges.snapshot()).to.include({
      frames: 2,
      samples: 25,
      trackedGapCount: 0,
      firstStartSample: 0,
      lastEndSample: 20
    });
  });
});
