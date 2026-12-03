import assert from 'node:assert/strict';

export interface AudioObservation { providerSessionId?: string }
export interface AudioEpoch { sessionId: string; epoch: number; providerSessionId?: string; admitted?: boolean }
export interface AudioStartupBinding extends AudioEpoch { provenance: string; admitted: boolean }
export interface AudioSampleRange { startSample: number; endSample: number }
export interface AudioClip extends AudioSampleRange { sources: readonly AudioSampleRange[] }
export interface AudioObservationGroup<O> {
  sessionId: string;
  epoch: number;
  admission: 'not_admitted' | 'persisted';
  observations: O[];
}


/** Never compare reflected samples against a different call or reconnect epoch. */
export function associateAudioObservations<O extends AudioObservation>(observations: readonly O[], epochs: readonly AudioEpoch[], bindings: readonly AudioStartupBinding[] = []): AudioObservationGroup<O>[] {
  assert(observations.length > 0, 'Provider coverage observations are required');
  const groups = new Map<string, AudioObservationGroup<O>>();
  for (const observation of observations) {
    let matches = observation.providerSessionId
      ? epochs.filter(epoch => epoch.providerSessionId === observation.providerSessionId)
      : observations.length === 1 && epochs.length === 1 ? epochs : [];
    if (matches.length === 0 && observation.providerSessionId) {
      const startup = bindings.filter(binding => binding.providerSessionId === observation.providerSessionId);
      assert.equal(startup.length, 1, 'Unmapped audio requires an explicit worker startup identity');
      const binding = startup[0];
      assert.equal(binding.provenance, 'worker provider-ready identity before application admission');
      assert.equal(binding.admitted, false, 'An admitted provider must have a persisted epoch');
      assert(typeof binding.sessionId === 'string' && binding.sessionId.length > 0
        && Number.isSafeInteger(binding.epoch) && binding.epoch > 0);
      assert(!epochs.some(epoch => epoch.sessionId === binding.sessionId && epoch.epoch === binding.epoch),
        'Startup identity must not collide with a different saved provider');
      matches = [binding];
    }
    assert.equal(matches.length, 1, 'Provider observation must identify one saved session epoch');
    const { sessionId, epoch } = matches[0];
    const key = `${sessionId}:${epoch}`;
    const group: AudioObservationGroup<O> = groups.get(key) ?? { sessionId, epoch, admission: matches[0].admitted === false ? 'not_admitted' : 'persisted', observations: [] };
    group.observations.push(observation); groups.set(key, group);
  }
  return [...groups.values()];
}

/** Final sample coverage, independent of packet arrival order and ordinary pauses. */
export function uncoveredAudioRanges(startSample: number, endSample: number, ranges: readonly AudioSampleRange[]): AudioSampleRange[] {
  assert(Number.isSafeInteger(startSample) && Number.isSafeInteger(endSample) && endSample > startSample);
  const ordered = ranges.map(range => {
    assert(Number.isSafeInteger(range.startSample) && Number.isSafeInteger(range.endSample)
      && range.endSample > range.startSample);
    return range;
  }).sort((left, right) => left.startSample - right.startSample);
  let cursor = startSample;
  const gaps = [];
  for (const range of ordered) {
    if (range.endSample <= cursor || range.startSample >= endSample) continue;
    if (range.startSample > cursor) gaps.push({ startSample: cursor, endSample: range.startSample });
    cursor = Math.max(cursor, Math.min(endSample, range.endSample));
  }
  if (cursor < endSample) gaps.push({ startSample: cursor, endSample });
  return gaps;
}

/** A missing reflection is different from a frame received but lost inside GAIA. */
export function assessClipAudioGaps(clip: AudioClip, receivedRanges?: readonly AudioSampleRange[]) {
  const gaps = uncoveredAudioRanges(clip.startSample, clip.endSample, clip.sources);
  return gaps.map(gap => {
    const samples = gap.endSample - gap.startSample;
    const absentFromReflection = receivedRanges === undefined ? undefined
      : uncoveredAudioRanges(gap.startSample, gap.endSample, receivedRanges)
        .reduce((sum, range) => sum + range.endSample - range.startSample, 0);
    return { ...gap, durationMs: samples / 24,
      missingReceivedSamples: absentFromReflection === undefined ? null : samples - absentFromReflection,
      attribution: absentFromReflection === undefined ? 'unobserved'
        : absentFromReflection === samples ? 'absent_from_provider_reflection' : 'received_but_missing_from_clip' };
  });
}
