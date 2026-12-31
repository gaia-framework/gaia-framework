import { RunEvent } from "../../../models/runs/RunEvent.js";

export interface RunEventRepository {
  findById?(runId: string, eventId: string): Promise<RunEvent | null>;
  getLatestSequence?(runId: string): Promise<number>;
  /** Atomically allocate and append, or return the existing event for this run and ID. */
  appendOnce?(event: Omit<RunEvent, 'sequence'>): Promise<RunEvent>;
  /** Allocate and persist approval.required together, or return null if the request is no longer pending. */
  appendForPendingApproval?(event: Omit<RunEvent, 'sequence'>, approvalRequestId: string): Promise<RunEvent | null>;
  append(event: RunEvent): Promise<void>;
  appendMany(events: RunEvent[]): Promise<void>;
  list(runId: string, afterSequence?: number): Promise<RunEvent[]>;
  deleteTerminalRunEventsOlderThan(cutoff: Date, limit: number): Promise<number>;
}

/** Older event stores expose replay only. Prefer the indexed sequence when available. */
export async function latestRunEventSequence(events: RunEventRepository, runId: string): Promise<number> {
  if (events.getLatestSequence) return events.getLatestSequence(runId);

  return (await events.list(runId)).reduce((latest, event) => Math.max(latest, event.sequence), 0);
}
