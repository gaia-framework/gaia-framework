import { injectable } from "inversify";
import { RunEventTimingTracker } from "../../../../domain/services/runs/RunEventTimingTracker.js";

type TimedRunEvent = {
  sequence: number;
  appendCompletedAt: number;
};

@injectable()
export class InMemoryRunEventTimingTracker implements RunEventTimingTracker {
  private readonly maxEventAgeMs = 5 * 60 * 1000;
  private readonly maxEventsPerRun = 512;
  private readonly eventsByRunId = new Map<string, TimedRunEvent[]>();

  recordAppendCompleted(runId: string, sequence: number, timestampMs: number): void {
    const now = Date.now();
    const current = this.eventsByRunId.get(runId) ?? [];
    const filtered = current.filter(
      (event) => now - event.appendCompletedAt <= this.maxEventAgeMs && event.sequence !== sequence,
    );

    filtered.push({ sequence, appendCompletedAt: timestampMs });

    if (filtered.length > this.maxEventsPerRun) {
      filtered.splice(0, filtered.length - this.maxEventsPerRun);
    }

    this.eventsByRunId.set(runId, filtered);
  }

  getAppendCompletedAt(runId: string, sequence: number): number | undefined {
    const current = this.eventsByRunId.get(runId);
    if (!current || current.length === 0) {
      return undefined;
    }

    const now = Date.now();
    const filtered = current.filter(
      (event) => now - event.appendCompletedAt <= this.maxEventAgeMs,
    );

    if (filtered.length !== current.length) {
      if (filtered.length === 0) {
        this.eventsByRunId.delete(runId);
      } else {
        this.eventsByRunId.set(runId, filtered);
      }
    }

    return filtered.find((event) => event.sequence === sequence)?.appendCompletedAt;
  }
}