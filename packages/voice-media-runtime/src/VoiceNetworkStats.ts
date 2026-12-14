/** Cumulative audio counters and jitter, plus RTT for the selected audio path. */
export interface VoiceNetworkStats {
  packetsReceived?: number;
  packetsLost?: number;
  jitterMs?: number;
  roundTripTimeMs?: number;
  remotePacketsLost?: number;
  remoteJitterMs?: number;
}

type StatsRow = Record<string, unknown>;

function selectedRoundTripTime(paths: Map<string, StatsRow>, transportId: unknown): unknown {
  if (typeof transportId !== 'string')
    return;

  const transport = paths.get(transportId);

  if (transport?.type !== 'transport' || typeof transport.selectedCandidatePairId !== 'string')
    return;

  const pair = paths.get(transport.selectedCandidatePairId);

  if (pair?.type === 'candidate-pair' && (pair.transportId === undefined || pair.transportId === transportId))
    return pair.currentRoundTripTime;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isDuration(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && Number.isFinite(value * 1000);
}

/** Never forward the report itself. It can contain addresses, candidate IDs and audio levels. */
export function voiceNetworkStats(report: RTCStatsReport): VoiceNetworkStats | undefined {
  const paths = new Map<string, StatsRow>();
  const audio = new Map<string, StatsRow>();

  report.forEach((row: StatsRow, key) => {
    if (row?.type === 'transport' || row?.type === 'candidate-pair')
      paths.set(key, row);
    else if ((row?.kind ?? row?.mediaType) === 'audio' && typeof row.type === 'string')
      audio.set(row.type, row);
  });

  // One audio track per direction. Remote inbound describes the provider receiving our audio.
  const inbound = audio.get('inbound-rtp');
  const remote = audio.get('remote-inbound-rtp');
  const transport = inbound?.transportId ?? audio.get('outbound-rtp')?.transportId ?? remote?.transportId;
  const rtt = selectedRoundTripTime(paths, transport);
  const result: VoiceNetworkStats = {};

  if (isCount(inbound?.packetsReceived)) result.packetsReceived = inbound.packetsReceived;
  if (isCount(inbound?.packetsLost)) result.packetsLost = inbound.packetsLost;
  if (isDuration(inbound?.jitter)) result.jitterMs = inbound.jitter * 1000;
  if (isCount(remote?.packetsLost)) result.remotePacketsLost = remote.packetsLost;
  if (isDuration(remote?.jitter)) result.remoteJitterMs = remote.jitter * 1000;
  if (isDuration(rtt)) result.roundTripTimeMs = rtt * 1000;

  return Object.keys(result).length ? result : undefined;
}
