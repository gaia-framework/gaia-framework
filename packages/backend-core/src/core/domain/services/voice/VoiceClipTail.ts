import type { VoiceMessageClip } from '../../models/voice/VoiceMessageClip.js';

const QUIET_SAMPLES = 3600; // 150 ms of actual, continuously covered PCM.
const MINIMUM_TAIL_SAMPLES = 14400; // Retain low-level decays even after a quiet boundary is detected.
const FRAME_SAMPLES = 240; // 10 ms; retain the entire frame containing activity.
const QUIET_RMS = 8; // -72 dBFS after removing frame DC for analysis only.
const QUIET_PEAK = 64; // Short transients also count as activity, regardless of RMS.

/** Acoustic evidence refines optional padding only; it cannot establish semantic word boundaries. */
export function settleVoiceClipTail(clip: VoiceMessageClip, pcm: Uint8Array): VoiceMessageClip {
  const anchor = clip.captionEndSample;

  if (anchor === undefined || !['available', 'partial'].includes(clip.status))
    return clip;
  if (clip.status === 'partial' && (clip.reason !== 'missing_audio' || !clip.gaps.length))
    return clip;

  const samples = pcm.byteLength / 2;

  if (!Number.isSafeInteger(samples) || samples !== clip.endSample - clip.startSample
    || anchor < clip.startSample || anchor > clip.endSample)
    throw new Error('Invalid clip boundary input');

  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  // Unknown samples cannot prove quiet. Keep every gap and inspect only the continuously
  // covered suffix after the final gap; partial status and the original archive remain intact.
  const boundary = clip.status === 'partial'
    ? Math.max(anchor, coveredSuffixStart(clip), ...clip.gaps.map(gap => gap.endSample)) : anchor;
  let lastActivity = boundary - clip.startSample;

  // Scan the whole available lookahead: a pause inside a word/phrase is not an ending.
  for (let from = lastActivity; from < samples; from += FRAME_SAMPLES) {
    const end = Math.min(samples, from + FRAME_SAMPLES);
    let total = 0;

    for (let sample = from; sample < end; sample++)
      total += view.getInt16(sample * 2, true);

    const mean = total / (end - from);
    let energy = 0;
    let peak = 0;

    for (let sample = from; sample < end; sample++) {
      const value = view.getInt16(sample * 2, true) - mean;
      energy += value * value;
      peak = Math.max(peak, Math.abs(value));
    }

    if (energy / (end - from) > QUIET_RMS * QUIET_RMS || peak > QUIET_PEAK)
      lastActivity = end;
  }
  if (samples - lastActivity < QUIET_SAMPLES) {
    // Keep the entire covered range when optional padding cannot be shortened.
    // Availability describes sample coverage, not certainty about a phonetic ending.
    // Re-extracting unchanged PCM cannot resolve a coarse transcript boundary.
    return clip;
  }

  const endSample = Math.min(clip.endSample, Math.max(anchor + MINIMUM_TAIL_SAMPLES, clip.startSample + lastActivity + QUIET_SAMPLES));

  return {
    ...clip,
    endSample,
    sources: clip.sources.filter(source => source.startSample < endSample)
      .map(source => ({ ...source, endSample: Math.min(source.endSample, endSample) }))
  };
}

function coveredSuffixStart(clip: VoiceMessageClip): number {
  let cursor = clip.endSample;

  for (const source of [...clip.sources].sort((a, b) => b.endSample - a.endSample)) {
    if (source.endSample < cursor)
      break;

    cursor = Math.min(cursor, source.startSample);
  }

  return cursor;
}
