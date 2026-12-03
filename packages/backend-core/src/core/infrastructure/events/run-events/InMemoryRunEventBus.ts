import { inject, injectable } from "inversify";
import { RunEvent } from "../../../domain/models/runs/RunEvent.js";
import {
  RunEventBus,
  RunEventListener,
} from "../../../domain/services/runs/RunEventBus.js";
import CoreTypes from "../../di/types.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import {
  NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
  RunStreamObservabilityRecorder,
} from "../../../domain/services/runs/RunStreamObservabilityRecorder.js";

@injectable()
export class InMemoryRunEventBus implements RunEventBus {
  private readonly listeners = new Map<string, Set<RunEventListener>>();

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.RunStreamObservabilityRecorder)
    private readonly streamObservabilityRecorder: RunStreamObservabilityRecorder = NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
  ) {}

  async publish(event: RunEvent): Promise<void> {
    const runListeners = this.listeners.get(event.runId);

    if (!runListeners || runListeners.size === 0) {
      this.streamObservabilityRecorder.observe({
        runId: event.runId,
        sequence: event.sequence,
        eventType: event.type,
        stage: "event_bus_publish",
        transport: "in_memory",
        source: "local",
      });
      return;
    }

    const dispatchStartedAt = Date.now();
    for (const listener of runListeners) {
      try {
        listener(event);
      } catch (error: any) {
        this.loggerService.error("[InMemoryRunEventBus] Listener failed", {
          runId: event.runId,
          sequence: event.sequence,
          type: event.type,
          error: error?.message || String(error),
        });
      }
    }

    this.streamObservabilityRecorder.observe({
      runId: event.runId,
      sequence: event.sequence,
      eventType: event.type,
      stage: "event_bus_dispatch",
      transport: "in_memory",
      source: "local",
      durationMs: Date.now() - dispatchStartedAt,
    });
    this.streamObservabilityRecorder.observe({
      runId: event.runId,
      sequence: event.sequence,
      eventType: event.type,
      stage: "event_bus_publish",
      transport: "in_memory",
      source: "local",
    });
  }

  async subscribe(
    runId: string,
    listener: RunEventListener,
  ): Promise<() => void> {
    let runListeners = this.listeners.get(runId);

    if (!runListeners) {
      runListeners = new Set<RunEventListener>();
      this.listeners.set(runId, runListeners);
    }

    runListeners.add(listener);
    this.loggerService.debug("[InMemoryRunEventBus] Listener subscribed", {
      runId,
      listenerCount: runListeners.size,
    });

    return () => {
      const current = this.listeners.get(runId);
      if (!current) {
        return;
      }

      current.delete(listener);
      this.loggerService.debug("[InMemoryRunEventBus] Listener unsubscribed", {
        runId,
        listenerCount: current.size,
      });

      if (current.size === 0) {
        this.listeners.delete(runId);
      }
    };
  }
  async stop(): Promise<void> {
    this.listeners.clear();
  }

}
