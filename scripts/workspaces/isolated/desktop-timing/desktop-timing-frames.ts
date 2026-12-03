interface FrameStage {
  count: number;
  lastMs: number;
  maxGapMs: number;
  gaps: { atMs: number; gapMs: number }[];
  timestampUs?: number;
  submittedMs?: number | null;
  restarts?: number;
  maxTimestampStepUs?: number;
}

interface MatchedFrame {
  atMs: number;
  drawCount: number;
  sampleCount: number;
  drawMs: number | null;
  timestampUs: number | null;
  submittedMs: number | null;
}

// Installed only in the synthetic HTTPS viewer. All times are relative to its physical wheel event.
export function installDesktopFrameChronology() {
  function createChronology(start: number, previousDraw?: number | null) {
    const elapsed = (time: number) => Math.round(time - start);
    const stage = (): FrameStage => ({ count: 0, lastMs: 0, maxGapMs: 0, gaps: [] });
    const submitted = stage(),
      drawn = stage(),
      sampled = stage();
    const matched: Record<string, MatchedFrame> = {};
    const firstColorChangeMs: Record<string, number> = {};
    let anchorMisses = 0;
    const advance = (track: FrameStage, time: number) => {
      const atMs = elapsed(time),
        gapMs = atMs - track.lastMs;
      track.count++;
      track.maxGapMs = Math.max(track.maxGapMs, gapMs);
      if (gapMs >= 100 && track.gaps.length < 8) track.gaps.push({ atMs, gapMs });
      track.lastMs = atMs;
    };
    return {
      submit(time: number, timestampUs: number) {
        advance(submitted, time);
        if (submitted.timestampUs !== undefined && Number.isFinite(submitted.timestampUs)) {
          const stepUs = timestampUs - submitted.timestampUs;
          if (stepUs <= 0) submitted.restarts = (submitted.restarts ?? 0) + 1;
          submitted.maxTimestampStepUs = Math.max(submitted.maxTimestampStepUs ?? 0, stepUs);
        }
        submitted.timestampUs = timestampUs;
      },
      draw(time: number, timestampUs: number, submittedAt?: number) {
        advance(drawn, time);
        drawn.timestampUs = timestampUs;
        drawn.submittedMs =
          submittedAt !== undefined && Number.isFinite(submittedAt) ? elapsed(submittedAt) : null;
      },
      sample(time: number) {
        advance(sampled, time);
      },
      missAnchor() {
        anchorMisses++;
      },
      colorChange(kind: string, time: number) {
        firstColorChangeMs[kind] ??= elapsed(time);
      },
      match(kind: string, time: number) {
        matched[kind] = {
          atMs: elapsed(time),
          drawCount: drawn.count,
          sampleCount: sampled.count,
          drawMs: drawn.count ? drawn.lastMs : null,
          timestampUs: drawn.timestampUs ?? null,
          submittedMs: drawn.submittedMs ?? null,
        };
      },
      report() {
        return {
          previousDrawAgeMs:
            previousDraw != null && Number.isFinite(previousDraw) ? Math.round(start - previousDraw) : null,
          submitted,
          drawn,
          sampled,
          anchorMisses,
          firstColorChangeMs,
          matched,
        };
      },
    };
  }
  window.gaiaCreateFrameChronology = createChronology;
  return createChronology;
}

// Only forward the fields used to correlate viewer gaps with stream closure or renewal.
export function playbackDiagnostic(sample: Record<string, unknown>) {
  const utc = (value: unknown): value is string =>
    typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value);
  if (
    Number.isSafeInteger(sample.videoRequest) &&
    typeof sample.event === 'string' &&
    ['start', 'headers', 'end', 'failed'].includes(sample.event) &&
    utc(sample.at)
  ) {
    return {
      videoRequest: sample.videoRequest,
      event: sample.event,
      at: sample.at,
      ...(Number.isInteger(sample.status) && { status: sample.status }),
      ...(typeof sample.reason === 'string' &&
        /^net::ERR_[A-Z0-9_]+$/.test(sample.reason) && { reason: sample.reason }),
    };
  }
  const video = sample.video;
  if (
    typeof sample.rate !== 'number' ||
    ![12, 30, 60].includes(sample.rate) ||
    !video ||
    typeof video !== 'object' ||
    !('gaps' in video && 'frames' in video && 'maxGapMs' in video && 'gapsOverOneSecond' in video) ||
    !Array.isArray(video.gaps) ||
    ![video.frames, video.maxGapMs, video.gapsOverOneSecond].every(Number.isSafeInteger)
  )
    return;
  const gaps = video.gaps
    .slice(0, 64)
    .filter((gap) => utc(gap?.resumedAt) && Number.isSafeInteger(gap.ms))
    .map(({ resumedAt, ms }) => ({ resumedAt, ms }));

  return {
    rate: sample.rate,
    frames: video.frames,
    maxGapMs: video.maxGapMs,
    gapsOverOneSecond: video.gapsOverOneSecond,
    gaps,
  };
}
