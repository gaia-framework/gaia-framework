import { describe, expect, it } from 'vitest';
import { TranscriptionInputLevel, transcriptionFailureMessage } from './TranscriptionInputLevel';

describe('local transcription signal diagnostics', () => {
  const failure = (input: TranscriptionInputLevel, text = false, code = 'speech_finalization_timeout') => transcriptionFailureMessage(code, 'Original provider error', input, text);
  it('distinguishes missing chunks, digital silence and nonzero audio without claiming hardware mute', () => {
    const input = new TranscriptionInputLevel();
    expect(failure(input)).toContain('No audio reached');
    input.observe(new Uint8Array(4800));
    expect(input.samples).toBe(2400); expect(input.level).toBe(0);
    expect(failure(input)).toContain('No audio signal');
    input.observe(new Uint8Array([1, 0]));
    expect(input.hasSignal).toBe(true);
    expect(failure(input)).toContain('Audio was sent');
    input.observe(new Uint8Array(4800));
    expect(input.hasSignal).toBe(true);
  });
  it('measures PCM subviews without mutating or retaining audio', () => {
    const input = new TranscriptionInputLevel();
    const pcm = new Uint8Array([0, 0, 255, 127, 0, 128, 0, 0]); const original = pcm.slice();
    input.observe(pcm.subarray(2, 6));
    expect(input.level).toBe(100); expect(input.samples).toBe(2);
    expect(pcm).toEqual(original);
    expect(Object.keys(input).sort()).toEqual(['hasSignal', 'level', 'samples']);
  });
  it('never masks partial speech, network, access, quota or other provider errors', () => {
    const input = new TranscriptionInputLevel(); input.observe(new Uint8Array(4800));
    expect(failure(input, true)).toBe('Original provider error');
    for (const code of ['speech_provider_unavailable', 'speech_authentication_failed', 'speech_rate_limit', 'speech_finalization_failed']) {
      expect(failure(input, false, code)).toBe('Original provider error');
    }
  });
});
