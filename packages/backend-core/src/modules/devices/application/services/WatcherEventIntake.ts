import type { ConnectedDeviceEvent } from "../../domain/entities/ConnectedDevice.js";

/** Admission of device evidence for standing observations. Native device rules consume the canonical event separately. */
export interface WatcherEventIntake {
  ingestEvent(event: ConnectedDeviceEvent, signal?: AbortSignal): Promise<void>;
}

export const watcherEventIntakeType = Symbol.for("WatcherEventIntake");
