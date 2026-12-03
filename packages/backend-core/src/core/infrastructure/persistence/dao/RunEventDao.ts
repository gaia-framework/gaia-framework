import { RunEvent } from "../../../domain/models/runs/RunEvent.js";

export interface RunEventDao {
  findById?(runId: string, eventId: string): Promise<RunEvent | null>;
  getLatestSequence?(runId: string): Promise<number>;
  append(event: RunEvent): Promise<void>;
  appendMany(events: RunEvent[]): Promise<void>;
  list(runId: string, afterSequence?: number): Promise<RunEvent[]>;
  deleteTerminalRunEventsOlderThan(cutoff: Date, limit: number): Promise<number>;
}
