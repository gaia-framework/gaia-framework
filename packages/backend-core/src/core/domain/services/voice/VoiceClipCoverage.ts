import type { VoiceAudioRange, VoiceAudioSource, VoiceMessageClip } from '../../models/voice/VoiceMessageClip.js';
import type { VoiceTranscriptEntry } from '../../models/voice/VoiceSession.js';

export const VOICE_CLIP_LEADING_SAMPLES = 3600;
// Search recorded PCM for a quiet ending, rather than treating a coarse caption
// timestamp plus fixed padding as a word boundary. Neighbors and coverage fence this window.
export const VOICE_CLIP_TRAILING_SAMPLES = 72000;

/** Neighbor revisions can change a clip boundary even when its own caption is unchanged. */
export function voiceClipBoundaryKey(entry: VoiceTranscriptEntry, neighbors: VoiceTranscriptEntry[]): string {
  return JSON.stringify(neighbors.filter(other => other.sessionId === entry.sessionId && other.epoch === entry.epoch
    && other.speaker === 'assistant' && other.id !== entry.id
    && other.endMs * 24 >= entry.startMs * 24 - VOICE_CLIP_LEADING_SAMPLES
    && other.startMs * 24 <= entry.endMs * 24 + VOICE_CLIP_TRAILING_SAMPLES)
    .map(other => [other.id, other.revision, other.startMs, other.endMs])
    .sort((left, right) => String(left[0]).localeCompare(String(right[0]))));
}

function coverageStatus(slices: VoiceMessageClip['sources'], gaps: VoiceAudioRange[]) {
  if (!slices.length) return 'unavailable';
  if (gaps.length) return 'partial';
  return 'available';
}

/** Provider samples only. Arrival times, RTP clocks and playback estimates cannot establish coverage. */
export function voiceClipCoverage(
  entry: VoiceTranscriptEntry,
  sources: VoiceAudioSource[],
  neighbors: VoiceTranscriptEntry[] = [],
  options: { observeTrailingWindow?: boolean; recordedEndSample?: number; exactReplyBounds?: boolean } = {}
):
  Pick<VoiceMessageClip, 'startSample' | 'endSample' | 'captionEndSample' | 'sources' | 'gaps' | 'status' | 'reason'> {
  const start = Math.round(entry.startMs * 24);
  const end = Math.round(entry.endMs * 24);

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start)
    throw new Error('Invalid voice caption range');

  const ordered = sources.filter(source => source.sessionId === entry.sessionId && source.epoch === entry.epoch)
    .sort((a, b) => a.startSample - b.startSample || a.id.localeCompare(b.id));
  const before = neighbors.filter(other => other.epoch === entry.epoch && other.speaker === 'assistant'
    && other.id !== entry.id
    && other.endMs <= entry.startMs);
  const after = neighbors.filter(other => other.epoch === entry.epoch && other.speaker === 'assistant'
    && other.id !== entry.id
    && other.startMs >= entry.endMs);
  const previousEnd = Math.max(0, ...before.map(other => Math.round(other.endMs * 24)));
  const nextStart = Math.min(Infinity, ...after.map(other => Math.round(other.startMs * 24)));
  // Provider deltas often end exactly on a 200 ms source boundary. Follow contiguous
  // coverage across adjacent chunks instead of accidentally removing all boundary padding.
  // A provider with explicit response boundaries timestamps the actual PCM.
  // Look for missing samples inside that reply, never in the next reply.
  const paddedStart = options.exactReplyBounds ? start : extendBoundary(ordered, start, Math.max(start - VOICE_CLIP_LEADING_SAMPLES, previousEnd));
  const trailingEnd = options.exactReplyBounds ? end : Math.min(end + VOICE_CLIP_TRAILING_SAMPLES, nextStart);
  // During a call, absent trailing samples are still pending evidence. Finalizing
  // against only the first received chunks can permanently truncate the last words.
  // End Call may stop waiting for future samples, but never erase an observed
  // gap or discard later received words merely to label the clip available.
  const recordedEnd = Math.max(end, options.recordedEndSample ?? 0, ...ordered.map(source => source.endSample));
  const paddedEnd = options.observeTrailingWindow ? trailingEnd : Math.min(trailingEnd, recordedEnd);
  const slices: VoiceMessageClip['sources'] = [];
  const gaps: VoiceAudioRange[] = [];
  let conflicting = false;
  const points = [...new Set([paddedStart, paddedEnd, ...ordered.flatMap(source => [source.startSample, source.endSample])])]
    .filter(point => point >= paddedStart && point <= paddedEnd).sort((a, b) => a - b);

  for (let index = 0; index < points.length - 1; index++) {
    const from = points[index];
    const to = points[index + 1];
    const active = ordered.filter(source => source.startSample <= from && source.endSample >= to);
    const conflict = active.some(source => source.status === 'conflicting')
      || new Set(active.map(source => source.digest)).size > 1;
    const source = active[0];

    if (!source || conflict) {
      conflicting ||= conflict;
      const previous = gaps.at(-1);

      if (previous?.endSample === from)
        previous.endSample = to;
      else
        gaps.push({ startSample: from, endSample: to });
    } else
      slices.push({
        sourceId: source.id,
        segmentId: source.segmentId,
        startSample: from,
        endSample: to,
        offsetSamples: source.offsetSamples + from - source.startSample
      });
  }

  const status = coverageStatus(slices, gaps);

  return {
    startSample: paddedStart,
    endSample: paddedEnd,
    captionEndSample: end,
    sources: slices,
    gaps,
    status,
    ...(status === 'available' ? {} : { reason: conflicting ? 'conflicting_audio' as const : 'missing_audio' as const })
  };
}

function extendBoundary(sources: VoiceAudioSource[], from: number, target: number): number {
  const left = Math.min(from, target);
  const right = Math.max(from, target);
  const points = [...new Set([from, target, ...sources.flatMap(source => [source.startSample, source.endSample])])]
    .filter(point => point >= left && point <= right).sort((a, b) => target < from ? b - a : a - b);
  let boundary = from;

  for (const next of points.slice(1)) {
    const active = sources.filter(source => source.startSample <= Math.min(boundary, next)
      && source.endSample >= Math.max(boundary, next));

    if (!active.length || active.some(source => source.status !== 'available')
      || new Set(active.map(source => source.digest)).size > 1)
      break;

    boundary = next;
  }

  return boundary;
}
