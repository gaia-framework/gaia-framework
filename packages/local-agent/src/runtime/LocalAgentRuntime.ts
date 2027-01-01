import { FolderConnection, folderRegistrationConfig } from "../code/FolderConnection.js";
import {codeActions} from "../code/Action.js";
import {InterruptedRange} from "../code/GitStream.js";
import path from "node:path";
import os from "node:os";
import { randomInt, randomUUID } from "node:crypto";
import WebSocket from "ws";
import {
  ActionEnvironment,
  ActionExecutorCore,
  ActionPermissions,
  ActionResponse,
  DISPLAY_GUI_ACTIONS,
  DeviceActionDescriptor,
  resolveDisplayBackend,
} from "@gaia-framework/action-executor-core";
import { registerLocalAgentActions } from "../actions/registerLocalAgentActions.js";
import { appendSessionId, buildActivateMqttCredentialUrl, buildVerifySessionUrl, deriveLocalAgentWsUrl } from "../transport/urls.js";
import {
  LocalAgentHelloPayload,
  LocalAgentLifecycleEvent,
  LocalAgentLifecycleReason,
  LocalAgentLifecycleSeverity,
  LocalAgentLifecycleState,
  LocalAgentLogger,
  LocalAgentRuntime,
  LocalAgentCapabilitySnapshot,
  RealtimeMediaRuntimeManager,
  DeviceEventInput,
  DeviceEventDeliveryHealth,
  StartLocalAgentOptions,
  VerifySessionResponse,
} from "./types.js";
import { DeviceEventDeliveryManager, validateDeviceEventDescriptors } from "./DeviceEventDeliveryManager.js";
import { createMqttDeviceTransport } from "../transport/MqttDeviceTransport.js";
import type { ConnectedDeviceTransportSession, DeviceRealtimeMediaChannel, RuntimeDeviceCommand } from "../transport/ConnectedDeviceRuntimeTransport.js";
import { DeviceCommandJournal } from "./DeviceCommandJournal.js";
import { DeviceArtifactPublisher } from "./DeviceArtifactPublisher.js";
import {
  decodeControlMessage,
  encodeControlMessage,
  type DeviceArtifactControlMessage,
  type JsonObject,
  type RealtimeMediaLeaseControlMessage,
  type RealtimeMediaStartControlMessage,
  type RealtimeMediaStopControlMessage,
} from "@gaia-framework/connected-device-protocol";
import { DeviceRealtimeMediaManager } from "./DeviceRealtimeMediaManager.js";

const defaultLogger: LocalAgentLogger = {
  info: (message) => console.log(message),
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
};

const CLIENT_VERSION = "1.0.0";
const DEFAULT_HEARTBEAT_INTERVAL_MS = 25_000;
const DEFAULT_HEARTBEAT_SUMMARY_INTERVAL_MS = 300_000;
const CAPABILITY_REFRESH_INITIAL_RETRY_MS = 2_000;
const CAPABILITY_REFRESH_MAX_RETRY_MS = 30_000;
const CAPABILITY_REFRESH_JITTER_RATIO = 0.2;
const REGISTRATION_INITIAL_RETRY_MS = 1_000;
const REGISTRATION_MAX_RETRY_MS = 30_000;

function isUnrestricted(allowedRoots: string[]): boolean {
  return allowedRoots.includes("*");
}

function isInsideRoot(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function normalizePermissions(permissions?: ActionPermissions): Required<ActionPermissions> {
  return {
    read: permissions?.read !== false,
    write: permissions?.write !== false,
    shell: permissions?.shell !== false,
    gui: permissions?.gui !== false,
  };
}

function resolveAllowedRoots(options: StartLocalAgentOptions): string[] {
  if (options.allowedRoots?.includes("*")) {
    return ["*"];
  }

  const roots = options.allowedRoots && options.allowedRoots.length > 0
    ? options.allowedRoots
    : [options.rootDir ?? process.cwd()];

  return roots.map(root => path.resolve(root));
}

function resolveWorkingDirectory(allowedRoots: string[], requestedWorkingDirectory?: string, rootDir?: string): string {
  const requested = requestedWorkingDirectory ?? rootDir ?? process.cwd();
  const resolved = path.resolve(requested);

  if (isUnrestricted(allowedRoots)) {
    return resolved;
  }

  if (allowedRoots.some(root => isInsideRoot(resolved, root))) {
    return resolved;
  }

  const cwd = path.resolve(process.cwd());
  if (allowedRoots.some(root => isInsideRoot(cwd, root))) {
    return cwd;
  }

  return allowedRoots[0];
}

export async function verifyLocalAgentSession(options: {
  backendApiUrl: string;
  sessionId: string;
  apiAccessKey?: string;
  deviceKey?: string;
}): Promise<string> {
  return (await requestSocketCredential(options)).access_token;
}

async function requestSocketCredential(options: {
  getApiAccessKey?: () => Promise<string>;
  backendApiUrl: string;
  sessionId: string;
  apiAccessKey?: string;
  deviceKey?: string;
}, signal?: AbortSignal): Promise<VerifySessionResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  const accessKey = options.deviceKey ?? (options.getApiAccessKey ? await options.getApiAccessKey() : options.apiAccessKey);
  if (accessKey) {
    headers.Authorization = `Bearer ${accessKey}`;
  }

  let response: Response;
  try {
    response = await fetch(buildVerifySessionUrl(options.backendApiUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId: options.sessionId }),
      redirect: "error", signal,
    });
  } catch (error: any) {
    throw new LocalAgentRuntimeError(
      "Backend unreachable while verifying local-agent session",
      "backend_unreachable",
      "error",
      { cause: error },
    );
  }

  if (!response.ok) {
    throw new LocalAgentRuntimeError(
      `Session verification failed: ${response.status} ${response.statusText}`,
      mapVerifyFailureReason(response.status),
      response.status === 401 || response.status === 403 ? "warn" : "error",
      { status: response.status, statusText: response.statusText },
    );
  }

  const data = await response.json() as VerifySessionResponse;
  if (!data.access_token) {
    throw new LocalAgentRuntimeError(
      "Session verification response did not include access_token",
      "session_verification_failed",
    );
  }

  return data;
}

function createRealtimeMediaRelease(
  suppliedManager: RealtimeMediaRuntimeManager | undefined,
  manager: RealtimeMediaRuntimeManager | undefined,
  channel: DeviceRealtimeMediaChannel,
): () => void {
  const unbind = suppliedManager?.bindChannel(channel);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (unbind) unbind();
    else void manager?.stop();
  };
}

async function prepareRuntimeCapabilities(
  options: StartLocalAgentOptions,
  permissions: Required<ActionPermissions>,
  logger: LocalAgentLogger,
  registrationScope?: { value?: string },
) {
  const folders = options.registerCodeFolders ? new FolderConnection(registrationScope) : undefined;
  const core = options.codeConfig ? codeActions(options.codeConfig, permissions, folders, options.allowCodeSystemAccess === true, options.allowCodeBranches === true, options.backendApiUrl) : registerLocalAgentActions(options.core ?? new ActionExecutorCore(), permissions);
  const displayBackend = await resolveDisplayBackend({
    env: options.displayBackend
      ? { ...process.env, GAIA_DISPLAY_BACKEND: options.displayBackend }
      : process.env,
  });
  const supportedActions = options.codeConfig ? ["local_agent_code_workspace"] : options.supportedActions
    ?? listRuntimeSupportedActions(core, displayBackend.supportedActions);
  const actionDescriptors = listRuntimeActionDescriptors(
    options.actionDescriptors ?? listActionDescriptors(core),
    supportedActions,
  );
  const actionAvailability = normalizeActionAvailability(options.actionAvailability, supportedActions);
  const supportedEvents = normalizeSupportedEvents(options.supportedEvents);
  const eventDescriptors = listRuntimeEventDescriptors(options.eventDescriptors, supportedEvents);
  const ownsEventDeliveryController = options.eventDeliveryController === undefined;
  const eventDeliveryController = options.eventDeliveryController ?? new DeviceEventDeliveryManager({
    descriptors: eventDescriptors,
    ...options.eventDelivery,
    logger,
  });
  return {
    core,
    folders,
    codeOnly: Boolean(options.codeConfig),
    displayBackend,
    supportedActions,
    actionDescriptors,
    actionAvailability,
    supportedEvents,
    eventDescriptors,
    ownsEventDeliveryController,
    eventDeliveryController,
  };
}

export async function startLocalAgent(
  options: StartLocalAgentOptions,
  registrationScope?: { value?: string },
): Promise<LocalAgentRuntime> {
  const folderConfig = folderRegistrationConfig(options);
  if (options.transport === "mqtt" || options.runtimeTransport?.kind === "mqtt") {
    return startMqttLocalAgent(options);
  }
  const logger = options.logger ?? defaultLogger;
  let currentDeviceId = options.deviceId;
  const emitLifecycle = createLifecycleEmitter(options, logger, () => currentDeviceId);
  emitLifecycle("starting", "normal", "info", "Local agent starting.");
  const allowedRoots = resolveAllowedRoots(options);
  const workingDirectory = resolveWorkingDirectory(allowedRoots, options.workingDirectory, options.rootDir);
  const permissions = normalizePermissions(options.permissions);
  const rootDir = allowedRoots[0] === "*" ? workingDirectory : allowedRoots[0];

  emitLifecycle("verifying_session", "normal", "info", "Verifying local-agent session.");
  let credential: VerifySessionResponse;
  try {
    credential = await requestSocketCredential(options);
  } catch (error: any) {
    emitLifecycle("error", getRuntimeErrorReason(error), getRuntimeErrorSeverity(error), getSafeErrorMessage(error), getRuntimeErrorDetails(error));
    throw error;
  }

  const runtimeCapabilities = await prepareRuntimeCapabilities(options, permissions, logger, registrationScope);
  const { core, displayBackend, ownsEventDeliveryController, eventDeliveryController } = runtimeCapabilities;
  let { supportedActions, actionDescriptors, actionAvailability, supportedEvents, eventDescriptors } = runtimeCapabilities;
  let components = options.components;
  let pendingCapabilitySnapshot: LocalAgentCapabilitySnapshot | undefined;
  let capabilityRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let capabilityRetryAttempt = 0;
  const env: ActionEnvironment = {
    rootDir,
    allowedRoots,
    workingDirectory,
    permissions,
    shell: options.shell,
    displayBackend,
  };
  const activeActions = new Set<AbortController>();
  const abortActiveActions = (reason?: Error) => {
    for (const controller of activeActions) controller.abort(reason);
    activeActions.clear();
  };

  const wsBaseUrl = options.backendWsUrl ?? deriveLocalAgentWsUrl(options.backendApiUrl);
  const wsUrl = appendSessionId(wsBaseUrl, options.sessionId);
  const WebSocketCtor = options.WebSocketCtor ?? WebSocket;
  emitLifecycle("connecting", "normal", "info", "Connecting local-agent WebSocket.");
  const socket = new WebSocketCtor(wsUrl, undefined, {
    headers: {
      Authorization: `Bearer ${credential.access_token}`,
    },
  });
  const artifactControlHandlers: Array<(message: DeviceArtifactControlMessage) => void> = [];
  const { folders } = runtimeCapabilities;
  let syncTimer: ReturnType<typeof setInterval> | undefined;
  let syncPending = false;
  const syncFolders = async () => {
    if (!folderConfig || !folders || syncPending || socket.readyState !== WebSocketCtor.OPEN) return;
    syncPending = true;
    try {
      const offer = await folders.offer(folderConfig, allowedRoots, permissions.shell, options.allowCodeSystemAccess === true, options.allowCodeBranches === true);
      if (offer && socket.readyState === WebSocketCtor.OPEN) socket.send(JSON.stringify(offer));
    } catch {
      folders.clear();
      logger.warn("Folder access changed. Review the approved roots and reconnect for Code.");
      socket.close(1008, "Review Code folder access");
    } finally {
      syncPending = false;
    }
  };
  const realtimeMediaStartHandlers: Array<(message: RealtimeMediaStartControlMessage) => void | Promise<void>> = [];
  const realtimeMediaLeaseHandlers: Array<(message: RealtimeMediaLeaseControlMessage) => void | Promise<void>> = [];
  const realtimeMediaStopHandlers: Array<(message: RealtimeMediaStopControlMessage) => void | Promise<void>> = [];
  const rejectedControlReports = new Map<string, { reportedAt: number; suppressed: number }>();
  const reportRejectedControl = (kind: "artifact" | "realtime-media", handlerFailed = false) => {
    const reportKey = `${kind}:${handlerFailed ? "handler" : "decode"}`;
    const previous = rejectedControlReports.get(reportKey);
    const now = Date.now();
    if (previous && now - previous.reportedAt < 60_000) {
      previous.suppressed += 1;
      return;
    }
    const suppressed = previous?.suppressed ?? 0;
    rejectedControlReports.set(reportKey, { reportedAt: now, suppressed: 0 });
    const summary = handlerFailed
      ? `${kind} control handler failed safely.`
      : `Malformed WebSocket ${kind} control message rejected safely.`;
    logger.warn(suppressed > 0 ? `${summary} ${suppressed} duplicate diagnostics suppressed.` : summary);
    emitLifecycle("error", "malformed_message", "warn", summary, {
      controlKind: kind,
      suppressedCount: suppressed,
    });
  };
  const decodeWebSocketControl = (value: unknown, kind: "artifact" | "realtime-media") => {
    try {
      return decodeControlMessage(JSON.stringify(value));
    } catch {
      reportRejectedControl(kind);
      return undefined;
    }
  };
  const sendRealtimeControl = async (message: Parameters<typeof encodeControlMessage>[0]): Promise<void> => {
    if (socket.readyState !== WebSocketCtor.OPEN) throw new Error("Local-agent WebSocket is disconnected");
    socket.send(Buffer.from(encodeControlMessage(message)).toString("utf8"));
  };
  const realtimeMediaChannel: DeviceRealtimeMediaChannel = {
    onStart: handler => { realtimeMediaStartHandlers.push(handler); },
    onLease: handler => { realtimeMediaLeaseHandlers.push(handler); },
    onStop: handler => { realtimeMediaStopHandlers.push(handler); },
    sendStartAcknowledgment: (sessionId, revision, controlHash, status) => sendRealtimeControl({
      type: "realtime_media_start_ack",
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { sessionId, revision, controlHash, status },
    }),
    sendState: (sessionId, revision, state, reason) => sendRealtimeControl({
      type: "realtime_media_state",
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { sessionId, revision, state, observedAt: new Date().toISOString(), ...(reason ? { reason: reason.slice(0, 256) } : {}) },
    }),
    sendStopAcknowledgment: (sessionId, revision, status) => sendRealtimeControl({
      type: "realtime_media_stop_ack",
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { sessionId, revision, status },
    }),
  };
  const suppliedRealtimeMediaManager = options.realtimeMedia?.manager;
  const realtimeMediaManager = options.realtimeMedia?.sources.length
    ? suppliedRealtimeMediaManager ?? new DeviceRealtimeMediaManager(
      realtimeMediaChannel,
      options.realtimeMedia.sources,
      logger,
      options.realtimeMedia.maximumLeaseMs,
      options.realtimeMedia.journalStorageDirectory,
    )
    : undefined;
  const releaseRealtimeMedia = createRealtimeMediaRelease(
    suppliedRealtimeMediaManager,
    realtimeMediaManager,
    realtimeMediaChannel,
  );
  let artifactTransferSupported = false;
  const artifactPublisher = new DeviceArtifactPublisher({
    channel: {
      sendControl: async message => {
        if (!artifactTransferSupported) throw new Error("Backend does not support connected-device artifact transfers");
        if (socket.readyState !== WebSocketCtor.OPEN) throw new Error("Local-agent WebSocket is disconnected");
        socket.send(Buffer.from(encodeControlMessage(message)).toString("utf8"));
      },
      sendChunk: async frame => {
        if (!artifactTransferSupported) throw new Error("Backend does not support connected-device artifact transfers");
        if (socket.readyState !== WebSocketCtor.OPEN) throw new Error("Local-agent WebSocket is disconnected");
        socket.send(Buffer.from(frame));
      },
      onControl: handler => { artifactControlHandlers.push(handler); },
    },
    storageDirectory: options.artifactDelivery?.storageDirectory,
    maximumPendingTransfers: options.artifactDelivery?.maximumPendingTransfers,
    inlineThresholdBytes: options.artifactDelivery?.inlineThresholdBytes,
    chunkBytes: options.artifactDelivery?.chunkBytes,
  });
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const heartbeatSummaryIntervalMs = options.heartbeatSummaryIntervalMs ?? DEFAULT_HEARTBEAT_SUMMARY_INTERVAL_MS;
  const heartbeatLogMode = options.heartbeatLogMode ?? "normal";
  let socketOpened = false;
  let heartbeatSequence = 0;
  let lastHeartbeatSentAt: string | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let heartbeatSummaryTimer: ReturnType<typeof setInterval> | undefined;

  const sendHeartbeat = () => {
    if (socket.readyState !== WebSocketCtor.OPEN) {
      return;
    }

    const timestamp = new Date().toISOString();
    const sequence = ++heartbeatSequence;
    const message = JSON.stringify({
      type: "local_agent_heartbeat",
      payload: {
        deviceId: currentDeviceId,
        sessionId: options.sessionId,
        timestamp,
        sequence,
        eventDeliveryHealth: eventDeliveryController.getHealth(),
      },
    });

    try {
      socket.send(message, (error) => {
        if (error) {
          logger.error(`Local agent heartbeat send failed: ${error.message}`);
          emitLifecycle("error", "heartbeat_failed", "warn", "Local agent heartbeat send failed.", {
            sequence,
            error: error.message,
          });
        }
      });
      lastHeartbeatSentAt = timestamp;
      if (heartbeatLogMode === "trace") {
        logger.info(`Local agent heartbeat sent: sequence=${sequence}, sessionId=${options.sessionId}, deviceId=${currentDeviceId ?? "unregistered"}, sentAt=${timestamp}`);
      }
    } catch (error: any) {
      logger.error(`Local agent heartbeat send failed: ${error?.message ?? String(error)}`);
      emitLifecycle("error", "heartbeat_failed", "warn", "Local agent heartbeat send failed.", {
        sequence,
        error: error?.message ?? String(error),
      });
    }
  };

  const stopHeartbeat = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    if (heartbeatSummaryTimer) {
      clearInterval(heartbeatSummaryTimer);
      heartbeatSummaryTimer = undefined;
    }
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    logger.info(`Local agent heartbeat active every ${formatDurationSeconds(heartbeatIntervalMs)}`);
    sendHeartbeat();
    heartbeatTimer = setInterval(sendHeartbeat, heartbeatIntervalMs);
    if (heartbeatLogMode === "verbose") {
      heartbeatSummaryTimer = setInterval(() => {
        logger.info(`Local agent heartbeat healthy: sent=${heartbeatSequence}, lastSequence=${heartbeatSequence || "none"}, lastSentAt=${lastHeartbeatSentAt ?? "none"}, deviceId=${currentDeviceId ?? "unregistered"}`);
      }, heartbeatSummaryIntervalMs);
    }
  };

  // Keep the connection, in-flight commands and device registration intact across bearer rotation.
  const renewal = new AbortController();
  let renewalTimer: ReturnType<typeof setTimeout> | undefined;
  let awaitingRenewal = false;
  function planRenewal() {
    const seconds = credential.expires_in;
    if (!credential.socket_renewal || !seconds || !Number.isFinite(seconds) || seconds < 1) return;
    renewalTimer = setTimeout(() => void renew(), seconds * 700);
  }
  async function renew() {
    if (renewal.signal.aborted || socket.readyState !== WebSocketCtor.OPEN) return;
    try {
      const next = await requestSocketCredential(options, AbortSignal.any([renewal.signal, AbortSignal.timeout(12_000)]));
      if (renewal.signal.aborted || socket.readyState !== WebSocketCtor.OPEN) return;
      credential = next;
      awaitingRenewal = true;
      socket.send(JSON.stringify({ type: "local_agent_auth_renew", token: next.access_token }));
      renewalTimer = setTimeout(() => {
        if (awaitingRenewal && socket.readyState === WebSocketCtor.OPEN) socket.close(4001, "Renewal timeout");
      }, 12_000);
    } catch (error) {
      if (renewal.signal.aborted) return;
      const reason = getRuntimeErrorReason(error);
      if (reason === "auth_failed" || reason === "session_expired") {
        emitLifecycle("error", reason, "warn", "Local agent access needs reauthorization.");
        socket.close(4003, "Authorization ended");
      } else {
        emitLifecycle("error", reason, "warn", "Unable to renew socket credential. Retrying.");
        renewalTimer = setTimeout(() => void renew(), 10_000);
      }
    }
  }

  const handleSocketError = (error: Error) => {
    stopHeartbeat();
    logger.error(`Local agent WebSocket error: ${error.message}`);
    emitLifecycle("error", "websocket_error", "error", `Local agent WebSocket error: ${error.message}`, {
      error: error.message,
    });
  };
  socket.on("error", handleSocketError);

  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => {
      socketOpened = true;
      if (!eventDeliveryController.requiresAcknowledgments) {
        eventDeliveryController.connect(envelope => {
          if (socket.readyState !== WebSocketCtor.OPEN) return false;
          socket.send(JSON.stringify({ type: "device_event", ...envelope }));
          return true;
        });
      }
      const hello: LocalAgentHelloPayload = {
        deviceId: options.deviceId,
        deviceName: options.deviceName ?? os.hostname(),
        deviceKind: options.deviceKind,
        identityMode: options.identityMode,
        transport: options.transport,
        physicalLink: options.physicalLink,
        parentDeviceId: options.parentDeviceId,
        gatewayDeviceId: options.gatewayDeviceId,
        components,
        platform: process.platform,
        allowedRoots,
        workingDirectory,
        permissions,
        runtime: options.runtimeMetadata
          ? { ...options.runtimeMetadata, displayBackend: displayBackend.name }
          : undefined,
        client: {
          kind: "local-agent",
          version: CLIENT_VERSION,
        },
        supportedActions,
        actionDescriptors,
        actionAvailability,
        supportedEvents,
        eventDescriptors,
        realtimeMediaSources: options.realtimeMedia?.sources.map(source => source.descriptor),
        protocol: {
          version: 1,
          features: ["device_event_ack", "command_deduplication", "artifact_transfer_v1", "realtime_media_v1"],
        },
        eventDeliveryHealth: eventDeliveryController.getHealth(),
      };
      socket.send(JSON.stringify({ type: "local_agent_hello", payload: hello }));
      emitLifecycle("connected", "normal", "info", "Local agent WebSocket connected.");
      startHeartbeat();
      planRenewal();
      logger.info(`Local agent connected for session ${options.sessionId} with working directory ${workingDirectory}`);
      resolve();
    });
    socket.once("error", (error) => {
      if (!socketOpened) {
        reject(error);
      }
    });
  });

  socket.on("message", async (message) => {
    let parsedMessage: any;
    try {
      parsedMessage = JSON.parse(message.toString());
    } catch {
      emitLifecycle("error", "malformed_message", "warn", "Invalid JSON message received from backend.");
      socket.send(JSON.stringify({
        id: "",
        action: "unknown",
        success: false,
        error: "Invalid JSON message",
      } satisfies ActionResponse));
      return;
    }

    if (parsedMessage?.type === "local_agent_auth_renewed") {
      if (awaitingRenewal && !renewal.signal.aborted) {
        clearTimeout(renewalTimer);
        awaitingRenewal = false;
        logger.info("Local agent WebSocket credential renewed.");
        planRenewal();
      }
      return;
    }
    if (!isActionMessage(parsedMessage)) {
      if (parsedMessage?.type === "local_agent_code_folders_result") {
        if (folders) {
          if (folders.accept(parsedMessage.payload?.sessionKey)) logger.info("Approved Code repositories registered.");
          else {
            folders.clear();
            logger.warn("Code folder registration unavailable. Check the trusted device on the server.");
          }
        }
        return;
      }
      if (parsedMessage?.type === "local_agent_device_registered") {
        const deviceId = parsedMessage?.payload?.deviceId;
        if (typeof deviceId === "string" && deviceId.length > 0) {
          const protocolFeatures = Array.isArray(parsedMessage?.payload?.protocol?.features)
            ? parsedMessage.payload.protocol.features
            : [];
          const acknowledgmentsSupported = parsedMessage?.payload?.protocol?.eventAcknowledgments === true
            || protocolFeatures.includes("device_event_ack");
          artifactTransferSupported = protocolFeatures.includes("artifact_transfer_v1");
          const realtimeMediaSupported = protocolFeatures.includes("realtime_media_v1");
          const artifactChunkBytes = parsedMessage?.payload?.protocol?.artifactChunkBytes;
          if (artifactTransferSupported && artifactChunkBytes !== undefined) {
            artifactPublisher.setMaximumChunkBytes(artifactChunkBytes);
          }
          if (eventDeliveryController.requiresAcknowledgments && !acknowledgmentsSupported) {
            emitLifecycle("error", "device_event_delivery_failed", "error", "Backend does not support acknowledged device events required by this runtime.");
            socket.close(1002, "Reliable device events unsupported");
            return;
          }
          if (realtimeMediaManager && !realtimeMediaSupported) {
            emitLifecycle("error", "session_verification_failed", "error", "Backend does not support realtime media required by this runtime.");
            socket.close(1002, "Realtime media unsupported");
            return;
          }
          currentDeviceId = deviceId;
          if (folders && !syncTimer) {
            if (protocolFeatures.includes("code_folder_registration_v1")) {
              await syncFolders();
              if (socket.readyState !== WebSocketCtor.OPEN) return;
              syncTimer = setInterval(() => void syncFolders(), 15000);
              syncTimer.unref();
            } else logger.warn("The server does not support automatic Code folder registration.");
          }
          await options.onDeviceRegistered?.(deviceId);
          await realtimeMediaManager?.reportCurrentState();
          emitLifecycle("registered", "normal", "info", "Local agent registered connected device.", { deviceId });
          logger.info(`Local agent registered connected device ${deviceId}`);
          eventDeliveryController.connect(envelope => {
            if (socket.readyState !== WebSocketCtor.OPEN) return false;
            socket.send(JSON.stringify({ type: "device_event", ...envelope }));
            return true;
          });
          if (artifactTransferSupported) {
            void artifactPublisher.resumePending().catch(() => {
              logger.warn("Pending connected-device artifact recovery was deferred.");
            });
          }
        }
        return;
      }

      if (parsedMessage?.type === "device_event_ack") {
        eventDeliveryController.acknowledge(parsedMessage.payload);
        return;
      }

      if (parsedMessage?.type === "artifact_control") {
        const control = decodeWebSocketControl(parsedMessage, "artifact");
        if (!control) return;
        if (control.type === "artifact_control") artifactControlHandlers.forEach(handler => handler(control));
        return;
      }

      if (typeof parsedMessage?.type === "string" && parsedMessage.type.startsWith("realtime_media_")) {
        const control = decodeWebSocketControl(parsedMessage, "realtime-media");
        if (!control) return;
        try {
          if (control.type === "realtime_media_start") {
            await runRealtimeMediaHandlers(realtimeMediaStartHandlers, control);
          } else if (control.type === "realtime_media_lease") {
            await runRealtimeMediaHandlers(realtimeMediaLeaseHandlers, control);
          } else if (control.type === "realtime_media_stop") {
            await runRealtimeMediaHandlers(realtimeMediaStopHandlers, control);
          }
        } catch {
          reportRejectedControl("realtime-media", true);
        }
        return;
      }

      if (parsedMessage?.type === "local_agent_capability_update_ack") {
        handleCapabilityRefreshAck(parsedMessage.payload);
        return;
      }

      if (parsedMessage?.type === "error") {
        const errorMessage = typeof parsedMessage.data === "string"
          ? parsedMessage.data
          : "Backend reported a local-agent protocol error.";
        emitLifecycle("error", inferBackendProtocolReason(errorMessage), "warn", errorMessage);
        logger.warn(errorMessage);
        return;
      }

      emitLifecycle("error", "malformed_message", "warn", "Invalid local agent action message received from backend.");
      socket.send(JSON.stringify({
        id: typeof parsedMessage?.id === "string" ? parsedMessage.id : "",
        action: typeof parsedMessage?.action === "string" ? parsedMessage.action : "unknown",
        success: false,
        error: "Invalid local agent action message: expected string id and action",
      } satisfies ActionResponse));
      return;
    }

    logger.info(`Local agent action received: ${parsedMessage.action}`);
    const sendResp = (resp: ActionResponse) => {
      if (!resp.success) {
        emitLifecycle("error", inferActionFailureReason(resp.error), "warn", `Local agent action failed: ${resp.action}`, {
          action: resp.action,
        });
      }
      socket.send(JSON.stringify(resp));
    };
    const actionController = new AbortController();
    activeActions.add(actionController);
    try {
      await core.handleMessage(parsedMessage, {
        sendResp,
        env: { ...env, abortSignal: actionController.signal },
        artifacts: {
          publish: input => artifactPublisher.publish({
            ...input,
            parent: input.parent ?? { type: "command", id: parsedMessage.id },
            signal: input.signal ?? actionController.signal,
          }),
        },
      });
    } finally {
      activeActions.delete(actionController);
    }
  });

  socket.on("close", (code, reason) => {
    folders?.clear();
    clearInterval(syncTimer);
    renewal.abort();
    clearTimeout(renewalTimer);
    eventDeliveryController.disconnect();
    stopHeartbeat();
    stopCapabilityRetry();
    // Only transport interruptions qualify for resuming a signed download.
    // Explicit stop, policy and authentication closures drop pending files.
    const interrupted = [1001, 1005, 1006, 1011, 1012, 1013, 1014].includes(code);
    abortActiveActions(interrupted && options.codeConfig ? new InterruptedRange("Device disconnected") : undefined);
    releaseRealtimeMedia();
    const reasonText = reason?.toString();
    const details = code || reasonText
      ? ` (code=${code}${reasonText ? `, reason=${reasonText}` : ""})`
      : "";
    logger.info(`Local agent WebSocket connection closed${details}`);
    emitLifecycle("disconnected", inferCloseReason(code, reasonText), code === 1000 ? "info" : "warn", "Local agent WebSocket connection closed.", {
      code,
      reason: reasonText,
    });
    if (options.exitOnClose) {
      process.exit(0);
    }
  });

  const emitDeviceEvent = (event: DeviceEventInput): boolean => {
    try {
      return eventDeliveryController.emit(event);
    } catch {
      emitLifecycle("error", "malformed_message", "warn", "Device event dropped because its envelope is invalid.", { event: event.event });
      return false;
    }
  };

  const refreshCapabilities = (snapshot: LocalAgentCapabilitySnapshot): boolean => {
    if (!isValidCapabilitySnapshotMetadata(snapshot)) {
      emitLifecycle("error", "malformed_message", "warn", "Capability refresh skipped because snapshot metadata is missing or invalid.");
      logger.warn("Local agent capability refresh skipped because snapshot metadata is missing or invalid.");
      return false;
    }

    if (!runtimeCapabilities.codeOnly) supportedActions = snapshot.supportedActions ?? supportedActions;
    actionDescriptors = snapshot.actionDescriptors === undefined
      ? listRuntimeActionDescriptors(actionDescriptors, supportedActions)
      : listRuntimeActionDescriptors(snapshot.actionDescriptors, supportedActions);
    actionAvailability = snapshot.actionAvailability === undefined
      ? normalizeActionAvailability(actionAvailability, supportedActions)
      : normalizeActionAvailability(snapshot.actionAvailability, supportedActions);
    supportedEvents = snapshot.supportedEvents === undefined
      ? supportedEvents
      : normalizeSupportedEvents(snapshot.supportedEvents);
    eventDescriptors = snapshot.eventDescriptors === undefined
      ? listRuntimeEventDescriptors(eventDescriptors, supportedEvents)
      : listRuntimeEventDescriptors(snapshot.eventDescriptors, supportedEvents);
    eventDeliveryController.updateDescriptors(eventDescriptors);
    components = snapshot.components ?? components;

    pendingCapabilitySnapshot = {
      ...snapshot,
      supportedActions,
      actionDescriptors,
      actionAvailability,
      supportedEvents,
      eventDescriptors,
      components,
    };
    capabilityRetryAttempt = 0;
    stopCapabilityRetry();
    return sendPendingCapabilitySnapshot("initial");
  };

  const sendPendingCapabilitySnapshot = (reason: "initial" | "retry"): boolean => {
    if (!pendingCapabilitySnapshot || !isValidCapabilitySnapshotMetadata(pendingCapabilitySnapshot)) {
      return false;
    }

    if (socket.readyState !== WebSocketCtor.OPEN) {
      emitLifecycle("error", "websocket_closed", "debug", "Capability refresh skipped because local-agent WebSocket is not connected.");
      return false;
    }

    const snapshot = pendingCapabilitySnapshot;
    const message = JSON.stringify({
      type: "local_agent_capability_update",
      payload: {
        snapshotVersion: snapshot.snapshotVersion,
        correlationId: snapshot.correlationId,
        supportedActions: snapshot.supportedActions,
        actionDescriptors: snapshot.actionDescriptors,
        actionAvailability: snapshot.actionAvailability,
        supportedEvents: snapshot.supportedEvents,
        eventDescriptors: snapshot.eventDescriptors,
        components: snapshot.components,
        realtimeMediaSources: snapshot.realtimeMediaSources,
      },
    });
    try {
      socket.send(message, (error) => {
        if (error) {
          logger.warn(`Local agent capability refresh send failed: ${error.message}`);
          emitLifecycle("error", "websocket_closed", "warn", "Capability refresh send failed; retry will continue.", {
            snapshotVersion: snapshot.snapshotVersion,
            error: error.message,
          });
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`Local agent capability refresh send failed: ${message}`);
      emitLifecycle("error", "websocket_closed", "warn", "Capability refresh send failed; retry will continue.", {
        snapshotVersion: snapshot.snapshotVersion,
        error: message,
      });
      scheduleCapabilityRetry();
      return false;
    }
    logger.info(`Local agent capability refresh ${reason === "retry" ? "retried" : "sent"}: version=${snapshot.snapshotVersion}, correlationId=${snapshot.correlationId}, actions=${snapshot.supportedActions?.length ?? 0}, availability=${snapshot.actionAvailability?.length ?? 0}, components=${snapshot.components?.length ?? 0}`);
    scheduleCapabilityRetry();
    return true;
  };

  const scheduleCapabilityRetry = () => {
    stopCapabilityRetry();
    if (!pendingCapabilitySnapshot) {
      return;
    }

    capabilityRetryAttempt += 1;
    const delayMs = calculateCapabilityRetryDelay(capabilityRetryAttempt);
    capabilityRetryTimer = setTimeout(() => {
      capabilityRetryTimer = undefined;
      sendPendingCapabilitySnapshot("retry");
    }, delayMs);
  };

  const stopCapabilityRetry = () => {
    if (capabilityRetryTimer) {
      clearTimeout(capabilityRetryTimer);
      capabilityRetryTimer = undefined;
    }
  };

  const handleCapabilityRefreshAck = (payload: unknown) => {
    if (typeof payload !== "object" || payload === null) {
      logger.warn("Local agent capability refresh ack ignored because payload was malformed.");
      return;
    }

    const ack = payload as Record<string, unknown>;
    const snapshotVersion = typeof ack.snapshotVersion === "number" ? ack.snapshotVersion : undefined;
    const correlationId = typeof ack.correlationId === "string" ? ack.correlationId : undefined;
    const status = typeof ack.status === "string" ? ack.status : "accepted";
    const acceptedAt = typeof ack.acceptedAt === "string" ? ack.acceptedAt : undefined;

    if (!pendingCapabilitySnapshot) {
      logger.info(`Local agent capability refresh ack ignored because no snapshot is pending: version=${snapshotVersion ?? "unknown"}`);
      return;
    }

    if (snapshotVersion !== pendingCapabilitySnapshot.snapshotVersion || correlationId !== pendingCapabilitySnapshot.correlationId) {
      logger.info(`Local agent capability refresh stale ack ignored: ackVersion=${snapshotVersion ?? "unknown"}, pendingVersion=${pendingCapabilitySnapshot.snapshotVersion}`);
      return;
    }

    stopCapabilityRetry();
    const pendingVersion = pendingCapabilitySnapshot.snapshotVersion;
    pendingCapabilitySnapshot = undefined;
    capabilityRetryAttempt = 0;
    logger.info(`Local agent capability refresh ${status}: version=${pendingVersion}${acceptedAt ? `, acceptedAt=${acceptedAt}` : ""}.`);
  };

  return {
    sessionId: options.sessionId,
    rootDir,
    allowedRoots,
    workingDirectory,
    permissions,
    socket,
    artifacts: artifactPublisher,
    emitDeviceEvent,
    refreshCapabilities,
    onClose: handler => socket.once("close", (code, reason) => handler(code, reason?.toString())),
    stop: () => {
      emitLifecycle("disconnecting", "normal", "info", "Stopping local agent.");
      stopHeartbeat();
      stopCapabilityRetry();
      abortActiveActions();
      releaseRealtimeMedia();
      socket.close();
      if (ownsEventDeliveryController) eventDeliveryController.stop();
      emitLifecycle("stopped", "normal", "info", "Local agent stopped.");
    },
  };
}

async function activateMqttDeviceCredential(options: {
  backendApiUrl: string;
  sessionId: string;
  deviceKey?: string;
}): Promise<void> {
  if (!options.deviceKey) {
    throw new LocalAgentRuntimeError("MQTT transport requires its enrolled management credential", "auth_failed", "error");
  }
  let response: Response;
  try {
    response = await fetch(buildActivateMqttCredentialUrl(options.backendApiUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.deviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sessionId: options.sessionId }),
    });
  } catch (error: any) {
    throw new LocalAgentRuntimeError(
      "Backend unreachable while activating MQTT credential",
      "backend_unreachable",
      "error",
      { cause: error },
    );
  }
  if (!response.ok) {
    throw new LocalAgentRuntimeError(
      `MQTT credential activation failed: ${response.status} ${response.statusText}`,
      response.status === 401 || response.status === 403 ? "auth_failed" : "session_verification_failed",
      response.status === 401 || response.status === 403 ? "warn" : "error",
      { status: response.status, statusText: response.statusText },
    );
  }
}

async function startMqttLocalAgent(options: StartLocalAgentOptions): Promise<LocalAgentRuntime> {
  const logger = options.logger ?? defaultLogger;
  if (!options.commandJournal) {
    throw new LocalAgentRuntimeError(
      "MQTT local-agent transport requires a durable per-instance command journal",
      "invalid_configuration",
    );
  }
  let currentDeviceId = options.deviceId;
  const emitLifecycle = createLifecycleEmitter(options, logger, () => currentDeviceId);
  emitLifecycle("starting", "normal", "info", "Local agent starting with MQTT transport.");
  const allowedRoots = resolveAllowedRoots(options);
  const workingDirectory = resolveWorkingDirectory(allowedRoots, options.workingDirectory, options.rootDir);
  const permissions = normalizePermissions(options.permissions);
  const rootDir = allowedRoots[0] === "*" ? workingDirectory : allowedRoots[0];
  const runtimeCapabilities = await prepareRuntimeCapabilities(options, permissions, logger);
  const { core, displayBackend, ownsEventDeliveryController, eventDeliveryController } = runtimeCapabilities;
  let { supportedActions, actionDescriptors, actionAvailability, supportedEvents, eventDescriptors } = runtimeCapabilities;
  let components = options.components;
  const env: ActionEnvironment = {
    rootDir,
    allowedRoots,
    workingDirectory,
    permissions,
    shell: options.shell,
    displayBackend,
  };
  const activeActions = new Map<string, AbortController>();
  const inFlightCommands = new Map<string, InFlightDeviceCommand>();
  const commandJournal = options.commandJournal ? new DeviceCommandJournal(options.commandJournal) : undefined;
  const closeHandlers: Array<(code?: number, reason?: string) => void> = [];
  let connected = true;
  let heartbeatSequence = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let helloRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let helloRetryAttempt = 0;
  let registrationAcknowledged = false;
  let credentialActivated = false;
  let capabilityRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let capabilityRetryAttempt = 0;
  let pendingCapabilitySnapshot: LocalAgentCapabilitySnapshot | undefined;

  if (!options.runtimeTransport && !options.mqtt) {
    throw new LocalAgentRuntimeError("MQTT transport configuration is required", "auth_failed");
  }
  const transport = options.runtimeTransport ?? createMqttDeviceTransport({
    ...options.mqtt!,
    sessionId: options.sessionId,
  });
  emitLifecycle("connecting", "normal", "info", "Connecting local-agent MQTT transport.");
  let session: ConnectedDeviceTransportSession;
  try {
    session = await transport.connect();
  } catch (error) {
    emitLifecycle("error", "backend_unreachable", "error", getSafeErrorMessage(error));
    throw error;
  }
  const artifactPublisher = new DeviceArtifactPublisher({
    channel: session.artifacts,
    storageDirectory: options.artifactDelivery?.storageDirectory,
    maximumPendingTransfers: options.artifactDelivery?.maximumPendingTransfers,
    inlineThresholdBytes: options.artifactDelivery?.inlineThresholdBytes,
    chunkBytes: Math.min(
      options.artifactDelivery?.chunkBytes ?? 128 * 1024,
      options.mqtt?.maximumPacketBytes
        ? Math.max(4 * 1024, options.mqtt.maximumPacketBytes - 512)
        : 128 * 1024,
    ),
  });
  const hello: LocalAgentHelloPayload = {
    sessionId: options.sessionId,
    deviceId: options.deviceId,
    deviceName: options.deviceName ?? os.hostname(),
    deviceKind: options.deviceKind,
    identityMode: options.identityMode,
    transport: "mqtt",
    physicalLink: options.physicalLink,
    parentDeviceId: options.parentDeviceId,
    gatewayDeviceId: options.gatewayDeviceId,
    components,
    platform: process.platform,
    allowedRoots,
    workingDirectory,
    permissions,
    runtime: options.runtimeMetadata ? { ...options.runtimeMetadata, displayBackend: displayBackend.name } : undefined,
    client: { kind: "local-agent", version: CLIENT_VERSION },
    supportedActions,
    actionDescriptors,
    actionAvailability,
    supportedEvents,
    eventDescriptors,
    realtimeMediaSources: options.realtimeMedia?.sources.map(source => source.descriptor),
    protocol: { version: 1, features: ["device_event_ack", "command_deduplication", "command_cancellation_ack", "artifact_transfer_v1", "realtime_media_v1"] },
    eventDeliveryHealth: eventDeliveryController.getHealth(),
  };
  const suppliedRealtimeMediaManager = options.realtimeMedia?.manager;
  const realtimeMediaManager = options.realtimeMedia?.sources.length
    ? suppliedRealtimeMediaManager ?? new DeviceRealtimeMediaManager(
      session.realtimeMedia,
      options.realtimeMedia.sources,
      logger,
      options.realtimeMedia.maximumLeaseMs,
      options.realtimeMedia.journalStorageDirectory,
    )
    : undefined;
  const releaseRealtimeMedia = createRealtimeMediaRelease(
    suppliedRealtimeMediaManager,
    realtimeMediaManager,
    session.realtimeMedia,
  );

  const stopHelloRetry = () => {
    if (helloRetryTimer) clearTimeout(helloRetryTimer);
    helloRetryTimer = undefined;
  };
  const scheduleHelloRetry = () => {
    stopHelloRetry();
    if (!connected || registrationAcknowledged) return;
    helloRetryAttempt += 1;
    helloRetryTimer = setTimeout(() => {
      helloRetryTimer = undefined;
      void sendHelloUntilRegistered("retry");
    }, calculateRegistrationRetryDelay(helloRetryAttempt));
  };

  const stopCapabilityRetry = () => {
    if (capabilityRetryTimer) clearTimeout(capabilityRetryTimer);
    capabilityRetryTimer = undefined;
  };
  const scheduleCapabilityRetry = () => {
    stopCapabilityRetry();
    if (!pendingCapabilitySnapshot || !connected) return;
    capabilityRetryAttempt += 1;
    capabilityRetryTimer = setTimeout(() => {
      capabilityRetryTimer = undefined;
      void sendPendingCapabilitySnapshot("retry");
    }, calculateCapabilityRetryDelay(capabilityRetryAttempt));
  };
  const sendPendingCapabilitySnapshot = async (reason: "initial" | "retry"): Promise<boolean> => {
    if (!pendingCapabilitySnapshot || !isValidCapabilitySnapshotMetadata(pendingCapabilitySnapshot) || !connected) return false;
    const snapshot = pendingCapabilitySnapshot;
    try {
      await session.lifecycle.sendCapabilitySnapshot(snapshot);
      logger.info(`Local agent MQTT capability refresh ${reason === "retry" ? "retried" : "sent"}: version=${snapshot.snapshotVersion}, correlationId=${snapshot.correlationId}`);
      scheduleCapabilityRetry();
      return true;
    } catch (error) {
      logger.warn(`Local agent MQTT capability refresh failed: ${getSafeErrorMessage(error)}`);
      scheduleCapabilityRetry();
      return false;
    }
  };

  session.lifecycle.onRegistered(async payload => {
    if (registrationAcknowledged) return;
    const deviceId = typeof payload.deviceId === "string" ? payload.deviceId : undefined;
    if (!deviceId) return;
    const compatibilityError = mqttRegistrationCompatibilityError(
      payload,
      eventDeliveryController.requiresAcknowledgments,
      realtimeMediaManager != null,
    );
    if (compatibilityError) {
      emitLifecycle("error", compatibilityError.reason, "error", compatibilityError.message);
      await session.close();
      return;
    }
    registrationAcknowledged = true;
    helloRetryAttempt = 0;
    stopHelloRetry();
    if (!credentialActivated) {
      try {
        await activateMqttDeviceCredential(options);
      } catch (error) {
        registrationAcknowledged = false;
        emitLifecycle("error", getRuntimeErrorReason(error), getRuntimeErrorSeverity(error), getSafeErrorMessage(error), getRuntimeErrorDetails(error));
        await session.close();
        return;
      }
      credentialActivated = true;
      await options.onDeviceRegistered?.(deviceId);
    }
    currentDeviceId = deviceId;
    eventDeliveryController.connect((envelope, signal) => {
      if (!connected) return false;
      return session.events.send(envelope, signal).catch(error => {
        if (!signal.aborted) logger.warn(`MQTT device event publish failed: ${getSafeErrorMessage(error)}`);
        return false;
      });
    });
    if (hasProtocolFeature(payload, "artifact_transfer_v1")) {
      if (typeof payload.artifactChunkBytes === "number") {
        artifactPublisher.setMaximumChunkBytes(payload.artifactChunkBytes);
      }
      void artifactPublisher.resumePending().catch(() => {
        logger.warn("Pending connected-device artifact recovery was deferred.");
      });
    }
    await realtimeMediaManager?.reportCurrentState();
    emitLifecycle("registered", "normal", "info", "Local agent registered connected device over MQTT.", { deviceId });
  });
  session.events.onAcknowledgment(ack => eventDeliveryController.acknowledge(ack));
  session.lifecycle.onCapabilityAcknowledgment(payload => {
    if (!pendingCapabilitySnapshot) return;
    if (payload.snapshotVersion !== pendingCapabilitySnapshot.snapshotVersion || payload.correlationId !== pendingCapabilitySnapshot.correlationId) return;
    stopCapabilityRetry();
    pendingCapabilitySnapshot = undefined;
    capabilityRetryAttempt = 0;
  });
  session.lifecycle.onProtocolError(message => {
    emitLifecycle("error", inferBackendProtocolReason(message), "warn", message);
  });
  session.lifecycle.onConnectivityChanged(isConnected => {
    connected = isConnected;
    if (isConnected) {
      registrationAcknowledged = false;
      helloRetryAttempt = 0;
      emitLifecycle("connecting", "normal", "info", "MQTT transport reconnected; re-registering device session.");
      sendHelloUntilRegistered("reconnect").catch(error => {
        logger.warn(`Local agent MQTT reconnect hello failed: ${getSafeErrorMessage(error)}`);
      });
      return;
    }
    registrationAcknowledged = false;
    stopHelloRetry();
    eventDeliveryController.disconnect();
    const interruption = options.codeConfig ? new InterruptedRange("Broker disconnected") : undefined;
    for (const controller of activeActions.values()) controller.abort(interruption);
    activeActions.clear();
    emitLifecycle("disconnected", "backend_unreachable", "warn", "Local-agent MQTT broker connection was interrupted.");
  });
  session.commands.onCancellation(async (commandId, commandHash) => {
    const cancellation = commandJournal?.cancel(commandId, commandHash) ?? { status: "applied" as const };
    if (cancellation.status === "conflict") {
      await session.commands.sendCancellationAcknowledgment(commandId, commandHash, "conflict");
      return;
    }
    if (cancellation.status === "already_terminal") {
      await session.commands.sendCancellationAcknowledgment(commandId, commandHash, "already_terminal");
      return;
    }
    activeActions.get(commandId)?.abort(new Error("Connected-device command was canceled"));
    await session.commands.sendCancellationAcknowledgment(commandId, commandHash, "applied");
  });
  const commandContext: MqttCommandContext = {
    session,
    core,
    env,
    activeActions,
    inFlightCommands,
    emitLifecycle,
    logger,
    commandJournal,
    artifactPublisher,
  };
  session.commands.onCommand(command => handleMqttCommand(command, commandContext));
  session.onClose((code, reason) => {
    connected = false;
    eventDeliveryController.disconnect();
    stopCapabilityRetry();
    stopHelloRetry();
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    for (const controller of activeActions.values()) controller.abort();
    activeActions.clear();
    releaseRealtimeMedia();
    emitLifecycle("disconnected", "transport_closed", "warn", "Local-agent MQTT connection closed.", { code, reason });
    closeHandlers.forEach(handler => handler(code, reason));
  });

  async function sendHelloUntilRegistered(reason: "initial" | "retry" | "reconnect"): Promise<void> {
    if (!connected || registrationAcknowledged) return;
    try {
      await session.lifecycle.sendHello(hello);
      if (reason === "retry") logger.info("Local agent MQTT registration acknowledgment is pending; hello was retried.");
    } catch (error) {
      logger.warn(`Local agent MQTT hello publish failed: ${getSafeErrorMessage(error)}`);
    }
    scheduleHelloRetry();
  }
  await sendHelloUntilRegistered("initial");
  emitLifecycle("connected", "normal", "info", "Local agent MQTT transport connected.");
  heartbeatTimer = setInterval(() => {
    if (!registrationAcknowledged) return;
    const timestamp = new Date().toISOString();
    session.lifecycle.sendHeartbeat({
      deviceId: currentDeviceId ?? null,
      sessionId: options.sessionId,
      timestamp,
      sequence: ++heartbeatSequence,
      eventDeliveryHealth: toEventDeliveryHealthJson(eventDeliveryController.getHealth()),
    }).catch(error => logger.warn(`MQTT heartbeat publish failed: ${getSafeErrorMessage(error)}`));
  }, options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS);

  const refreshCapabilities = (snapshot: LocalAgentCapabilitySnapshot): boolean => {
    if (!isValidCapabilitySnapshotMetadata(snapshot)) return false;
    if (!runtimeCapabilities.codeOnly) supportedActions = snapshot.supportedActions ?? supportedActions;
    actionDescriptors = snapshot.actionDescriptors === undefined
      ? listRuntimeActionDescriptors(actionDescriptors, supportedActions)
      : listRuntimeActionDescriptors(snapshot.actionDescriptors, supportedActions);
    actionAvailability = snapshot.actionAvailability === undefined
      ? normalizeActionAvailability(actionAvailability, supportedActions)
      : normalizeActionAvailability(snapshot.actionAvailability, supportedActions);
    supportedEvents = snapshot.supportedEvents === undefined ? supportedEvents : normalizeSupportedEvents(snapshot.supportedEvents);
    eventDescriptors = snapshot.eventDescriptors === undefined
      ? listRuntimeEventDescriptors(eventDescriptors, supportedEvents)
      : listRuntimeEventDescriptors(snapshot.eventDescriptors, supportedEvents);
    eventDeliveryController.updateDescriptors(eventDescriptors);
    components = snapshot.components ?? components;
    pendingCapabilitySnapshot = { ...snapshot, supportedActions, actionDescriptors, actionAvailability, supportedEvents, eventDescriptors, components };
    capabilityRetryAttempt = 0;
    sendPendingCapabilitySnapshot("initial").catch(error => {
      logger.warn(`MQTT capability snapshot publish failed: ${getSafeErrorMessage(error)}`);
    });
    return true;
  };

  return {
    sessionId: options.sessionId,
    rootDir,
    allowedRoots,
    workingDirectory,
    permissions,
    transportSession: session,
    artifacts: artifactPublisher,
    emitDeviceEvent: event => {
      try { return eventDeliveryController.emit(event); }
      catch { return false; }
    },
    refreshCapabilities,
    onClose: handler => { closeHandlers.push(handler); },
    stop: () => {
      connected = false;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      stopCapabilityRetry();
      stopHelloRetry();
      for (const controller of activeActions.values()) controller.abort();
      activeActions.clear();
      releaseRealtimeMedia();
      eventDeliveryController.disconnect();
      if (ownsEventDeliveryController) eventDeliveryController.stop();
      session.close().catch(error => {
        logger.warn(`MQTT transport shutdown failed: ${getSafeErrorMessage(error)}`);
      });
      emitLifecycle("stopped", "normal", "info", "Local agent stopped.");
    },
  };
}

async function runRealtimeMediaHandlers<T>(
  handlers: Array<(message: T) => void | Promise<void>>,
  message: T,
): Promise<void> {
  for (const handler of handlers) await handler(message);
}

function hasProtocolFeature(payload: JsonObject, feature: string): boolean {
  return Array.isArray(payload.features) && payload.features.includes(feature);
}

function mqttRegistrationCompatibilityError(
  payload: JsonObject,
  eventAcknowledgmentsRequired: boolean,
  realtimeMediaRequired: boolean,
): { reason: LocalAgentLifecycleReason; message: string } | undefined {
  const eventAcknowledgmentsSupported = payload.eventAcknowledgments === true || hasProtocolFeature(payload, "device_event_ack");
  if (eventAcknowledgmentsRequired && !eventAcknowledgmentsSupported) {
    return { reason: "device_event_delivery_failed", message: "Backend does not support acknowledged device events required by this runtime." };
  }
  if (!hasProtocolFeature(payload, "command_cancellation_ack")) {
    return { reason: "session_verification_failed", message: "Backend does not support acknowledged MQTT command cancellation required by this runtime." };
  }
  if (realtimeMediaRequired && !hasProtocolFeature(payload, "realtime_media_v1")) {
    return { reason: "session_verification_failed", message: "Backend does not support realtime media required by this runtime." };
  }
  return undefined;
}

interface MqttCommandContext {
  session: ConnectedDeviceTransportSession;
  core: ActionExecutorCore;
  env: ActionEnvironment;
  activeActions: Map<string, AbortController>;
  inFlightCommands: Map<string, InFlightDeviceCommand>;
  emitLifecycle: ReturnType<typeof createLifecycleEmitter>;
  logger: LocalAgentLogger;
  commandJournal?: DeviceCommandJournal;
  artifactPublisher?: DeviceArtifactPublisher;
}

async function handleMqttCommand(command: RuntimeDeviceCommand, context: MqttCommandContext): Promise<void> {
  const { session, inFlightCommands, logger, commandJournal } = context;
  if (command.expiresAt && Date.parse(command.expiresAt) <= Date.now()) {
    await session.commands.sendResult({ id: command.id, action: command.action, success: false, error: "Command expired before execution" }, command.commandHash);
    return;
  }
  const commandHash = command.commandHash ?? "0".repeat(64);
  const inFlight = inFlightCommands.get(command.id);
  if (inFlight) {
    if (inFlight.commandHash !== commandHash) {
      await session.commands.sendResult({ id: command.id, action: command.action, success: false, error: "Command ID was reused with different content" }, commandHash);
      return;
    }
    const response = await inFlight.completion;
    await session.commands.sendResult(response, commandHash);
    return;
  }
  const claim = commandJournal?.claim(command.id, commandHash) ?? { status: "claimed" as const };
  if (claim.status === "terminal") {
    await session.commands.sendResult(claim.response, commandHash);
    return;
  }
  if (claim.status === "outcome_unknown") {
    await session.commands.sendResult({ id: command.id, action: command.action, success: false, error: "Command outcome is unknown after an interrupted execution" }, commandHash, "outcome_unknown");
    return;
  }
  if (claim.status === "conflict") {
    await session.commands.sendResult({ id: command.id, action: command.action, success: false, error: "Command ID was reused with different content" }, commandHash);
    return;
  }
  const completion = executeMqttCommand(command, commandHash, context);
  inFlightCommands.set(command.id, { commandHash, completion });
  try {
    const response = await completion;
    await session.commands.sendResult(response, commandHash);
  } catch (error) {
    logger.warn(`MQTT command execution failed: ${getSafeErrorMessage(error)}`);
  } finally {
    if (inFlightCommands.get(command.id)?.completion === completion) inFlightCommands.delete(command.id);
  }
}

interface InFlightDeviceCommand {
  commandHash: string;
  completion: Promise<ActionResponse>;
}

async function executeMqttCommand(
  command: RuntimeDeviceCommand,
  commandHash: string,
  context: MqttCommandContext,
): Promise<ActionResponse> {
  const { session, core, env, activeActions, emitLifecycle, commandJournal, artifactPublisher } = context;
  await session.commands.sendReceipt(command.id);
  const controller = new AbortController();
  const deadlineTimer = command.expiresAt
    ? setTimeout(() => controller.abort(), Math.max(0, Date.parse(command.expiresAt) - Date.now()))
    : undefined;
  activeActions.set(command.id, controller);
  try {
    let terminalResponse: ActionResponse | undefined;
    await core.handleMessage({ id: command.id, action: command.action, payload: command.payload }, {
      sendResp: response => {
        if (!response.success) emitLifecycle("error", inferActionFailureReason(response.error), "warn", `Local agent action failed: ${response.action}`);
        terminalResponse = commandJournal?.complete(command.id, commandHash, response) ?? response;
      },
      env: { ...env, abortSignal: controller.signal },
      artifacts: artifactPublisher ? {
        publish: input => artifactPublisher.publish({
          ...input,
          parent: input.parent ?? { type: "command", id: command.id },
          signal: input.signal ?? controller.signal,
        }),
      } : undefined,
    });
    if (!terminalResponse) throw new Error("Device command completed without a terminal response");
    return terminalResponse;
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    activeActions.delete(command.id);
  }
}

class LocalAgentRuntimeError extends Error {
  constructor(
    message: string,
    readonly reason: LocalAgentLifecycleReason,
    readonly severity: LocalAgentLifecycleSeverity = "error",
    readonly details?: Record<string, string | number | boolean | undefined> & { cause?: unknown },
  ) {
    super(message);
    this.name = "LocalAgentRuntimeError";
  }
}

function createLifecycleEmitter(
  options: StartLocalAgentOptions,
  logger: LocalAgentLogger,
  getDeviceId: () => string | undefined,
) {
  return (
    state: LocalAgentLifecycleState,
    reason: LocalAgentLifecycleReason,
    severity: LocalAgentLifecycleSeverity,
    message: string,
    details?: Record<string, string | number | boolean | undefined>,
  ) => {
    const event: LocalAgentLifecycleEvent = {
      state,
      reason,
      severity,
      message,
      timestamp: new Date().toISOString(),
      sessionId: options.sessionId,
      deviceId: getDeviceId(),
      details,
    };

    try {
      const result = options.onLifecycleEvent?.(event);
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch((error: any) => {
          logger.warn(`Local agent lifecycle callback failed: ${error?.message ?? String(error)}`);
        });
      }
    } catch (error: any) {
      logger.warn(`Local agent lifecycle callback failed: ${error?.message ?? String(error)}`);
    }
  };
}

function toEventDeliveryHealthJson(health: DeviceEventDeliveryHealth): JsonObject {
  return {
    pendingCount: health.pendingCount,
    pendingBytes: health.pendingBytes,
    overflowed: health.overflowed,
    ...(health.oldestPendingAgeMs === undefined ? {} : { oldestPendingAgeMs: health.oldestPendingAgeMs }),
  };
}

function mapVerifyFailureReason(status: number): LocalAgentLifecycleReason {
  if (status === 401 || status === 403) return "auth_failed";
  if (status === 404 || status === 410) return "session_expired";
  return "session_verification_failed";
}

function getRuntimeErrorReason(error: unknown): LocalAgentLifecycleReason {
  return error instanceof LocalAgentRuntimeError ? error.reason : "unknown";
}

function getRuntimeErrorSeverity(error: unknown): LocalAgentLifecycleSeverity {
  return error instanceof LocalAgentRuntimeError ? error.severity : "error";
}

function getRuntimeErrorDetails(error: unknown): Record<string, string | number | boolean | undefined> | undefined {
  if (!(error instanceof LocalAgentRuntimeError)) return undefined;
  const { cause, ...details } = error.details ?? {};
  return Object.keys(details).length > 0 ? details : undefined;
}

function getSafeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function inferBackendProtocolReason(message: string): LocalAgentLifecycleReason {
  const lower = message.toLowerCase();
  if (lower.includes("revoked")) return "device_revoked";
  if (lower.includes("permission")) return "permission_denied";
  return "unknown";
}

function inferActionFailureReason(error?: string): LocalAgentLifecycleReason {
  const lower = (error ?? "").toLowerCase();
  if (lower.includes("permission denied") || lower.includes("does not allow")) return "permission_denied";
  return "action_failed";
}

function inferCloseReason(code: number, reason?: string): LocalAgentLifecycleReason {
  const lower = (reason ?? "").toLowerCase();
  if (code === 1000) return "normal";
  if (code === 4003) return "auth_failed";
  if (lower.includes("revoked")) return "device_revoked";
  if (lower.includes("registration failed")) return "device_revoked";
  if (code === 1008 && reason === "Review Code folder access") return "invalid_configuration";
  return "websocket_closed";
}

function isActionMessage(value: unknown): value is { id: string; action: string; payload?: unknown } {
  return typeof value === "object"
    && value !== null
    && typeof (value as { id?: unknown }).id === "string"
    && typeof (value as { action?: unknown }).action === "string";
}

function formatDurationSeconds(milliseconds: number): string {
  const seconds = milliseconds / 1000;
  return Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(1)}s`;
}

function listRegisteredActions(core: ActionExecutorCore): string[] | undefined {
  const maybeListActions = (core as { listActions?: () => string[] }).listActions;
  return typeof maybeListActions === "function" ? maybeListActions.call(core) : undefined;
}

function listRuntimeSupportedActions(core: ActionExecutorCore, supportedDisplayActions: string[]): string[] | undefined {
  const registeredActions = listRegisteredActions(core);
  if (!registeredActions) {
    return undefined;
  }

  const guiActions = new Set<string>(DISPLAY_GUI_ACTIONS);
  const displayActions = new Set<string>(supportedDisplayActions);
  return registeredActions.filter(action => !guiActions.has(action) || displayActions.has(action));
}

function listActionDescriptors(core: ActionExecutorCore): DeviceActionDescriptor[] | undefined {
  const maybeListActionDescriptors = (core as { listActionDescriptors?: () => DeviceActionDescriptor[] }).listActionDescriptors;
  return typeof maybeListActionDescriptors === "function" ? maybeListActionDescriptors.call(core) : undefined;
}

function listRuntimeActionDescriptors(descriptors: DeviceActionDescriptor[] | undefined, supportedActions?: string[]): DeviceActionDescriptor[] | undefined {
  if (descriptors === undefined) {
    return undefined;
  }

  if (descriptors.length === 0) {
    return [];
  }

  if (supportedActions !== undefined && supportedActions.length === 0) {
    return [];
  }

  if (!supportedActions?.length) {
    return descriptors;
  }

  const supported = new Set(supportedActions);
  const filtered = descriptors.filter(descriptor => supported.has(descriptor.action));
  return filtered;
}

function normalizeSupportedEvents(events?: string[]): string[] | undefined {
  if (events === undefined) {
    return undefined;
  }

  const normalized = [...new Set(events.filter(event => typeof event === "string" && event.trim()).map(event => event.trim()))].sort();
  return normalized;
}

function isValidCapabilitySnapshotMetadata(snapshot: LocalAgentCapabilitySnapshot): snapshot is LocalAgentCapabilitySnapshot & { snapshotVersion: number; correlationId: string } {
  const snapshotVersion = snapshot.snapshotVersion;
  const correlationId = snapshot.correlationId;
  return typeof snapshotVersion === "number"
    && Number.isInteger(snapshotVersion)
    && snapshotVersion > 0
    && typeof correlationId === "string"
    && correlationId.length > 0
    && correlationId.length <= 120;
}

function calculateCapabilityRetryDelay(attempt: number): number {
  const exponentialDelay = Math.min(
    CAPABILITY_REFRESH_MAX_RETRY_MS,
    CAPABILITY_REFRESH_INITIAL_RETRY_MS * 2 ** Math.max(0, attempt - 1),
  );
  const jitter = Math.round(exponentialDelay * CAPABILITY_REFRESH_JITTER_RATIO);
  const offset = jitter > 0 ? randomInt(-jitter, jitter + 1) : 0;
  return Math.max(250, Math.min(CAPABILITY_REFRESH_MAX_RETRY_MS, Math.round(exponentialDelay + offset)));
}

function calculateRegistrationRetryDelay(attempt: number): number {
  return Math.min(
    REGISTRATION_MAX_RETRY_MS,
    REGISTRATION_INITIAL_RETRY_MS * 2 ** Math.max(0, attempt - 1),
  );
}

function normalizeActionAvailability(
  availability: StartLocalAgentOptions["actionAvailability"],
  supportedActions?: string[],
): StartLocalAgentOptions["actionAvailability"] {
  if (availability === undefined) {
    return undefined;
  }

  if (availability.length === 0) {
    return [];
  }

  const supported = new Set(supportedActions ?? []);
  const normalized = new Map<string, NonNullable<StartLocalAgentOptions["actionAvailability"]>[number]>();
  const now = new Date();
  for (const entry of availability.slice(0, 100)) {
    const action = typeof entry.action === "string" ? entry.action.trim().slice(0, 120) : "";
    if (!action) continue;
    if (supported.size > 0 && !supported.has(action)) continue;
    const status = entry.status === "unavailable" || entry.status === "degraded" ? entry.status : "available";
    const componentId = typeof entry.componentId === "string" && entry.componentId.trim()
      ? entry.componentId.trim().slice(0, 80)
      : undefined;
    const reason = typeof entry.reason === "string" && entry.reason.trim()
      ? entry.reason.trim().slice(0, 200)
      : undefined;
    const parsed = new Date(entry.updatedAt);
    const updatedAt = Number.isNaN(parsed.getTime())
      ? now.toISOString()
      : new Date(Math.min(parsed.getTime(), now.getTime() + 5 * 60 * 1000)).toISOString();
    normalized.set(action, {
      action,
      status,
      ...(componentId ? { componentId } : {}),
      ...(reason ? { reason } : {}),
      updatedAt,
    });
  }

  const result = [...normalized.values()].sort((a, b) => a.action.localeCompare(b.action));
  return result;
}

function listRuntimeEventDescriptors(
  descriptors: StartLocalAgentOptions["eventDescriptors"],
  supportedEvents?: string[],
): StartLocalAgentOptions["eventDescriptors"] {
  if (descriptors === undefined) {
    return undefined;
  }

  if (descriptors.length === 0) {
    return [];
  }

  if (supportedEvents !== undefined && supportedEvents.length === 0) {
    return [];
  }

  const validated = validateDeviceEventDescriptors(descriptors);

  if (!supportedEvents?.length) {
    return validated;
  }

  const supported = new Set(supportedEvents);
  const filtered = validated.filter(descriptor => supported.has(descriptor.event));
  return filtered;
}
