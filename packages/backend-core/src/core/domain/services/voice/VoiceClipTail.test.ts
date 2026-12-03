import { expect } from 'chai';
import type { VoiceMessageClip } from '../../models/voice/VoiceMessageClip.js';
import { settleVoiceClipTail } from './VoiceClipTail.js';

function fixture(startMs = 54050, endMs = 56100, captionEndMs = 54600) {
  const clip: VoiceMessageClip = {
    id: 'clip',
    sessionId: 'session',
    epoch: 1,
    entryId: 'reply',
    revision: 2,
    status: 'available',
    startSample: startMs * 24,
    endSample: endMs * 24,
    captionEndSample: captionEndMs * 24,
    sources: [
      {
        sourceId: 'a',
        segmentId: 'first',
        startSample: startMs * 24,
        endSample: 54800 * 24,
        offsetSamples: 0
      },
      {
        sourceId: 'b',
        segmentId: 'second',
        startSample: 54800 * 24,
        endSample: endMs * 24,
        offsetSamples: 0
      }
    ],
    gaps: []
  };
  const pcm = new Uint8Array((clip.endSample - clip.startSample) * 2);
  const view = new DataView(pcm.buffer);

  const speech = (fromMs: number, toMs: number, amplitude = 1000) => {
    for (let sample = (fromMs - startMs) * 24; sample < (toMs - startMs) * 24; sample++)
      view.setInt16(sample * 2, sample % 2 ? amplitude : -amplitude, true);
  };

  return { clip, pcm, speech };
}

describe('Recorded voice clip endings', () => {
  it('retains the observed short reply and quiet tail across archive segments', () => {
    const { clip, pcm, speech } = fixture();
    speech(54480, 55000);
    speech(55000, 55180, 10);
    const result = settleVoiceClipTail(clip, pcm);

    expect(result.status).to.equal('available');
    expect(result.endSample).to.equal(55330 * 24);
    expect(result.sources.at(-1)?.endSample).to.equal(result.endSample);
    expect(clip.endSample).to.equal(56100 * 24, 'Source coverage is immutable');
  });

  it('does not mistake a pause before a quiet final syllable for the end', () => {
    const { clip, pcm, speech } = fixture();
    speech(54480, 54680);
    speech(55000, 55200, 9);

    expect(settleVoiceClipTail(clip, pcm).endSample).to.equal(55350 * 24);
  });

  it('keeps fully covered audio available when optional padding cannot be shortened', () => {
    const { clip, pcm, speech } = fixture();
    speech(54480, 56100);
    const result = settleVoiceClipTail(clip, pcm);

    expect(result.status).to.equal('available');
    expect(result.reason).to.be.undefined;
    expect(result.endSample).to.equal(clip.endSample);
  });

  it('does not treat missing/conflicting audio as evidence of silence', () => {
    const { clip, pcm } = fixture();

    for (const reason of ['missing_audio', 'conflicting_audio'] as const) {
      const partial = {
        ...clip,
        status: 'partial' as const,
        reason,
        gaps: [{ startSample: 55000 * 24, endSample: 56100 * 24 }]
      };

      expect(settleVoiceClipTail(partial, pcm)).to.equal(partial);
    }
  });

  it('retains a gap and partial status while trimming its covered quiet suffix', () => {
    const { clip, pcm, speech } = fixture();
    speech(54480, 54800);
    const partial = {
      ...clip,
      status: 'partial' as const,
      reason: 'missing_audio' as const,
      gaps: [{ startSample: 55000 * 24, endSample: 55200 * 24 }]
    };
    const original = pcm.slice();
    const result = settleVoiceClipTail(partial, pcm);

    expect(result.endSample).to.equal(55350 * 24);
    expect(result.status).to.equal('partial');
    expect(result.reason).to.equal('missing_audio');
    expect(result.gaps).to.deep.equal(partial.gaps);
    expect(pcm).to.deep.equal(original);
  });

  it('preserves an unknown near-tail gap when activity continues beyond the caption anchor', () => {
    const { clip, pcm, speech } = fixture(20450, 24400, 21600);

    speech(21600, 22340);

    const partial: VoiceMessageClip = {
      ...clip,
      status: 'partial',
      reason: 'missing_audio',
      sources: [
        {
          sourceId: 'a',
          segmentId: 'first',
          startSample: 20450 * 24,
          endSample: 22400 * 24,
          offsetSamples: 0
        },
        {
          sourceId: 'b',
          segmentId: 'second',
          startSample: 22600 * 24,
          endSample: 24400 * 24,
          offsetSamples: 0
        }
      ],
      gaps: [{ startSample: 22400 * 24, endSample: 22600 * 24 }]
    };
    const result = settleVoiceClipTail(partial, pcm);

    // Only 60 ms is quiet before unknown samples; quiet after the gap cannot prove their contents.
    expect(result.endSample).to.equal(22750 * 24);
    expect(result.status).to.equal('partial');
    expect(result.reason).to.equal('missing_audio');
    expect(result.gaps).to.deep.equal(partial.gaps);
    expect(result.sources.at(-1)?.endSample).to.equal(result.endSample);
    expect(partial.endSample).to.equal(24400 * 24);
    expect(partial.sources.at(-1)?.endSample).to.equal(24400 * 24);
  });

  it('retains quiet late speech after an earlier recording gap', () => {
    const { clip, pcm, speech } = fixture();
    speech(55700, 55900, 9);
    const partial = {
      ...clip,
      status: 'partial' as const,
      reason: 'missing_audio' as const,
      gaps: [{ startSample: 55000 * 24, endSample: 55200 * 24 }]
    };

    expect(settleVoiceClipTail(partial, pcm).endSample).to.equal(56050 * 24);
  });

  it('keeps unknown, conflicting, or insufficient quiet coverage unchanged', () => {
    const { clip, pcm } = fixture();

    for (const gaps of [[], [{ startSample: 55900 * 24, endSample: 56000 * 24 }]]) {
      const partial = {
        ...clip,
        status: 'partial' as const,
        reason: 'missing_audio' as const,
        gaps
      };

      expect(settleVoiceClipTail(partial, pcm)).to.equal(partial);
    }

    const conflicting = {
      ...clip,
      status: 'partial' as const,
      reason: 'conflicting_audio' as const,
      gaps: [{ startSample: 55000 * 24, endSample: 55200 * 24 }]
    };

    expect(settleVoiceClipTail(conflicting, pcm)).to.equal(conflicting);
  });

  it('never removes caption-core audio even when it is quiet', () => {
    const { clip, pcm } = fixture();

    expect(settleVoiceClipTail(clip, pcm).endSample).to.equal(55200 * 24);
  });

  it('ignores the observed decoder DC floor without changing the saved PCM', () => {
    const { clip, pcm, speech } = fixture();
    const view = new DataView(pcm.buffer);

    for (let sample = 0; sample < pcm.length / 2; sample++)
      view.setInt16(sample * 2, 23 + (sample % 2 ? 4 : -4), true);

    speech(54480, 55000);
    const original = pcm.slice();

    expect(settleVoiceClipTail(clip, pcm).status).to.equal('available');
    expect(settleVoiceClipTail(clip, pcm).endSample).to.equal(55200 * 24);
    expect(pcm).to.deep.equal(original);
  });

  it('retains speech more than 1.5 seconds beyond a coarse caption end', () => {
    const { clip, pcm, speech } = fixture(54050, 57600);
    speech(54480, 55000);
    speech(56300, 56800);

    expect(settleVoiceClipTail(clip, pcm).endSample).to.equal(56950 * 24);
  });

  it('rejects mismatched PCM and does not reinterpret legacy clips lacking the anchor', () => {
    const { clip, pcm } = fixture();

    expect(() => settleVoiceClipTail(clip, pcm.subarray(2))).to.throw('Invalid clip boundary input');

    const legacy = { ...clip, captionEndSample: undefined };

    expect(settleVoiceClipTail(legacy, pcm)).to.equal(legacy);
  });
});
