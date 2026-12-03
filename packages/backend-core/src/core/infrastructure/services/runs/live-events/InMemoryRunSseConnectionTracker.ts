import { inject, injectable } from "inversify";
import { MetricsService } from "../../../../domain/ports/metrics/MetricsService.js";
import { RunSseConnectionTracker } from "../../../../domain/services/runs/RunSseConnectionTracker.js";
import CoreTypes from "../../../di/types.js";

@injectable()
export class InMemoryRunSseConnectionTracker implements RunSseConnectionTracker {
  private readonly activeConnectionsByRun = new Map<string, Set<symbol>>();

  constructor(
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
  ) {}

  register(runId: string): () => void {
    const connectionToken = Symbol(runId);
    const runConnections = this.activeConnectionsByRun.get(runId) ?? new Set<symbol>();

    runConnections.add(connectionToken);
    this.activeConnectionsByRun.set(runId, runConnections);
    this.publishMetrics();

    let released = false;

    return () => {
      if (released) {
        return;
      }

      released = true;

      const activeRunConnections = this.activeConnectionsByRun.get(runId);
      if (!activeRunConnections) {
        return;
      }

      activeRunConnections.delete(connectionToken);
      if (activeRunConnections.size === 0) {
        this.activeConnectionsByRun.delete(runId);
      }

      this.publishMetrics();
    };
  }

  private publishMetrics(): void {
    let subscriberCount = 0;
    for (const runConnections of this.activeConnectionsByRun.values()) {
      subscriberCount += runConnections.size;
    }

    this.metricsService.setGauge("run_sse_subscribers", subscriberCount, {
      transport: "sse",
    });
    this.metricsService.setGauge("run_sse_subscribed_runs", this.activeConnectionsByRun.size, {
      transport: "sse",
    });
  }
}