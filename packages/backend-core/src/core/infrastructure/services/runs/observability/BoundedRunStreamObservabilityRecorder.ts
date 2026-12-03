import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import {
  RunStreamObservation,
  RunStreamObservabilityRecorder,
  RunStreamTerminalOutcome,
  RunStreamTracingMode,
} from "../../../../domain/services/runs/RunStreamObservabilityRecorder.js";
import { MetricsService } from "../../../../domain/ports/metrics/MetricsService.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";

const MAX_DURATION_SAMPLES = 256;

type EventCategory = "text_delta" | "reasoning_delta" | "intermediate_delta" | "control";

interface StageAggregate {
  count: number;
  bytes: number;
  durations: number[];
  nextDurationIndex: number;
}

interface RunAggregate {
  startedAt: number;
  lastObservedAt: number;
  stages: Map<string, StageAggregate>;
}

interface SampledObservation {
  runId?: string;
  sequence?: number;
  category: EventCategory;
  stage: RunStreamObservation["stage"];
  transport: RunStreamObservation["transport"];
  source: RunStreamObservation["source"];
  durationMs?: number;
  bytes?: number;
}

interface RecorderConfig {
  mode: RunStreamTracingMode;
  intervalMs: number;
  sampleRate: number;
  maxSamplesPerWindow: number;
  maxTrackedRuns: number;
}

function createAggregate(): StageAggregate {
  return { count: 0, bytes: 0, durations: [], nextDurationIndex: 0 };
}

function addDuration(aggregate: StageAggregate, durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  if (aggregate.durations.length < MAX_DURATION_SAMPLES) {
    aggregate.durations.push(durationMs);
    return;
  }

  aggregate.durations[aggregate.nextDurationIndex] = durationMs;
  aggregate.nextDurationIndex = (aggregate.nextDurationIndex + 1) % MAX_DURATION_SAMPLES;
}

function percentile(values: readonly number[], quantile: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * quantile) - 1))];
}

function summarizeAggregate(key: string, aggregate: StageAggregate) {
  const [stage, category, transport, source] = key.split("|");
  return {
    stage,
    category,
    transport,
    source,
    count: aggregate.count,
    bytes: aggregate.bytes,
    durationP50Ms: percentile(aggregate.durations, 0.5),
    durationP95Ms: percentile(aggregate.durations, 0.95),
    durationP99Ms: percentile(aggregate.durations, 0.99),
  };
}

function eventCategory(eventType: string): EventCategory {
  if (eventType.includes("reasoning") && eventType.endsWith(".delta")) return "reasoning_delta";
  if (eventType.includes("intermediate") && eventType.endsWith(".delta")) return "intermediate_delta";
  if (eventType.endsWith(".delta")) return "text_delta";
  return "control";
}

function aggregateKey(observation: RunStreamObservation): string {
  return [
    observation.stage,
    eventCategory(observation.eventType),
    observation.transport ?? "none",
    observation.source ?? "none",
  ].join("|");
}

@injectable()
export class BoundedRunStreamObservabilityRecorder implements RunStreamObservabilityRecorder {
  private readonly config: RecorderConfig;
  private readonly windowAggregates = new Map<string, StageAggregate>();
  private readonly runAggregates = new Map<string, RunAggregate>();
  private readonly sampledObservations: SampledObservation[] = [];
  private readonly timer?: ReturnType<typeof setInterval>;
  private windowStartedAt = Date.now();
  private sampleAccumulator = 0;
  private droppedSamples = 0;
  private evictedRuns = 0;
  private stopped = false;

  constructor(
    @inject(CoreTypes.ConfigService) configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
  ) {
    this.config = this.resolveConfig(configService);
    if (configService.getOptionalBoolean("observability.debug.streamTiming.enabled")) {
      try {
        this.loggerService.warn(
          "[RunStreamObservability] observability.debug.streamTiming.enabled is deprecated; using bounded sampled tracing",
        );
      } catch {
        // Diagnostics must never prevent runtime initialization.
      }
    }

    if (this.config.mode !== "off") {
      this.timer = setInterval(() => this.flush(), this.config.intervalMs);
      this.timer.unref?.();
    }
  }

  observe(observation: RunStreamObservation): void {
    if (this.stopped || this.config.mode === "off") return;

    const key = aggregateKey(observation);
    this.updateAggregate(this.windowAggregates, key, observation);
    if (observation.runId) this.updateRunAggregate(observation.runId, key, observation);
    if (this.config.mode === "sampled") this.sample(observation);
  }

  complete(runId: string, outcome: RunStreamTerminalOutcome): void {
    if (this.stopped || this.config.mode === "off") return;
    const aggregate = this.runAggregates.get(runId);
    if (!aggregate) return;

    this.runAggregates.delete(runId);
    try {
      this.loggerService.debug("[RunStreamObservability] Run stream completed", {
        runId,
        outcome,
        durationMs: Math.max(0, aggregate.lastObservedAt - aggregate.startedAt),
        stages: [...aggregate.stages.entries()].map(([key, value]) => summarizeAggregate(key, value)),
      });
    } catch {
      // Diagnostics must never change Run completion behavior.
    }
  }

  flush(): void {
    if (this.stopped || this.config.mode === "off") return;
    if (this.windowAggregates.size === 0 && this.droppedSamples === 0 && this.evictedRuns === 0) return;

    const now = Date.now();
    const entries = [...this.windowAggregates.entries()];
    const aggregates = entries.map(([key, value]) => summarizeAggregate(key, value));
    const samples = this.config.mode === "sampled" ? [...this.sampledObservations] : undefined;
    const droppedSamples = this.droppedSamples;
    const evictedRuns = this.evictedRuns;
    const windowMs = Math.max(0, now - this.windowStartedAt);

    this.windowAggregates.clear();
    this.sampledObservations.length = 0;
    this.droppedSamples = 0;
    this.evictedRuns = 0;
    this.windowStartedAt = now;

    for (const [key, value] of entries) {
      const summary = summarizeAggregate(key, value);
      try {
        this.metricsService.incrementCounter(
          "run_stream_events_observed_total",
          value.count,
          {
            stage: summary.stage,
            category: summary.category,
            transport: summary.transport,
            source: summary.source,
          },
        );
        if (value.bytes > 0) {
          this.metricsService.incrementCounter("run_stream_bytes_observed_total", value.bytes, {
            stage: summary.stage,
            category: summary.category,
          });
        }
        for (const durationMs of value.durations) {
          this.metricsService.recordHistogram("run_stream_stage_duration_ms", durationMs, {
            stage: summary.stage,
            transport: summary.transport,
            source: summary.source,
          });
        }
      } catch {
        // A telemetry adapter failure must not interrupt streaming or timer cleanup.
      }
    }

    try {
      this.loggerService.debug("[RunStreamObservability] Stream window", {
        windowMs,
        aggregates,
        samples,
        droppedSamples,
        evictedRuns,
      });
    } catch {
      // A logging adapter failure must not interrupt streaming or timer cleanup.
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    if (this.timer) clearInterval(this.timer);
    this.flush();
    this.stopped = true;
    this.runAggregates.clear();
  }

  private resolveConfig(configService: ConfigService): RecorderConfig {
    const legacyEnabled = configService.getOptionalBoolean("observability.debug.streamTiming.enabled") ?? false;
    const configuredMode = configService.getOptionalString("observability.streamTracing.mode") ?? "aggregate";
    const mode = legacyEnabled ? "sampled" : configuredMode;
    return {
      mode: mode === "off" || mode === "sampled" ? mode : "aggregate",
      intervalMs: configService.getOptionalNumber("observability.streamTracing.intervalMs") ?? 1_000,
      sampleRate: configService.getOptionalNumber("observability.streamTracing.sampleRate") ?? 0.01,
      maxSamplesPerWindow: configService.getOptionalNumber("observability.streamTracing.maxSamplesPerWindow") ?? 64,
      maxTrackedRuns: configService.getOptionalNumber("observability.streamTracing.maxTrackedRuns") ?? 256,
    };
  }

  private updateAggregate(
    aggregates: Map<string, StageAggregate>,
    key: string,
    observation: RunStreamObservation,
  ): void {
    const aggregate = aggregates.get(key) ?? createAggregate();
    aggregate.count += 1;
    aggregate.bytes += Math.max(0, observation.bytes ?? 0);
    if (observation.durationMs !== undefined) addDuration(aggregate, observation.durationMs);
    aggregates.set(key, aggregate);
  }

  private updateRunAggregate(runId: string, key: string, observation: RunStreamObservation): void {
    let aggregate = this.runAggregates.get(runId);
    if (!aggregate) {
      if (this.runAggregates.size >= this.config.maxTrackedRuns) {
        const oldestRunId = this.runAggregates.keys().next().value as string | undefined;
        if (oldestRunId) this.runAggregates.delete(oldestRunId);
        this.evictedRuns += 1;
      }
      const now = Date.now();
      aggregate = { startedAt: now, lastObservedAt: now, stages: new Map() };
      this.runAggregates.set(runId, aggregate);
    }

    aggregate.lastObservedAt = Date.now();
    this.updateAggregate(aggregate.stages, key, observation);
  }

  private sample(observation: RunStreamObservation): void {
    this.sampleAccumulator += this.config.sampleRate;
    if (this.sampleAccumulator < 1) return;
    this.sampleAccumulator -= 1;

    if (this.sampledObservations.length >= this.config.maxSamplesPerWindow) {
      this.droppedSamples += 1;
      return;
    }

    this.sampledObservations.push({
      runId: observation.runId,
      sequence: observation.sequence,
      category: eventCategory(observation.eventType),
      stage: observation.stage,
      transport: observation.transport,
      source: observation.source,
      durationMs: observation.durationMs,
      bytes: observation.bytes,
    });
  }
}
