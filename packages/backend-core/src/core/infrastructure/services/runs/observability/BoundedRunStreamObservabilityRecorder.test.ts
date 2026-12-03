import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { getRunStreamTerminalOutcome } from "../../../../domain/services/runs/RunStreamObservabilityRecorder.js";
import { WinstonLoggerService } from "../../logging/WinstonLoggerService.js";
import { TelemetryMetricsService } from "../../telemetry/TelemetryMetricsService.js";
import { BoundedRunStreamObservabilityRecorder } from "./BoundedRunStreamObservabilityRecorder.js";

function createRecorder(options?: {
  mode?: "off" | "aggregate" | "sampled";
  intervalMs?: number;
  sampleRate?: number;
  maxSamplesPerWindow?: number;
  maxTrackedRuns?: number;
  legacyEnabled?: boolean;
}) {
  const configService = sinon.createStubInstance(ConfigService);
  const loggerService = sinon.createStubInstance(WinstonLoggerService);
  const metricsService = sinon.createStubInstance(TelemetryMetricsService);
  const numbers: Record<string, number> = {
    "observability.streamTracing.intervalMs": options?.intervalMs ?? 1_000,
    "observability.streamTracing.sampleRate": options?.sampleRate ?? 0.01,
    "observability.streamTracing.maxSamplesPerWindow": options?.maxSamplesPerWindow ?? 64,
    "observability.streamTracing.maxTrackedRuns": options?.maxTrackedRuns ?? 256,
  };

  configService.getOptionalBoolean
    .withArgs("observability.debug.streamTiming.enabled")
    .returns(options?.legacyEnabled ?? false);
  configService.getOptionalString
    .withArgs("observability.streamTracing.mode")
    .returns(options?.mode ?? "aggregate");
  configService.getOptionalNumber.callsFake(configPath => {
    const path = typeof configPath === 'string' ? configPath : configPath.join('.');

    return numbers[path];
  });

  return {
    recorder: new BoundedRunStreamObservabilityRecorder(
      configService,
      loggerService,
      metricsService,
    ),
    loggerService,
    metricsService,
  };
}

describe("BoundedRunStreamObservabilityRecorder", () => {
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers({ now: new Date("2026-08-02T12:00:00.000Z") });
  });

  afterEach(() => {
    clock.restore();
  });

  it("aggregates 1,000 deltas into one bounded window log", async () => {
    const { recorder, loggerService, metricsService } = createRecorder();

    for (let sequence = 1; sequence <= 1_000; sequence += 1) {
      recorder.observe({
        runId: "run-1",
        sequence,
        eventType: "message.delta",
        stage: "event_bus_publish",
        transport: "in_memory",
        source: "local",
        durationMs: sequence % 7,
        bytes: 3,
      });
    }

    sinon.assert.notCalled(loggerService.debug);
    clock.tick(1_000);

    sinon.assert.calledOnce(loggerService.debug);
    const metadata = loggerService.debug.firstCall.args[1] as {
      aggregates: Array<{ count: number; bytes: number }>;
      samples?: unknown[];
    };
    expect(metadata.aggregates).to.deep.include({
      stage: "event_bus_publish",
      category: "text_delta",
      transport: "in_memory",
      source: "local",
      count: 1_000,
      bytes: 3_000,
      durationP50Ms: 3,
      durationP95Ms: 6,
      durationP99Ms: 6,
    });
    expect(metadata.samples).to.be.undefined;
    sinon.assert.calledWith(
      metricsService.incrementCounter,
      "run_stream_events_observed_total",
      1_000,
    );

    await recorder.stop();
  });

  it("bounds sampled metadata and never records generated content", async () => {
    const { recorder, loggerService } = createRecorder({
      mode: "sampled",
      sampleRate: 1,
      maxSamplesPerWindow: 64,
    });

    for (let sequence = 1; sequence <= 1_000; sequence += 1) {
      recorder.observe({
        runId: "run-secret",
        sequence,
        eventType: "message.delta",
        stage: "provider_event",
        transport: "provider",
        source: "worker",
        bytes: 19,
        payload: "generated private text",
      } as any);
    }

    clock.tick(1_000);
    const serializedLog = JSON.stringify(loggerService.debug.firstCall.args);
    const metadata = loggerService.debug.firstCall.args[1] as {
      samples: unknown[];
      droppedSamples: number;
    };
    expect(metadata.samples).to.have.length(64);
    expect(metadata.droppedSamples).to.equal(936);
    expect(serializedLog).not.to.include("generated private text");

    await recorder.stop();
  });

  it("bounds tracked runs and flushes a terminal summary once", async () => {
    const { recorder, loggerService } = createRecorder({ maxTrackedRuns: 1 });

    recorder.observe({ runId: "run-old", eventType: "message.delta", stage: "provider_event" });
    recorder.observe({ runId: "run-current", eventType: "message.delta", stage: "provider_event" });
    recorder.complete("run-old", "completed");
    sinon.assert.notCalled(loggerService.debug);

    recorder.complete("run-current", "completed");
    recorder.complete("run-current", "completed");
    sinon.assert.calledOnce(loggerService.debug);
    expect(loggerService.debug.firstCall.args[1]).to.include({
      runId: "run-current",
      outcome: "completed",
    });

    clock.tick(1_000);
    sinon.assert.calledTwice(loggerService.debug);
    expect(loggerService.debug.secondCall.args[1]).to.include({ evictedRuns: 1 });

    await recorder.stop();
    await recorder.stop();
  });

  it("does no work in off mode", async () => {
    const { recorder, loggerService, metricsService } = createRecorder({ mode: "off" });

    recorder.observe({ runId: "run-1", eventType: "message.delta", stage: "provider_event" });
    clock.tick(5_000);
    recorder.flush();
    await recorder.stop();

    sinon.assert.notCalled(loggerService.debug);
    sinon.assert.notCalled(metricsService.incrementCounter);
  });

  it("maps the deprecated timing switch to bounded sampled tracing", async () => {
    const { recorder, loggerService } = createRecorder({ legacyEnabled: true, sampleRate: 1 });

    recorder.observe({ runId: "run-1", eventType: "message.delta", stage: "provider_event" });
    clock.tick(1_000);

    sinon.assert.calledOnce(loggerService.warn);
    const metadata = loggerService.debug.firstCall.args[1] as { samples: unknown[] };
    expect(metadata.samples).to.have.length(1);
    await recorder.stop();
  });

  it("classifies every terminal Run event, including provider errors", () => {
    expect(getRunStreamTerminalOutcome("run.completed")).to.equal("completed");
    expect(getRunStreamTerminalOutcome("run.failed")).to.equal("failed");
    expect(getRunStreamTerminalOutcome("error")).to.equal("failed");
    expect(getRunStreamTerminalOutcome("run.cancelled")).to.equal("cancelled");
    expect(getRunStreamTerminalOutcome("message.delta")).to.be.undefined;
  });

  it("does not let terminal logging failures affect Run completion", async () => {
    const { recorder, loggerService } = createRecorder();
    recorder.observe({ runId: "run-1", eventType: "message.delta", stage: "provider_event" });
    loggerService.debug.throws(new Error("logger unavailable"));

    expect(() => recorder.complete("run-1", "completed")).not.to.throw();
    expect(() => recorder.complete("run-1", "completed")).not.to.throw();
    sinon.assert.calledOnce(loggerService.debug);

    loggerService.debug.resetBehavior();
    await recorder.stop();
  });

  it("resets bounded state even when a telemetry adapter fails", async () => {
    const { recorder, loggerService, metricsService } = createRecorder();
    recorder.observe({ runId: "run-1", eventType: "message.delta", stage: "provider_event" });
    metricsService.incrementCounter.throws(new Error("metrics unavailable"));

    expect(() => recorder.flush()).not.to.throw();
    sinon.assert.calledOnce(loggerService.debug);

    metricsService.incrementCounter.resetBehavior();
    metricsService.incrementCounter.resetHistory();
    recorder.observe({ runId: "run-2", eventType: "message.delta", stage: "provider_event" });
    expect(() => recorder.flush()).not.to.throw();
    sinon.assert.calledTwice(loggerService.debug);
    sinon.assert.calledOnce(metricsService.incrementCounter);

    await recorder.stop();
  });
});
