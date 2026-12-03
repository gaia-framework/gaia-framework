import { RunEvent } from "../../models/runs/RunEvent.js";

export interface RunLiveEventBuffer {
  add(event: RunEvent): Promise<void>;
  list(runId: string, afterSequence?: number): Promise<RunEvent[]>;
  acknowledgePersisted(runId: string, upToSequence: number): Promise<void>;
  clear(runId: string): Promise<void>;
}