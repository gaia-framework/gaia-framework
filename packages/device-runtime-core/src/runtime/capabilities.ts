import type {
  ConnectedDeviceActionAvailability,
  ConnectedDeviceComponent,
  LocalAgentCapabilitySnapshot,
} from "@gaia-framework/local-agent";

export function createComponentStatus(options: ConnectedDeviceComponent): ConnectedDeviceComponent {
  return { ...options };
}

export function createActionAvailability(options: ConnectedDeviceActionAvailability): ConnectedDeviceActionAvailability {
  return { ...options };
}

export function createCapabilitySnapshot(snapshot: LocalAgentCapabilitySnapshot): LocalAgentCapabilitySnapshot {
  return { ...snapshot };
}

export function sanitizeRuntimeError(message: string, maxLength = 500): string {
  return message
    .replace(/gdk_[A-Za-z0-9_-]+_[A-Za-z0-9_-]+/g, "gdk_[redacted]")
    .slice(0, maxLength);
}
