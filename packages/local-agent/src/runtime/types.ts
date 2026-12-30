import {
  ActionArtifactPublisher,
  ActionExecutorCore,
  ActionPermissions,
  DeviceActionDescriptor,
  DisplayBackendOverride,
  ShellExecutionPolicy,
} from "@gaia-framework/action-executor-core";
import WebSocket from "ws";
import type {
  ConnectedDeviceRuntimeTransport,
  ConnectedDeviceTransportSession,
  DeviceRealtimeMediaChannel,
} from "../transport/ConnectedDeviceRuntimeTransport.js";
import type { MqttDeviceTransportOptions } from "../transport/MqttDeviceTransport.js";
import type {
  RealtimeMediaProfile,
  RealtimeMediaSourceDescriptor,
  RealtimeMediaWhipGrant,
} from "@gaia-framework/connected-device-protocol";

export interface LocalAgentLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export type LocalAgentHeartbeatLogMode = "normal" | "verbose" | "trace";

export type LocalAgentLifecycleState =
  | "starting"
  | "verifying_session"
  | "connecting"
  | "connected"
  | "registered"
  | "reconnecting"
  | "retry_waiting"
  | "disconnecting"
  | "disconnected"
  | "stopped"
  | "error";

export type LocalAgentLifecycleReason =
  | "auth_failed"
  | "backend_unreachable"
  | "session_verification_failed"
  | "session_expired"
  | "websocket_error"
  | "websocket_closed"
  | "transport_closed"
  | "device_revoked"
  | "permission_denied"
  | "heartbeat_failed"
  | "malformed_message"
  | "action_failed"
  | "device_event_delivery_failed"
  | "device_event_delivery_warning"
  | "invalid_configuration"
  | "normal"
  | "unknown";

export type LocalAgentLifecycleSeverity = "debug" | "info" | "warn" | "error";

export interface LocalAgentLifecycleEvent {
  state: LocalAgentLifecycleState;
  reason: LocalAgentLifecycleReason;
  severity: LocalAgentLifecycleSeverity;
  message: string;
  timestamp: string;
  sessionId: string;
  deviceId?: string;
  details?: Record<string, string | number | boolean | undefined>;
}

export type DeviceEventSeverity = "info" | "warn" | "error";

export type DeviceEventDeliveryMode = "best_effort" | "latest_state" | "durable_event";

export interface DeviceEventDeliveryPolicy {
  mode: DeviceEventDeliveryMode;
  maximumAgeMs?: number;
}

export interface DeviceEventDescriptor {
  event: string;
  capability: string;
  capabilityLabel: string;
  label: string;
  delivery?: DeviceEventDeliveryPolicy;
}

export interface DeviceEventInput {
  sourceEventId?: string;
  event: string;
  payload?: unknown;
  severity?: DeviceEventSeverity;
  occurredAt?: string | Date;
  streamKey?: string;
}

export type DeviceEventAcknowledgmentStatus = "accepted" | "duplicate" | "expired" | "rejected";

export interface DeviceEventAcknowledgment {
  sourceEventId: string;
  status: DeviceEventAcknowledgmentStatus;
}

export interface DeviceEventDeliveryReceipt {
  sourceEventId: string;
  queued: boolean;
  acknowledgment: Promise<DeviceEventAcknowledgmentStatus>;
}

export interface DeviceEventDeliveryHealth {
  pendingCount: number;
  pendingBytes: number;
  oldestPendingAgeMs?: number;
  overflowed: boolean;
}

export type DeviceEventDeliveryMetric =
  | "queued"
  | "resent"
  | "acknowledged"
  | "expired"
  | "rejected"
  | "overflowed";

export interface DeviceEventEnvelope {
  sourceEventId: string;
  event: string;
  payload?: unknown;
  severity: DeviceEventSeverity;
  occurredAt: string;
  streamKey?: string;
  deliveryMode: DeviceEventDeliveryMode;
}

export interface DeviceEventDeliveryController {
  readonly requiresAcknowledgments: boolean;
  emit(event: DeviceEventInput): boolean;
  connect(send: (event: DeviceEventEnvelope, signal: AbortSignal) => boolean | Promise<boolean>): void;
  disconnect(): void;
  acknowledge(acknowledgment: DeviceEventAcknowledgment): void;
  updateDescriptors(descriptors?: DeviceEventDescriptor[]): void;
  getHealth(): DeviceEventDeliveryHealth;
  stop(): void;
}

export type ConnectedDeviceIdentityMode = "standalone" | "bridged" | "subdevice";
export type ConnectedDeviceTransport = "local_agent_websocket" | "mqtt" | "usb_serial_bridge" | "embedded_http";
export type ConnectedDeviceComponentStatus = "online" | "degraded" | "offline" | "unknown";

export interface ConnectedDeviceComponent {
  id: string;
  type: string;
  label?: string;
  role?: string;
  connection?: string;
  status: ConnectedDeviceComponentStatus;
  lastSeenAt?: string;
  details?: Record<string, string | number | boolean | null>;
}

export interface ConnectedDeviceActionAvailability {
  action: string;
  status: "available" | "unavailable" | "degraded";
  componentId?: string;
  reason?: string;
  updatedAt: string;
}

export interface LocalAgentCapabilitySnapshot {
  snapshotVersion?: number;
  correlationId?: string;
  supportedActions?: string[];
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDeviceActionAvailability[];
  supportedEvents?: string[];
  eventDescriptors?: DeviceEventDescriptor[];
  components?: ConnectedDeviceComponent[];
  realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
}

export interface RealtimeMediaPublisherRequest {
  sessionId: string;
  revision: number;
  sourceId: string;
  profile: RealtimeMediaProfile;
  grant: RealtimeMediaWhipGrant;
  leaseExpiresAt: string;
}

export type RealtimeMediaPublisherFailureCode =
  | "realtime_media_dependency_missing"
  | "realtime_media_camera_unavailable"
  | "realtime_media_publisher_pipe_unavailable"
  | "realtime_media_publisher_start_timeout"
  | "realtime_media_publisher_start_failed";

export class RealtimeMediaPublisherError extends Error {
  constructor(readonly code: RealtimeMediaPublisherFailureCode) {
    super(code);
    this.name = "RealtimeMediaPublisherError";
  }
}

export interface RealtimeMediaPublisherCloseResult {
  state: "stopped" | "failed" | "expired";
  reason?: string;
}

export interface RealtimeMediaPublisherHandle {
  readonly closed: Promise<RealtimeMediaPublisherCloseResult>;
  onState?(handler: (state: "live" | "reconnecting", reason?: string) => void): () => void;
  renewLease?(leaseExpiresAt: string): void;
  restart?(reason: string): Promise<void>;
  stop(reason: string): Promise<void>;
}

export interface RealtimeMediaRuntimeSource {
  readonly descriptor: RealtimeMediaSourceDescriptor;
  start(request: RealtimeMediaPublisherRequest, signal: AbortSignal): Promise<RealtimeMediaPublisherHandle>;
}

export interface RealtimeMediaRuntimeManager {
  bindChannel(channel: DeviceRealtimeMediaChannel): () => void;
  reportCurrentState(): Promise<void>;
  stop(): Promise<void>;
}

export interface StartLocalAgentOptions {
  /** Resolve a current user credential for the existing account before verifying the same session. */
  getApiAccessKey?: () => Promise<string>;
  sessionId: string;
  backendApiUrl: string;
  backendWsUrl?: string;
  apiAccessKey?: string;
  deviceKey?: string;
  rootDir?: string;
  allowedRoots?: string[];
  workingDirectory?: string;
  permissions?: ActionPermissions;
  shell?: ShellExecutionPolicy;
  displayBackend?: DisplayBackendOverride;
  runtimeMetadata?: Omit<LocalAgentRuntimeMetadata, "displayBackend">;
  deviceId?: string;
  onDeviceRegistered?: (deviceId: string) => void | Promise<void>;
  onLifecycleEvent?: (event: LocalAgentLifecycleEvent) => void | Promise<void>;
  deviceName?: string;
  deviceKind?: string;
  identityMode?: ConnectedDeviceIdentityMode;
  transport?: ConnectedDeviceTransport;
  physicalLink?: string | null;
  parentDeviceId?: string | null;
  gatewayDeviceId?: string | null;
  components?: ConnectedDeviceComponent[];
  supportedActions?: string[];
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDeviceActionAvailability[];
  supportedEvents?: string[];
  eventDescriptors?: DeviceEventDescriptor[];
  eventDelivery?: {
    storageDirectory?: string;
    maximumPendingEvents?: number;
    maximumPendingBytes?: number;
    maximumLatestStateStreams?: number;
    acknowledgmentTimeoutMs?: number;
    maximumRetryDelayMs?: number;
    onMetric?: (metric: DeviceEventDeliveryMetric, value: number) => void;
  };
  eventDeliveryController?: DeviceEventDeliveryController;
  runtimeTransport?: ConnectedDeviceRuntimeTransport;
  mqtt?: Omit<MqttDeviceTransportOptions, "sessionId">;
  commandJournal?: {
    storageDirectory: string;
    retentionMs?: number;
    maximumTerminalRecords?: number;
    maximumResultBytes?: number;
  };
  artifactDelivery?: {
    storageDirectory?: string;
    maximumPendingTransfers?: number;
    inlineThresholdBytes?: number;
    chunkBytes?: number;
  };
  realtimeMedia?: {
    sources: RealtimeMediaRuntimeSource[];
    maximumLeaseMs?: number;
    journalStorageDirectory?: string;
    manager?: RealtimeMediaRuntimeManager;
  };
  logger?: LocalAgentLogger;
  exitOnClose?: boolean;
  heartbeatIntervalMs?: number;
  heartbeatLogMode?: LocalAgentHeartbeatLogMode;
  heartbeatSummaryIntervalMs?: number;
  /** Serve only locally approved coding worktrees. */
  codeConfig?: string;
  registerCodeFolders?: boolean;
  allowCodeSystemAccess?: boolean;
  allowCodeBranches?: boolean;
  core?: ActionExecutorCore;
  WebSocketCtor?: typeof WebSocket;
}

export interface LocalAgentRuntime {
  sessionId: string;
  rootDir: string;
  allowedRoots: string[];
  workingDirectory: string;
  permissions: Required<ActionPermissions>;
  socket?: WebSocket;
  transportSession?: ConnectedDeviceTransportSession;
  artifacts: ActionArtifactPublisher;
  emitDeviceEvent(event: DeviceEventInput): boolean;
  refreshCapabilities(snapshot: LocalAgentCapabilitySnapshot): boolean;
  onClose(handler: (code?: number, reason?: string) => void): void;
  stop(): void;
}

export interface LocalAgentHelloPayload {
  sessionId?: string;
  deviceId?: string;
  deviceName: string;
  deviceKind?: string;
  identityMode?: ConnectedDeviceIdentityMode;
  transport?: ConnectedDeviceTransport;
  physicalLink?: string | null;
  parentDeviceId?: string | null;
  gatewayDeviceId?: string | null;
  components?: ConnectedDeviceComponent[];
  platform: NodeJS.Platform;
  allowedRoots: string[];
  workingDirectory: string;
  permissions: Required<ActionPermissions>;
  runtime?: LocalAgentRuntimeMetadata;
  client: {
    kind: "local-agent";
    version: string;
  };
  supportedActions?: string[];
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDeviceActionAvailability[];
  supportedEvents?: string[];
  eventDescriptors?: DeviceEventDescriptor[];
  protocol: {
    version: 1;
    features: string[];
  };
  eventDeliveryHealth?: DeviceEventDeliveryHealth;
  realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
}

export interface LocalAgentRuntimeMetadata {
  name: string;
  instance: string;
  profile?: string;
  executionIdentity: "desktop_user" | "dedicated_user" | "privileged";
  effectiveUserClass: "non_root" | "root";
  displayBackend: "windows" | "x11" | "wayland" | "headless";
}

export interface VerifySessionResponse {
  socket_renewal?: boolean;
  access_token: string;
  type?: string;
  expires_in?: number;
}

export interface CreateLocalAgentSessionOptions {
  backendApiUrl: string;
  apiAccessKey?: string;
  deviceKey?: string;
  label?: string;
  expiresInMinutes?: number;
}

export interface LocalAgentSession {
  sessionId: string;
  status?: string;
  label?: string;
  createdAt?: string;
  updatedAt?: string;
  expiresAt?: string;
}

export interface LocalAgentReconnectOptions {
  enabled?: boolean;
  initialDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
}

export interface StartLocalAgentServiceOptions extends Omit<StartLocalAgentOptions, "sessionId"> {
  sessionId?: string;
  createSession?: () => Promise<{ sessionId: string }>;
  reconnect?: LocalAgentReconnectOptions;
}

export interface LocalAgentService {
  emitDeviceEvent(event: DeviceEventInput): boolean;
  emitDeviceEventTracked(event: DeviceEventInput): DeviceEventDeliveryReceipt;
  artifacts: ActionArtifactPublisher;
  refreshCapabilities(snapshot: LocalAgentCapabilitySnapshot): boolean;
  stop(): void;
}
