import { ConfigService } from '@gaia-framework/config';
import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { MetricAttributes, MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { injectable, inject } from 'inversify';
import { metrics } from '@opentelemetry/api';
import {
  Counter as OtelCounter,
  Histogram as OtelHistogram,
  ObservableGauge as OtelObservableGauge,
  ObservableResult,
  UpDownCounter as OtelUpDownCounter,
} from '@opentelemetry/api';
import CoreTypes from '../../di/types.js';

interface MetricDefinition {
  description: string;
  unit?: string;
}

interface GaugeValueEntry {
  attributes: MetricAttributes;
  value: number;
  expiresAt?: number;
}

const SECONDS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
const MILLISECONDS = SECONDS.map(seconds => Math.round(seconds * 1000));
const TOKENS = [128, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 128000, 256000, 512000, 1000000, 2000000];
const BYTES = [128, 512, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864, 268435456, 1073741824];
const QUEUE_GAUGES = new Set(['run_queue_depth', 'run_active_count', 'run_oldest_queued_age_ms']);

function histogramBoundaries(name: string, unit?: string): number[] | undefined {
  if (name === 'run_context_utilization_percent') return [10, 25, 50, 75, 80, 90, 95, 100, 110, 125, 150, 200];
  if (name === 'gaia.agent_teams.parallelism') return [1, 1.25, 1.5, 1.75, 2, 3, 4, 6, 8, 12, 16, 32, 64];
  if (name === 'run_context_input_tokens') return TOKENS;
  if (name === 'gaia.agent_teams.phase.duration' || name === 'gaia.subagents.admission_to_dispatch')
    return [...SECONDS, 21_600, 86_400, 604_800];
  if (name === 'run_approval_wait_ms') return [...MILLISECONDS, 21_600_000, 86_400_000, 604_800_000];
  if (unit === 'ms' || name.endsWith('_ms')) return MILLISECONDS;
  if (unit === 's' || name === 'gaia.subagents.execution_duration') return SECONDS;
  if (unit === 'By' || name.endsWith('_bytes')) return BYTES;
  return undefined;
}

const VOICE_METRIC_DEFINITIONS: Record<string, MetricDefinition> = {
  voice_connection_events_total: { description: 'Voice connection lifecycle events and recovery outcomes' },
  voice_connection_ready_ms: { description: 'Time to reach voice readiness for each connection', unit: 'ms' },
  voice_rtc_packets_total: { description: 'Audio packets received or reported lost by the provider peer' },
  voice_rtc_round_trip_ms: { description: 'Provider WebRTC round trip time', unit: 'ms' },
  voice_rtc_jitter_ms: { description: 'Audio jitter at each end of the provider connection', unit: 'ms' },
  voice_rtc_recovery_ms: { description: 'Duration of transient provider WebRTC disconnections', unit: 'ms' },
  voice_worker_timer_lag_ms: { description: 'Delay of the voice media worker sampling timer', unit: 'ms' },
};

const IDENTITY_METRIC_DEFINITIONS: Record<string, MetricDefinition> = {
  adaptive_identity_context_duration_ms: { description: 'Time to resolve identity context for a Run or voice session', unit: 'ms' },
  adaptive_identity_scope_blocked_total: { description: 'Project-only retrievals blocked by the identity scope check' },
  adaptive_identity_revoked_reads_total: { description: 'Identity reads rejected after evidence or permissions changed' },
  adaptive_identity_model_requests_total: { description: 'Reflection requests sent to a model adapter' },
  adaptive_identity_model_tokens_total: { description: 'Reflection model tokens by reported usage category' },
  adaptive_identity_model_reported_cost_micro_units_total: { description: 'Sum of reflection cost in reported micro-units' },
  adaptive_identity_model_usage_reports_total: { description: 'Reflection usage reports by token and cost availability' },
  adaptive_identity_reflection_unsupported_total: { description: 'Reflection proposals rejected for unsupported evidence' },
};

const RUN_METRIC_DEFINITIONS: Record<string, MetricDefinition> = {
  'gaia.agent_teams.sample_time': { description: 'UTC timestamp of the last successful team collection', unit: 's' },
  'gaia.agent_teams.active': { description: 'Open and sealed teams in the shared store' },
  'gaia.agent_teams.unobserved': { description: 'Open teams without lifecycle clocks' },
  'gaia.agent_teams.workers': { description: 'Live team workers by run state' },
  'gaia.agent_teams.backlog': { description: 'Unresolved team work by phase' },
  'gaia.agent_teams.age_known': { description: 'Whether every timestamp is known for this phase', unit: '1' },
  'gaia.agent_teams.oldest': { description: 'Age of the oldest item in this phase', unit: 's' },
  'gaia.agent_teams.completed': { description: 'Teams closed by terminal outcome', unit: '1' },
  'gaia.agent_teams.parallelism': { description: 'Mean concurrent admissions from first admission through last completion, including waits', unit: '1' },
  'gaia.agent_teams.messages': { description: 'Peer notes by observed lifecycle event', unit: '1' },
  'gaia.agent_teams.empty_inboxes': { description: 'New inbox requests returning no messages', unit: '1' },
  'gaia.agent_teams.sample_failures': { description: 'Team health collection failures', unit: '1' },
  'gaia.agent_teams.requests': { description: 'Ledger requests at team close', unit: '1' },
  'gaia.agent_teams.missing_tokens': { description: 'Requests without both token counts at team close', unit: '1' },
  'gaia.agent_teams.unpriced': { description: 'Requests without reported or estimated costs at team close', unit: '1' },
  'gaia.agent_teams.cost_microunits': { description: 'Ledger amounts at team close by pricing source', unit: '1' },
  'gaia.agent_teams.tokens': { description: 'Known tokens at team close', unit: '1' },
  'gaia.agent_teams.usage_omitted': { description: 'Team closure usage snapshots omitted by limit or error', unit: '1' },
  'gaia.subagents.dispatch_attempts': { description: 'Worker leases claimed for dispatch', unit: '1' },
  'gaia.subagents.dispatch_failures': { description: 'Worker dispatch failures by retry disposition', unit: '1' },
  'gaia.subagents.parent_wakeup': { description: 'Known wait readiness to parent execution readiness check, including scheduler delay', unit: 's' },
  'gaia.agent_teams.commands': { description: 'Newly committed team commands', unit: '1' },
  'gaia.agent_teams.command.duration': { description: 'Time executing a committed team command after validation', unit: 's' },
  'gaia.agent_teams.decisions': { description: 'Committed team review decisions', unit: '1' },
  'gaia.agent_teams.rejected': { description: 'Team command requests rejected by validation, policy or state checks', unit: '1' },
  'gaia.agent_teams.reconciled': { description: 'Team boards reconciled during recovery', unit: '1' },
  'gaia.agent_teams.notification_failures': { description: 'Failed team update notifications', unit: '1' },
  'gaia.agent_teams.phase.duration': { description: 'Elapsed time between observed team lifecycle events', unit: 's' },
  'gaia.agent_teams.retries': { description: 'Additional admitted attempts for team tasks', unit: '1' },
  'gaia.subagents.admission_to_dispatch': { description: 'Delay from subagent admission to dispatch', unit: 's' },
  'gaia.subagents.wait_skipped': { description: 'Parent waits skipped during subagent recovery', unit: '1' },
  'gaia.subagents.resume_failures': { description: 'Failed attempts to resume a waiting parent Run', unit: '1' },
  run_queue_sample_timestamp_seconds: { description: 'Unix timestamp of the most recent successful queue snapshot' },
  run_release_attempt_ms: { description: 'Worker wall time by release and execution error' },
  run_client_measurements_total: { description: 'Opt-in client stage starts, retained samples and observed losses' },
  run_client_experience_ms: { description: 'Opt-in local client timings, never server timing or billing evidence' },
  voice_result_submission_ms: { description: 'Time from terminal run to submitting its result on an active voice session' },
  voice_result_delivery_total: { description: 'Voice task delivery transitions, not proof of speech playback' },
  run_diagnostics_dropped_total: { description: 'Diagnostic batches skipped due to capacity or storage errors' },
  run_diagnostic_warnings_total: { description: 'Attempts with a diagnostic warning' },
  run_feedback_submissions_total: { description: 'Accepted feedback submissions, including edits' },
  run_sdk_retries_total: { description: 'Additional physical sends observed by instrumented SDKs' },
  run_sdk_backoff_ms: { description: 'Cumulative backoff for calls with retries or interrupted waits' },
  run_context_exclusions_total: { description: 'Baseline memory omissions by selection boundary' },
  run_context_utilization_percent: { description: 'Input before preparation relative to usable tokens' },
  run_attempts_total: { description: 'Worker execution attempts including resumptions, by observed exit state' },
  run_attempt_duration_ms: { description: 'Worker time per execution attempt, excluding parked time', unit: 'ms' },
  run_context_input_tokens: { description: 'Measured context input tokens per preparation, including recovery' },
  run_context_compaction_duration_ms: { description: 'Context manager duration when a compaction occurred', unit: 'ms' },
  run_context_count_skips_total: { description: 'Context preparations without a token count' },
  run_approval_wait_ms: { description: 'Time from request creation to a persisted approval decision', unit: 'ms' },
  run_approval_decisions_total: { description: 'Approval decisions accepted by the approval service' },
  run_tool_invocations_total: { description: 'Fresh function adapter invocations by outcome' },
  run_tool_duration_ms: { description: 'Fresh function adapter execution time', unit: 'ms' },
  run_tool_replays_total: { description: 'Durable tool results reused without execution' },
  voice_turn_latency_ms: { description: 'Elapsed time between observed voice events, by named interval', unit: 'ms' },
  runs_created_total: {
    description: 'Total number of runs created',
  },
  runs_dispatched_total: {
    description: 'Total number of runs dispatched to an execution queue',
  },
  runs_started_total: {
    description: 'Total number of runs started by a worker for execution',
  },
  runs_retried_total: {
    description: 'Total number of runs retried after a previously failed dispatch or execution attempt',
  },
  runs_recovered_total: {
    description: 'Total number of stale runs successfully re-dispatched by recovery',
  },
  runs_deferred_total: {
    description: 'Total number of runs intentionally deferred at intake because queue pressure exceeded configured thresholds',
  },
  runs_cancel_requested_total: {
    description: 'Total number of explicit run cancellation requests',
  },
  runs_completed_total: {
    description: 'Total number of runs that completed successfully',
  },
  runs_cancelled_total: {
    description: 'Total number of runs that ended in cancellation',
  },
  runs_failed_total: {
    description: 'Total number of runs that ended in failure',
  },
  runs_timed_out_total: {
    description: 'Total number of runs failed because they exceeded the configured execution duration budget',
  },
  run_lease_acquire_failed_total: {
    description: 'Total number of times a run processing lease could not be acquired',
  },
  run_lease_lost_total: {
    description: 'Total number of times a run processing lease was lost while executing',
  },
  run_recovery_scans_total: {
    description: 'Total number of recovery scans executed',
  },
  run_recovery_candidates_total: {
    description: 'Total number of recoverable runs returned by recovery scans',
  },
  run_queue_depth: {
    description: 'Current queued run depth by workload class',
  },
  run_active_count: {
    description: 'Current active run count by workload class',
  },
  run_oldest_queued_age_ms: {
    description: 'Age of the oldest sampled queue head across waiting, prioritized and delayed states',
    unit: 'ms',
  },
  run_queue_wait_ms: {
    description: 'Time in milliseconds from queue enqueue until worker pickup',
    unit: 'ms',
  },
  run_execution_duration_ms: {
    description: 'Run execution duration in milliseconds',
    unit: 'ms',
  },
  run_recovery_scan_duration_ms: {
    description: 'Recovery scan duration in milliseconds',
    unit: 'ms',
  },
  run_cancel_to_stop_ms: {
    description: 'Time in milliseconds from cancel request until run stop',
    unit: 'ms',
  },
  run_recovery_age_ms: {
    description: 'Age in milliseconds of recovered runs at redispatch time',
    unit: 'ms',
  },
  run_event_live_publish_to_durable_append_ms: {
    description: 'Time in milliseconds between speculative live publish and durable run event append',
    unit: 'ms',
  },
  run_event_append_to_projection_ms: {
    description: 'Time in milliseconds between durable run event append and recovery projection catch-up',
    unit: 'ms',
  },
  run_recovery_projection_write_failures_total: {
    description: 'Total number of recovery projection write failures by stage and event type',
  },
  run_recovery_projection_refresh_total: {
    description: 'Total number of recovery projection refresh attempts by outcome',
  },
  run_recovery_projection_gaps_total: {
    description: 'Total number of recovery projection sequence gaps detected while applying events',
  },
  run_recovery_projection_upsert_conflicts_total: {
    description: 'Total number of recovery projection writes skipped because another writer already created or advanced the projection',
  },
  run_recovery_projection_repository_read_ms: {
    description: 'Time in milliseconds to load the current recovery projection state before applying an update',
    unit: 'ms',
  },
  run_recovery_projection_fold_ms: {
    description: 'Time in milliseconds to fold an event or snapshot into the next recovery projection state',
    unit: 'ms',
  },
  run_recovery_projection_write_ms: {
    description: 'Time in milliseconds to persist the next recovery projection state',
    unit: 'ms',
  },
  run_recovery_projection_hits_total: {
    description: 'Total number of recovery snapshot reads served directly from the projection',
  },
  run_recovery_projection_fallbacks_total: {
    description: 'Total number of recovery snapshot reads that fell back from projection to replay',
  },
  run_recovery_replay_failures_total: {
    description: 'Total number of recovery replay failures while rebuilding snapshots',
  },
  run_recovery_snapshot_duration_ms: {
    description: 'Time in milliseconds to serve a run recovery snapshot',
    unit: 'ms',
  },
  run_recovery_replay_duration_ms: {
    description: 'Time in milliseconds to rebuild a recovery snapshot from replay',
    unit: 'ms',
  },
  run_worker_processes: {
    description: 'Current number of active run worker processes by workload class',
  },
  run_worker_configured_concurrency: {
    description: 'Configured concurrency for active run worker processes by workload class',
  },
  run_sse_subscribers: {
    description: 'Current number of active SSE run event subscribers on this backend instance',
  },
  run_sse_subscribed_runs: {
    description: 'Current number of runs with at least one active SSE subscriber on this backend instance',
  },
  run_stream_events_observed_total: {
    description: 'Total number of bounded stream observations aggregated by stage and event category',
  },
  run_stream_bytes_observed_total: {
    description: 'Total number of streamed bytes observed by stage and event category',
    unit: 'By',
  },
  run_stream_stage_duration_ms: {
    description: 'Bounded stream-stage duration samples emitted outside the provider delta hot path',
    unit: 'ms',
  },
};

const AUTH_METRIC_DEFINITIONS: Record<string, MetricDefinition> = {
  auth_assurance_evaluations_total: {
    description: 'Total number of assurance policy evaluations by action and result',
  },
  auth_assurance_denials_total: {
    description: 'Total number of assurance policy denials by action and reason',
  },
  auth_security_events_total: {
    description: 'Total number of recorded security events emitted by auth and recovery flows',
  },
  auth_factor_events_total: {
    description: 'Total number of passkey, TOTP, and backup-code factor lifecycle and usage events',
  },
  auth_backup_code_usage_total: {
    description: 'Total number of successful backup-code usages across login and step-up flows',
  },
  auth_recovery_events_total: {
    description: 'Total number of deletion-recovery and access-recovery events by stage and outcome',
  },
  auth_admin_actions_total: {
    description: 'Total number of privileged admin review actions recorded by auth-related recovery flows',
  },
};

const SHELL_METRIC_DEFINITIONS: Record<string, MetricDefinition> = {
  shell_hydration_duration_ms: {
    description: 'Time in milliseconds to complete HTTP shell hydration for a first-party domain',
    unit: 'ms',
  },
  user_events_subscribe_total: {
    description: 'Total number of user-event subscribe requests by client class and subscribe mode',
  },
  user_events_replay_events_total: {
    description: 'Total number of durable user events replayed to a client by family',
  },
  user_events_replay_batches_total: {
    description: 'Total number of durable replay batches loaded while serving user-event subscriptions',
  },
  user_events_replay_size: {
    description: 'Number of durable events replayed during a subscribe or reconnect flow',
  },
  user_events_cursor_lag: {
    description: 'Distance between the latest durable sequence and the client requested cursor at subscribe time',
  },
  session_connections_open: {
    description: 'Current number of open session websocket connections by client class',
  },
  session_disconnects_total: {
    description: 'Total number of session websocket disconnects by client class and disconnect reason',
  },
  notifications_mark_all_read_total: {
    description: 'Total number of notification mark-all-read mutations by client class and result',
  },
  notifications_presence_suppressed_total: {
    description: 'Total number of notification deliveries suppressed because presence indicated strong same-conversation engagement',
  },
  notifications_presence_stale_total: {
    description: 'Total number of notification decisions where suppression was not allowed because presence was missing or stale',
  },
};

@injectable()
export class TelemetryMetricsService implements MetricsService {
  private readonly otelRouteRequestCounter: OtelCounter;
  private readonly otelModelRequestCounter: OtelCounter;
  private readonly otelRequestDurationHistogram: OtelHistogram;
  private readonly otelErrorCounter: OtelCounter;
  private readonly otelActiveRequests: OtelUpDownCounter;
  private readonly otelRequestSizeHistogram: OtelHistogram;
  private readonly otelResponseSizeHistogram: OtelHistogram;
  private readonly counters = new Map<string, OtelCounter>();
  private readonly histograms = new Map<string, OtelHistogram>();
  private readonly upDownCounters = new Map<string, OtelUpDownCounter>();
  private readonly gauges = new Map<string, OtelObservableGauge>();
  private readonly gaugeValues = new Map<string, Map<string, GaugeValueEntry>>();

  private readonly isOtelEnabled: boolean;
  private readonly otelMeter = metrics.getMeter('gaia-metrics');

  public constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.isOtelEnabled = this.configService.getBoolean('logging.providers.otel.enabled');

    this.otelRouteRequestCounter = this.otelMeter.createCounter('route_requests_total', {
      description: 'Total number of requests by route and method',
    });
    this.otelModelRequestCounter = this.otelMeter.createCounter('model_requests_total', {
      description: 'Run admissions reaching context preparation by selected model (legacy, not provider calls)',
    });
    this.otelRequestDurationHistogram = this.otelMeter.createHistogram('http_request_duration_seconds', {
      description: 'Duration of HTTP requests in seconds',
      unit: 's',
      advice: { explicitBucketBoundaries: SECONDS },
    });
    this.otelErrorCounter = this.otelMeter.createCounter('http_request_errors_total', {
      description: 'Total number of error responses by route, method, and status code',
    });
    this.otelActiveRequests = this.otelMeter.createUpDownCounter('http_active_requests', {
      description: 'Number of active HTTP requests',
    });
    this.otelRequestSizeHistogram = this.otelMeter.createHistogram('http_request_size_bytes', {
      description: 'Size of HTTP requests in bytes',
      unit: 'By',
      advice: { explicitBucketBoundaries: BYTES },
    });
    this.otelResponseSizeHistogram = this.otelMeter.createHistogram('http_response_size_bytes', {
      description: 'Size of HTTP responses in bytes',
      unit: 'By',
      advice: { explicitBucketBoundaries: BYTES },
    });
  }

  public isEnabled(): boolean {
    return this.isOtelEnabled;
  }

  public incrementRouteRequest(route: string, method: string): void {
    if (!this.isOtelEnabled) return;
    this.otelRouteRequestCounter.add(1, { route, method });
  }

  public incrementModelRequest(model: string): void {
    if (!this.isOtelEnabled) return;
    this.otelModelRequestCounter.add(1, { model });
  }

  public recordRequestDuration(durationSeconds: number, route: string, method: string, statusCode: number): void {
    if (!this.isOtelEnabled) return;
    this.otelRequestDurationHistogram.record(durationSeconds, {
      route,
      method,
      status_code: statusCode,
    });
  }

  public incrementError(route: string, method: string, statusCode: number): void {
    if (!this.isOtelEnabled) return;
    this.otelErrorCounter.add(1, { route, method, status_code: statusCode });
  }

  public incrementActiveRequests(route: string, method: string): void {
    if (!this.isOtelEnabled) return;
    this.otelActiveRequests.add(1, { route, method });
  }

  public decrementActiveRequests(route: string, method: string): void {
    if (!this.isOtelEnabled) return;
    this.otelActiveRequests.add(-1, { route, method });
  }

  public recordRequestSize(route: string, method: string, size: number): void {
    if (!this.isOtelEnabled) return;
    this.otelRequestSizeHistogram.record(size, { route, method });
  }

  public recordResponseSize(route: string, method: string, size: number): void {
    if (!this.isOtelEnabled) return;
    this.otelResponseSizeHistogram.record(size, { route, method });
  }

  public incrementCounter(
    name: string,
    value = 1,
    attributes: MetricAttributes = {},
  ): void {
    if (!this.isOtelEnabled) return;
    this.getOrCreateCounter(name).add(value, attributes);
  }

  public recordHistogram(
    name: string,
    value: number,
    attributes: MetricAttributes = {},
  ): void {
    if (!this.isOtelEnabled) return;
    this.getOrCreateHistogram(name).record(value, attributes);
  }

  public addUpDownCounter(
    name: string,
    value: number,
    attributes: MetricAttributes = {},
  ): void {
    if (!this.isOtelEnabled) return;
    this.getOrCreateUpDownCounter(name).add(value, attributes);
  }

  public setGauge(
    name: string,
    value: number,
    attributes: MetricAttributes = {},
  ): void {
    if (!this.isOtelEnabled) return;

    this.ensureGauge(name);
    const storage = this.gaugeValues.get(name) ?? new Map<string, GaugeValueEntry>();
    storage.set(this.serializeAttributes(attributes), {
      attributes,
      value,
      ...(QUEUE_GAUGES.has(name) || name.startsWith('gaia.agent_teams.') ? { expiresAt: Date.now() + 45_000 } : {}),
    });
    this.gaugeValues.set(name, storage);
  }

  private getOrCreateCounter(name: string): OtelCounter {
    const existing = this.counters.get(name);
    if (existing) {
      return existing;
    }

    const definition = this.getMetricDefinition(name);
    const counter = this.otelMeter.createCounter(name, {
      description: definition.description,
      ...(definition.unit ? { unit: definition.unit } : {}),
    });
    this.counters.set(name, counter);
    return counter;
  }

  private getOrCreateHistogram(name: string): OtelHistogram {
    const existing = this.histograms.get(name);
    if (existing) {
      return existing;
    }

    const definition = this.getMetricDefinition(name);
    const boundaries = histogramBoundaries(name, definition.unit);
    const histogram = this.otelMeter.createHistogram(name, {
      ...(boundaries ? { advice: { explicitBucketBoundaries: boundaries } } : {}),
      description: definition.description,
      ...(definition.unit ? { unit: definition.unit } : {}),
    });
    this.histograms.set(name, histogram);
    return histogram;
  }

  private getOrCreateUpDownCounter(name: string): OtelUpDownCounter {
    const existing = this.upDownCounters.get(name);
    if (existing) {
      return existing;
    }

    const definition = this.getMetricDefinition(name);
    const counter = this.otelMeter.createUpDownCounter(name, {
      description: definition.description,
      ...(definition.unit ? { unit: definition.unit } : {}),
    });
    this.upDownCounters.set(name, counter);
    return counter;
  }

  private ensureGauge(name: string): void {
    if (this.gauges.has(name)) {
      return;
    }

    const definition = this.getMetricDefinition(name);
    const gauge = this.otelMeter.createObservableGauge(name, {
      description: definition.description,
      ...(definition.unit ? { unit: definition.unit } : {}),
    });

    gauge.addCallback((observableResult: ObservableResult) => {
      const storage = this.gaugeValues.get(name);
      if (!storage) {
        return;
      }

      const now = Date.now();
      for (const entry of storage.values()) {
        if (entry.expiresAt !== undefined && entry.expiresAt <= now) continue;
        observableResult.observe(entry.value, entry.attributes);
      }
    });

    this.gauges.set(name, gauge);
  }

  private getMetricDefinition(name: string): MetricDefinition {
    return VOICE_METRIC_DEFINITIONS[name] ?? IDENTITY_METRIC_DEFINITIONS[name] ?? RUN_METRIC_DEFINITIONS[name] ?? AUTH_METRIC_DEFINITIONS[name] ?? SHELL_METRIC_DEFINITIONS[name] ?? {
      description: `Custom metric ${name}`,
    };
  }

  private serializeAttributes(attributes: MetricAttributes): string {
    return JSON.stringify(
      Object.keys(attributes)
        .sort(compareOrdinalStrings)
        .reduce<Record<string, string | number | boolean>>((acc, key) => {
          acc[key] = attributes[key];
          return acc;
        }, {}),
    );
  }
}
