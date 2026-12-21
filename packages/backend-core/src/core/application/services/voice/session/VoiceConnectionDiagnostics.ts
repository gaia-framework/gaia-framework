import { createHash } from 'node:crypto';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import {
  recordConnectionLog, type LatencyLogger, type Fields, type LogLevel
} from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';

type Stage = 'voice.provider.rtc.sample' | 'voice.provider.rtc.state' | 'voice.provider.rtc.closed'
  | 'voice.provider.websocket.state' | 'voice.provider.error' | 'voice.worker.lease' | 'voice.connection.ready'
  | 'voice.connection.closing' | 'voice.connection.closed' | 'voice.connection.replaced'
  | 'voice.connection.recovery_failed';

export type VoiceConnectionObserver = (stage: Stage, fields: Fields) => void;
export type VoiceMetrics = Pick<MetricsService, 'incrementCounter' | 'recordHistogram' | 'isEnabled'>;

// Provider error codes can contain arbitrary text. Only emit known categories in connection traces.
export const voiceDiagnosticStages = [
  'offer', 'create', 'sideband', 'answer', 'provider_ready', 'receipt_synthesis', 'receipt_transcription', 'receipt_mismatch',
  'interaction_create', 'interaction_stream', 'interaction_resume', 'worker_audio', 'worker_control',
  'muse_handshake', 'muse_stream',
  'room_admission', 'room_connection', 'provider_startup', 'client_media_ready', 'media_recovery'
] as const;
const diagnosticStages = new Set<string>(voiceDiagnosticStages);
const closeReasons = new Set([
  'startup', 'duration_limit', 'end_call', 'connection_lost', 'service_restart', 'client_audio_timeout',
  'voice_memory_changed', 'voice_audio_overload', 'voice_startup_audio_overload', 'voice_invalid_provider_audio',
  'voice_persistence_failed', 'voice_persistence_overload', 'provider_closed', 'live_media_disconnected',
  'live_media_failed', 'live_startup_timeout', 'live_rtc_startup_failed', 'live_provider_rate_limited',
  'live_provider_quota_exhausted', 'live_provider_authentication_failed', 'live_provider_access_denied',
  'live_provider_configuration_invalid', 'voice_media_startup_failed', 'voice_media_readiness_timeout',
  'voice_media_transport_failed', 'voice_media_control_overload', 'voice_media_invalid_audio',
  'google_live_invalid_audio', 'google_live_audio_backlog',
  'meta_live_session', 'meta_live_unavailable', 'meta_live_timeout', 'meta_live_rejected', 'meta_live_disconnected',
  'meta_live_protocol', 'meta_live_congestion', 'meta_live_connection', 'meta_live_send', 'meta_live_delegation', 'meta_live_safety',
  'meta_live_transcription_failed', 'meta_live_reply_failed', 'meta_live_reply_incomplete',
  'google_live_invalid_session', 'google_live_timeout', 'google_live_invalid_event', 'google_live_disconnected', 'google_live_connection',
  'google_live_send', 'google_live_congestion', 'google_live_provider', 'google_live_transcript_limit',
  'voice_media_invalid_event', 'voice_media_startup_timeout', 'live_invalid_provider_event', 'live_configuration_mismatch'
]);

const statuses = new Set(['connected', 'disconnected', 'failed', 'closed', 'timeout', 'denied', 'error']);
const numeric = new Set([
  'packetsReceived', 'packetsLost', 'remotePacketsLost', 'jitterMs', 'remoteJitterMs', 'roundTripTimeMs',
  'timerLagMs', 'elapsedMs', 'leaseAgeMs', 'leaseRemainingMs', 'lastInputAgeMs', 'httpStatus'
]);
const flags = new Set([
  'available', 'recovered', 'samplePending', 'closeRequested', 'disconnected', 'fatal', 'recoverable',
  'finalizationComplete', 'usageComplete', 'epochUsageComplete', 'previousLeaseReleased'
]);

// Health logs have a narrower contract than debug request traces, which include operational IDs.
function connectionFields(input: Fields): Fields {
  const fields: Fields = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'number' && Number.isFinite(value) && numeric.has(key))
      fields[key] = value;
    else if (typeof value === 'boolean' && flags.has(key))
      fields[key] = value;
  }
  if (typeof input.wsCloseCode === 'number' && Number.isInteger(input.wsCloseCode)
    && input.wsCloseCode >= 1000 && input.wsCloseCode < 5000)
    fields.wsCloseCode = input.wsCloseCode;
  if (typeof input.reason === 'string')
    fields.reason = closeReasons.has(input.reason) ? input.reason : 'other';
  if (typeof input.providerStage === 'string' && diagnosticStages.has(input.providerStage))
    fields.providerStage = input.providerStage;
  if (typeof input.status === 'string' && statuses.has(input.status))
    fields.status = input.status;
  if (input.transport === 'websocket' || input.transport === 'webrtc')
    fields.transport = input.transport;
  return fields;
}

function severity(stage: Stage, fields: Fields): LogLevel {
  switch (stage) {
    case 'voice.provider.websocket.state':
      return fields.recovered || fields.closeRequested ? 'info' : 'warn';
    case 'voice.provider.rtc.state':
      if (fields.recovered) return 'info';
      return fields.status === 'connected' ? 'debug' : 'warn';
    case 'voice.provider.rtc.closed':
      return fields.closeRequested ? 'debug' : 'warn';
    case 'voice.provider.error':
    case 'voice.worker.lease':
      return 'warn';
    case 'voice.connection.recovery_failed':
      return 'error';
    case 'voice.connection.closed':
      if (!fields.finalizationComplete) return 'error';
      return fields.usageComplete ? 'info' : 'warn';
    case 'voice.connection.closing':
      return fields.disconnected ? 'warn' : 'debug';
    case 'voice.connection.replaced':
    case 'voice.connection.ready':
      return 'info';
    default:
      return 'debug';
  }
}

const packetCounters = ['packetsReceived', 'packetsLost', 'remotePacketsLost'] as const;
type PacketTotals = Partial<Record<typeof packetCounters[number], number>>;

/** RTP totals belong to one peer. Repeated samples must not re-count the same packets. */
function packetChanges(sample: Fields, previous: PacketTotals): PacketTotals {
  const changes: PacketTotals = {};
  // A late packet can lower cumulative loss without restarting the stream. Only a reset
  // of the received count justifies counting the current loss total from zero again.
  const received = sample.packetsReceived;
  const reset = typeof received === 'number' && Number.isSafeInteger(received) && received >= 0
    && received < (previous.packetsReceived ?? 0);
  for (const key of packetCounters) {
    if (reset) delete previous[key];
    const value = sample[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
      continue;

    const last = previous[key] ?? 0;
    changes[key] = Math.max(0, value - last);
    previous[key] = value;
  }
  return changes;
}

function recordMetrics(metrics: VoiceMetrics, stage: Stage, fields: Fields, changes: PacketTotals): void {
  if (stage === 'voice.provider.rtc.sample') {
    for (const key of packetCounters) {
      if (typeof changes[key] === 'number' && changes[key] > 0)
        metrics.incrementCounter('voice_rtc_packets_total', changes[key], { counter: key });
    }
    if (typeof fields.roundTripTimeMs === 'number')
      metrics.recordHistogram('voice_rtc_round_trip_ms', fields.roundTripTimeMs);
    if (typeof fields.jitterMs === 'number')
      metrics.recordHistogram('voice_rtc_jitter_ms', fields.jitterMs, { receiver: 'worker' });
    if (typeof fields.remoteJitterMs === 'number')
      metrics.recordHistogram('voice_rtc_jitter_ms', fields.remoteJitterMs, { receiver: 'provider' });
    if (typeof fields.timerLagMs === 'number')
      metrics.recordHistogram('voice_worker_timer_lag_ms', fields.timerLagMs);
    return;
  }

  // Keep identifiers, free text and peer statistics out of metric dimensions.
  metrics.incrementCounter('voice_connection_events_total', 1, {
    stage, recovered: fields.recovered === true,
    ...(typeof fields.status === 'string' ? { status: fields.status } : {}),
    ...(typeof fields.usageComplete === 'boolean' ? { usageComplete: fields.usageComplete } : {}),
    ...(typeof fields.disconnected === 'boolean' ? { disconnected: fields.disconnected } : {})
  });
  if (stage === 'voice.connection.ready' && typeof fields.elapsedMs === 'number')
    metrics.recordHistogram('voice_connection_ready_ms', fields.elapsedMs, { recovered: fields.recovered === true });
  if (stage === 'voice.provider.rtc.state' && fields.recovered && typeof fields.elapsedMs === 'number')
    metrics.recordHistogram('voice_rtc_recovery_ms', fields.elapsedMs);
}

/** One observer per connection. Retain only the latest numeric sample for failure reports. */
export function voiceConnectionObserver(
  logger: LatencyLogger | undefined,
  session: { sessionId: string; epoch: number } | undefined,
  metrics?: VoiceMetrics
): VoiceConnectionObserver | undefined {
  if (!session || (!logger && !metrics))
    return;

  const { epoch, sessionId } = session;
  const totals: PacketTotals = {};
  let last: Fields | undefined;
  let sampledAt = 0;
  let sessionHash: string | undefined;
  return (stage, input) => {
    try {
      const fields = connectionFields(input);
      const changes = stage === 'voice.provider.rtc.sample' ? packetChanges(fields, totals) : {};
      if (stage === 'voice.provider.rtc.sample' && fields.available) {
        sampledAt = performance.now();
        last = {
          packetsReceived: fields.packetsReceived, packetsLost: fields.packetsLost,
          remotePacketsLost: fields.remotePacketsLost, jitterMs: fields.jitterMs,
          remoteJitterMs: fields.remoteJitterMs, roundTripTimeMs: fields.roundTripTimeMs,
          timerLagMs: fields.timerLagMs
        };
      }

      if (metrics) {
        try {
          recordMetrics(metrics, stage, fields, changes);
        } catch { /* Export failures must not interrupt calls or local logging. */ }
      }
      if (!logger) return;

      const level = severity(stage, fields);
      sessionHash ??= createHash('sha256').update(sessionId).digest('hex');
      const snapshot = last && level === 'warn' ? { ...last, sampleAgeMs: performance.now() - sampledAt } : {};
      recordConnectionLog(logger, level, stage, { ...snapshot, ...fields, sessionHash, epoch });
    } catch { /* A diagnostic must never change the outcome of a call. */ }
  };
}
