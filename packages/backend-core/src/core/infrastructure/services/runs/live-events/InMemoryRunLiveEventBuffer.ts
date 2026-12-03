import { injectable } from "inversify";
import { RunEvent } from "../../../../domain/models/runs/RunEvent.js";
import { RunLiveEventBuffer } from "../../../../domain/services/runs/RunLiveEventBuffer.js";

@injectable()
export class InMemoryRunLiveEventBuffer implements RunLiveEventBuffer {
  private readonly eventsByRunId = new Map<string, RunEvent[]>();

  async add(event: RunEvent): Promise<void> {
    const current = this.eventsByRunId.get(event.runId) ?? [];
    current.push(event);

    this.eventsByRunId.set(event.runId, current);
  }

  async list(runId: string, afterSequence?: number): Promise<RunEvent[]> {
    const events = this.eventsByRunId.get(runId) ?? [];
    if (afterSequence === undefined) {
      return [...events];
    }

    return events.filter((event) => event.sequence > afterSequence);
  }

  async acknowledgePersisted(runId: string, upToSequence: number): Promise<void> {
    const events = this.eventsByRunId.get(runId);
    if (!events || events.length === 0) {
      return;
    }

    const remaining = events.filter((event) => event.sequence > upToSequence);
    if (remaining.length === 0) {
      this.eventsByRunId.delete(runId);
      return;
    }

    this.eventsByRunId.set(runId, remaining);
  }

  async clear(runId: string): Promise<void> {
    this.eventsByRunId.delete(runId);
  }
}