import { expect } from 'chai';
import { voiceClipBoundaryKey, voiceClipCoverage } from './VoiceClipCoverage.js';
import type { VoiceTranscriptEntry } from '../../models/voice/VoiceSession.js';
import type { VoiceAudioSource } from '../../models/voice/VoiceMessageClip.js';

const entry: VoiceTranscriptEntry = {
  id: 'entry',
  messageId: 'message',
  sessionId: 'session',
  epoch: 2,
  speaker: 'assistant',
  index: 1,
  revision: 3,
  text: 'Acknowledgment',
  startMs: 1000,
  endMs: 1200,
  partial: false
};

function source(id: string, start: number, end: number): VoiceAudioSource {
  return {
    id,
    segmentId: id,
    sessionId: 'session',
    epoch: 2,
    startSample: start * 24,
    endSample: end * 24,
    offsetSamples: 0,
    digest: id,
    status: 'available'
  };
}

describe('Voice message coverage', () => {
  it('uses exact PCM reply boundaries without masking missing speech or including neighboring audio', () => {
    const bounds = { exactReplyBounds: true, observeTrailingWindow: true };
    const clip = voiceClipCoverage(entry, [source('a', 950, 1200), source('b', 1400, 1600)], [], bounds);
    expect(clip.status).to.equal('available');
    expect(clip.startSample).to.equal(1000 * 24);
    expect(clip.endSample).to.equal(1200 * 24);

    const interrupted = voiceClipCoverage(entry, [source('a', 1000, 1100)], [], bounds);
    expect(interrupted.status).to.equal('partial');
    expect(interrupted.gaps).to.deep.equal([{ startSample: 1100 * 24, endSample: 1200 * 24 }]);
  });

  it('fences final readiness against neighboring caption revisions and boundaries', () => {
    const next = { ...entry, id: 'next', startMs: 1800, endMs: 2100 };
    const before = { ...entry, id: 'before', startMs: 700, endMs: 900 };
    const key = voiceClipBoundaryKey(entry, [next, before]);
    expect(voiceClipBoundaryKey(entry, [before, next])).to.equal(key);
    expect(voiceClipBoundaryKey(entry, [before, { ...next, revision: next.revision + 1 }])).not.to.equal(key);
    expect(voiceClipBoundaryKey(entry, [before, { ...next, startMs: 1700 }])).not.to.equal(key);
    expect(voiceClipBoundaryKey(entry, [before])).not.to.equal(key);
  });

  it('ignores captions that cannot change this clip boundary', () => {
    const unrelated = [entry, { ...entry, id: 'user', speaker: 'user' as const },
      { ...entry, id: 'foreign', sessionId: 'another-session' },
      { ...entry, id: 'epoch', epoch: 3 },
      { ...entry, id: 'earlier', startMs: 100, endMs: 800 },
      { ...entry, id: 'later', startMs: 5000, endMs: 6000 }];
    expect(voiceClipBoundaryKey(entry, unrelated)).to.equal('[]');
  });

  it('keeps an active clip partial until its existing trailing observation window is covered', () => {
    const early = [source('early', 1000, 2800)];
    const pending = voiceClipCoverage(entry, early, [], { observeTrailingWindow: true });

    expect(pending.status).to.equal('partial');
    expect(pending.endSample).to.equal(4200 * 24);
    expect(pending.gaps).to.deep.equal([{ startSample: 2800 * 24, endSample: 4200 * 24 }]);

    const complete = voiceClipCoverage(entry, [...early, source('late', 2800, 4200)], [], { observeTrailingWindow: true });

    expect(complete.status).to.equal('available');
    expect(complete.endSample).to.equal(pending.endSample);
    expect(voiceClipCoverage(entry, early).endSample).to.equal(2800 * 24, 'Closed archives use recorded coverage');
  });

  it('preserves an observed trailing gap and later audio after End Call', () => {
    const audio = [source('first', 1000, 1600), source('after-gap', 1800, 4200)];

    for (const observeTrailingWindow of [true, false]) {
      const result = voiceClipCoverage(entry, audio, [], { observeTrailingWindow });

      expect(result.status).to.equal('partial');
      expect(result.endSample).to.equal(4200 * 24);
      expect(result.gaps).to.deep.equal([{ startSample: 1600 * 24, endSample: 1800 * 24 }]);
      expect(result.sources.at(-1)?.sourceId).to.equal('after-gap');
    }
  });

  it('ends active trailing observation at the next assistant caption', () => {
    const result = voiceClipCoverage(entry, [source('early', 1000, 1800)],
      [
        {
          ...entry,
          id: 'next',
          startMs: 1800,
          endMs: 2000
        }
      ], { observeTrailingWindow: true });

    expect(result.status).to.equal('available');
    expect(result.endSample).to.equal(1800 * 24);
  });

  it('pads a short acknowledgment across adjacent 200 ms source chunks', () => {
    const result = voiceClipCoverage(entry, [source('a', 800, 1000), source('b', 1000, 1200), source('c', 1200, 1400)]);

    expect(result.startSample).to.equal(850 * 24);
    expect(result.endSample).to.equal(1400 * 24);
    expect(result.status).to.equal('available');
    expect(result.sources).to.have.length(3);
  });

  it('retains the observed short-reply tail beyond coarse transcript end timing', () => {
    const reply = { ...entry, startMs: 54200, endMs: 54600 };
    const audio = [source('a', 54000, 54400), source('b', 54400, 54800), source('c', 54800, 55200), source('d', 55200, 55600)];
    const result = voiceClipCoverage(reply, audio);

    expect(result.endSample).to.equal(55600 * 24);
    expect(result.status).to.equal('available');

    const next = {
      ...reply,
      id: 'next',
      startMs: 54900,
      endMs: 55600
    };

    expect(voiceClipCoverage(reply, audio, [next]).endSample).to.equal(54900 * 24);
  });

  it('clips across sources and constrains padding by adjacent assistant captions', () => {
    const result = voiceClipCoverage(entry, [source('a', 800, 1100), source('b', 1100, 1400)],
      [
        {
          ...entry,
          id: 'before',
          startMs: 800,
          endMs: 950
        },
        {
          ...entry,
          id: 'after',
          startMs: 1250,
          endMs: 1500
        }
      ]);

    expect(result.status).to.equal('available');
    expect(result.startSample).to.equal(950 * 24);
    expect(result.endSample).to.equal(1250 * 24);
    expect(result.sources).to.have.length(2);
    expect(result.sources[0].offsetSamples).to.equal(150 * 24);
  });

  it('never invents coverage for gaps or a previous provider epoch', () => {
    const result = voiceClipCoverage(entry, [source('a', 1000, 1050), source('b', 1150, 1200), { ...source('old', 1000, 1200), epoch: 1 }]);

    expect(result.status).to.equal('partial');
    expect(result.gaps).to.deep.equal([{ startSample: 1050 * 24, endSample: 1150 * 24 }]);
    expect(voiceClipCoverage(entry, []).status).to.equal('unavailable');
  });

  it('does not let a containing source hide a conflicting overlap', () => {
    const result = voiceClipCoverage(entry, [source('a', 1000, 1200), { ...source('b', 1050, 1100), status: 'conflicting' }]);

    expect(result.status).to.equal('partial');
    expect(result.reason).to.equal('conflicting_audio');
    expect(result.gaps).to.deep.equal([{ startSample: 1050 * 24, endSample: 1100 * 24 }]);
  });
});
