import { RunEvent } from "../../models/runs/RunEvent.js";

export type RunEventListener = (event: RunEvent) => void;

export interface RunEventBus {
  publish(event: RunEvent): Promise<void>;
  subscribe(runId: string, listener: RunEventListener): Promise<() => void>;
  stop?(): Promise<void>;
}
