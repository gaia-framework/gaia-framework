import { startLocalAgent } from "../runtime/LocalAgentRuntime.js";
import { FolderConnection, folderRegistrationConfig } from "../code/FolderConnection.js";
import { DeviceEventDeliveryManager } from "../runtime/DeviceEventDeliveryManager.js";
import { DeviceRealtimeMediaManager } from "../runtime/DeviceRealtimeMediaManager.js";
import { randomInt, randomUUID } from "node:crypto";
import type {
  LocalAgentLifecycleEvent,
  LocalAgentLifecycleReason,
  LocalAgentLifecycleSeverity,
  LocalAgentLifecycleState,
  LocalAgentRuntime,
  LocalAgentService,
  LocalAgentCapabilitySnapshot,
  DeviceEventInput,
  StartLocalAgentServiceOptions,
} from "../runtime/types.js";

const DEFAULT_INITIAL_DELAY_MS = 1_000;
const DEFAULT_MAX_DELAY_MS = 30_000;
const DEFAULT_JITTER_RATIO = 0.25;

async function reviewRegistration(options: StartLocalAgentServiceOptions) {
  const config = folderRegistrationConfig(options);
  if (!config || !options.registerCodeFolders) return;
  // Bind the first offer before session creation. Later sockets share only
  // this consent, never a signing key or the previous socket's offer cache.
  const scope = {};
  const roots = options.allowedRoots?.length ? options.allowedRoots : [options.rootDir ?? process.cwd()];
  await new FolderConnection(scope).offer(config, roots, options.permissions?.shell !== false,
    options.allowCodeSystemAccess === true, options.allowCodeBranches === true);
  return scope;
}

// Runtime capability snapshots may contain additional properties. Only these
// fields can override startup options when reconnecting.
function startupCapabilities(source: LocalAgentCapabilitySnapshot): LocalAgentCapabilitySnapshot {
  return {
    supportedActions: source.supportedActions,
    actionDescriptors: source.actionDescriptors,
    actionAvailability: source.actionAvailability,
    supportedEvents: source.supportedEvents,
    eventDescriptors: source.eventDescriptors,
    components: source.components,
  };
}

export async function startLocalAgentService(input: StartLocalAgentServiceOptions): Promise<LocalAgentService> {
  // Session creation can send credentials before the runtime starts. Pin the
  // endpoints, roots and permissions even if a caller reuses its options.
  const options = input.registerCodeFolders || input.allowCodeSystemAccess || input.allowCodeBranches
    ? { ...input, allowedRoots: input.allowedRoots?.slice(), permissions: { ...input.permissions } }
    : input;
  const registrationScope = await reviewRegistration(options);
  let stopped = false;
  let runtime: LocalAgentRuntime | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let currentDeviceId = options.deviceId;
  let currentCapabilities = startupCapabilities(options);
  let capabilitySnapshotVersion = 0;
  let attempt = 0;
  let lastSessionId = options.sessionId;

  const reconnect = {
    enabled: options.reconnect?.enabled === true && !options.allowCodeSystemAccess,
    initialDelayMs: options.reconnect?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS,
    maxDelayMs: options.reconnect?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
    jitterRatio: options.reconnect?.jitterRatio ?? DEFAULT_JITTER_RATIO,
  };

  const emitLifecycle = createServiceLifecycleEmitter(
    options,
    () => lastSessionId,
    () => currentDeviceId,
  );
  const eventDeliveryManager = new DeviceEventDeliveryManager({
    descriptors: options.eventDescriptors,
    ...options.eventDelivery,
    logger: options.logger,
    onFailure: (reason, sourceEventId) => emitLifecycle(
      "error",
      "device_event_delivery_warning",
      reason === "overflow" ? "error" : "warn",
      reason === "overflow" ? "Reliable device event outbox is full." : "Reliable device event delivery failed.",
      { reason, sourceEventId },
    ),
  });
  const suppliedRealtimeMediaManager = options.realtimeMedia?.manager;
  const realtimeMediaManager = options.realtimeMedia?.sources.length
    ? suppliedRealtimeMediaManager ?? new DeviceRealtimeMediaManager(
      undefined,
      options.realtimeMedia.sources,
      options.logger,
      options.realtimeMedia.maximumLeaseMs,
      options.realtimeMedia.journalStorageDirectory,
    )
    : undefined;

  const scheduleReconnect = (reason: LocalAgentLifecycleReason) => {
    if (stopped || !reconnect.enabled || isPermanentReason(reason)) {
      return;
    }

    attempt += 1;
    const delayMs = calculateBackoffDelay(attempt, reconnect.initialDelayMs, reconnect.maxDelayMs, reconnect.jitterRatio);
    emitLifecycle("retry_waiting", reason, "warn", `Local agent reconnecting in ${Math.round(delayMs / 1000)}s.`, {
      attempt,
      delayMs,
    });

    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void connect();
    }, delayMs);
  };

  const connect = async () => {
    if (stopped) {
      return;
    }

    const lifecycleAttempt = attempt === 0 ? 1 : attempt;
    emitLifecycle(attempt === 0 ? "starting" : "reconnecting", "normal", attempt === 0 ? "info" : "warn", attempt === 0
      ? "Starting local agent service connection."
      : "Reconnecting local agent service.", {
      attempt: lifecycleAttempt,
    });

    try {
      const sessionId = await resolveSessionId(options, lastSessionId, reconnect.enabled && attempt > 0);
      if (stopped) return;
      lastSessionId = sessionId;
      let lastDisconnectReason: LocalAgentLifecycleReason = "websocket_closed";
      let resendCapabilitiesAfterConnect = false;

      let connectedRuntime: LocalAgentRuntime | undefined;
      connectedRuntime = await startLocalAgent({
        ...options,
        ...startupCapabilities(currentCapabilities),
        realtimeMedia: options.realtimeMedia && realtimeMediaManager
          ? { ...options.realtimeMedia, manager: realtimeMediaManager }
          : options.realtimeMedia,
        sessionId,
        deviceId: currentDeviceId,
        exitOnClose: false,
        eventDeliveryController: eventDeliveryManager,
        onDeviceRegistered: async (deviceId) => {
          currentDeviceId = deviceId;
          await options.onDeviceRegistered?.(deviceId);
          if (currentCapabilities.snapshotVersion) {
            if (connectedRuntime) {
              connectedRuntime.refreshCapabilities(currentCapabilities);
            } else {
              resendCapabilitiesAfterConnect = true;
            }
          }
        },
        onLifecycleEvent: async (event) => {
          if (event.deviceId) {
            currentDeviceId = event.deviceId;
          }
          if (event.state === "disconnected" || event.state === "error") {
            lastDisconnectReason = event.reason;
          }
          emitLifecycleEvent(options, event);
        },
      }, registrationScope);

      if (stopped) {
        connectedRuntime.stop();
        return;
      }
      runtime = connectedRuntime;
      if (resendCapabilitiesAfterConnect && currentCapabilities.snapshotVersion) {
        connectedRuntime.refreshCapabilities(currentCapabilities);
      }
      attempt = 0;
      connectedRuntime.onClose(() => {
        if (runtime === connectedRuntime) {
          runtime = undefined;
        }
        scheduleReconnect(lastDisconnectReason);
      });
    } catch (error) {
      const reason = inferErrorReason(error);
      emitLifecycle("error", reason, reason === "backend_unreachable" ? "warn" : "error", getSafeErrorMessage(error));
      scheduleReconnect(reason);
    }
  };

  void connect();

  return {
    emitDeviceEvent(event: DeviceEventInput): boolean {
      return eventDeliveryManager.emit(event);
    },
    emitDeviceEventTracked(event: DeviceEventInput) {
      return eventDeliveryManager.emitTracked(event);
    },
    artifacts: {
      publish(input) {
        if (!runtime) return Promise.reject(new Error("Local-agent transport is not connected"));
        return runtime.artifacts.publish(input);
      },
    },
    refreshCapabilities(snapshot: LocalAgentCapabilitySnapshot): boolean {
      capabilitySnapshotVersion += 1;
      currentCapabilities = {
        ...currentCapabilities,
        ...snapshot,
        snapshotVersion: capabilitySnapshotVersion,
        correlationId: createCapabilityCorrelationId(capabilitySnapshotVersion),
      };
      eventDeliveryManager.updateDescriptors(currentCapabilities.eventDescriptors);
      if (!runtime) {
        emitLifecycle("error", "websocket_closed", "debug", "Capability refresh cached because local-agent service is not connected.");
        return false;
      }
      return runtime.refreshCapabilities(currentCapabilities);
    },
    stop() {
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      runtime?.stop();
      runtime = undefined;
      if (!suppliedRealtimeMediaManager) void realtimeMediaManager?.stop();
      eventDeliveryManager.stop();
    },
  };
}

function createCapabilityCorrelationId(version: number): string {
  return `cap.${Date.now()}.${version}.${randomUUID()}`;
}

function calculateBackoffDelay(attempt: number, initialDelayMs: number, maxDelayMs: number, jitterRatio: number): number {
  const exponentialDelay = Math.min(maxDelayMs, initialDelayMs * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.round(exponentialDelay * Math.max(0, jitterRatio));
  const offset = jitter > 0 ? randomInt(-jitter, jitter + 1) : 0;
  return Math.max(0, Math.min(maxDelayMs, Math.round(exponentialDelay + offset)));
}

async function resolveSessionId(
  options: StartLocalAgentServiceOptions,
  currentSessionId: string | undefined,
  forceCreateSession: boolean,
): Promise<string> {
  if (options.transport === "mqtt" && !currentSessionId) {
    return randomUUID();
  }
  if (options.createSession && (!currentSessionId || forceCreateSession)) {
    return (await options.createSession()).sessionId;
  }

  if (currentSessionId) {
    return currentSessionId;
  }

  if (options.createSession) {
    return (await options.createSession()).sessionId;
  }

  throw new Error("Local agent service requires a sessionId or createSession callback.");
}

function isPermanentReason(reason: LocalAgentLifecycleReason): boolean {
  return reason === "normal"
    || reason === "auth_failed"
    || reason === "device_revoked"
    || reason === "device_event_delivery_failed"
    || reason === "invalid_configuration"
    || reason === "permission_denied"
    || reason === "session_expired"
    || reason === "session_verification_failed";
}

function inferErrorReason(error: unknown): LocalAgentLifecycleReason {
  if (error && typeof error === "object" && "reason" in error && isLifecycleReason(error.reason)) {
    return error.reason;
  }
  const message = getSafeErrorMessage(error).toLowerCase();
  if (message.includes("backend unreachable") || message.includes("fetch failed") || message.includes("econnrefused")) {
    return "backend_unreachable";
  }
  if (message.includes("401") || message.includes("403") || message.includes("unauthorized")) {
    return "auth_failed";
  }
  if (message.includes("revoked")) {
    return "device_revoked";
  }
  if (message.includes("expired") || message.includes("404") || message.includes("410")) {
    return "session_expired";
  }
  return "unknown";
}

function isLifecycleReason(value: unknown): value is LocalAgentLifecycleReason {
  return typeof value === "string" && new Set<LocalAgentLifecycleReason>([
    "auth_failed",
    "backend_unreachable",
    "session_verification_failed",
    "session_expired",
    "websocket_error",
    "websocket_closed",
    "transport_closed",
    "device_revoked",
    "permission_denied",
    "heartbeat_failed",
    "malformed_message",
    "action_failed",
    "device_event_delivery_failed",
    "device_event_delivery_warning",
    "invalid_configuration",
    "normal",
    "unknown",
  ]).has(value as LocalAgentLifecycleReason);
}

function getSafeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createServiceLifecycleEmitter(
  options: StartLocalAgentServiceOptions,
  getSessionId: () => string | undefined,
  getDeviceId: () => string | undefined,
) {
  return (
    state: LocalAgentLifecycleState,
    reason: LocalAgentLifecycleReason,
    severity: LocalAgentLifecycleSeverity,
    message: string,
    details?: Record<string, string | number | boolean | undefined>,
  ) => {
    emitLifecycleEvent(options, {
      state,
      reason,
      severity,
      message,
      timestamp: new Date().toISOString(),
      sessionId: getSessionId() ?? "pending",
      deviceId: getDeviceId(),
      details,
    });
  };
}

function emitLifecycleEvent(options: StartLocalAgentServiceOptions, event: LocalAgentLifecycleEvent): void {
  try {
    const result = options.onLifecycleEvent?.(event);
    if (result && typeof (result as Promise<void>).catch === "function") {
      void (result as Promise<void>).catch((error: unknown) => {
        options.logger?.warn(`Local agent service lifecycle callback failed: ${getSafeErrorMessage(error)}`);
      });
    }
  } catch (error: unknown) {
    options.logger?.warn(`Local agent service lifecycle callback failed: ${getSafeErrorMessage(error)}`);
  }
}

export const LocalAgentServiceInternals = {
  calculateBackoffDelay,
  inferErrorReason,
};
