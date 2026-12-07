import type { ContextScope } from "../../../../core/domain/models/projects/ContextScope.js";
import type { RealtimeMediaSourceDescriptor } from "@gaia-framework/connected-device-protocol";

export type ConnectedDeviceRuntimeKind = "local_agent" | "embedded_http";
export type ConnectedDeviceIdentityMode = "standalone" | "bridged" | "subdevice";
export type ConnectedDeviceTransport = "local_agent_websocket" | "mqtt" | "usb_serial_bridge" | "embedded_http";
export type ConnectedDeviceStatus = "online" | "offline" | "revoked";
export type ConnectedDeviceConnectionStatus = "pending" | "connecting" | "connected" | "disconnected" | "expired" | "revoked";
export type ConnectedDevicePermissionCategory = "read" | "write" | "shell" | "gui";
export type ConnectedDeviceActionAuditStatus = "success" | "error" | "blocked" | "timeout";
export type ConnectedDeviceCredentialMethod = "device_key";
export type ConnectedDeviceEnrollmentStatus = "pending" | "consumed" | "expired" | "revoked";
export type DeviceActionKind = "sensor" | "actuator";
export type ConnectedDeviceEventSeverity = "info" | "warn" | "error";
export type ConnectedDeviceEventDeliveryMode = "best_effort" | "latest_state" | "durable_event";
export type ConnectedDeviceEventIngressTransport = "local_agent_websocket" | "mqtt" | "usb_serial_bridge" | "embedded_http";
export type ConnectedDeviceEventRuleEffectType = "notify" | "post_message" | "run_ai" | "invoke_device_action" | "realtime_media";
export type ConnectedDeviceEventRuleDelivery = "notification_only" | "origin_conversation" | "dedicated_conversation";
export type ConnectedDeviceEventRuleConditionOperator =
  | "payload_equals"
  | "number_greater_than"
  | "number_less_than"
  | "time_window";
export type ConnectedDeviceCredentialScope =
  | "local_agent.session:create"
  | "local_agent.session:verify"
  | "local_agent.connect"
  | "embedded.session:create"
  | "embedded.check_in";

export const CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT = 10_000;

export interface ConnectedDevicePermissions {
  read: boolean;
  write: boolean;
  shell: boolean;
  gui: boolean;
}

export interface ConnectedDeviceClientMetadata {
  kind?: string;
  version?: string;
}

export type ConnectedDeviceLinuxExecutionIdentity = "desktop_user" | "dedicated_user" | "privileged";

export interface ConnectedDeviceRuntimeMetadata {
  name: "linux";
  instance: string;
  profile?: string;
  executionIdentity: ConnectedDeviceLinuxExecutionIdentity;
  effectiveUserClass: "non_root" | "root";
  displayBackend: "x11" | "wayland" | "headless";
}

export interface ConnectedDeviceEventDeliveryHealth {
  pendingCount: number;
  pendingBytes: number;
  oldestPendingAgeMs?: number;
  overflowed: boolean;
}

export interface ConnectedDeviceMetadata {
  deviceName?: string;
  platform?: string;
  client?: ConnectedDeviceClientMetadata;
  bootId?: string;
  firmwareVersion?: string;
  runtime?: ConnectedDeviceRuntimeMetadata;
  eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth;
}

export type ConnectedDeviceComponentStatus = "online" | "degraded" | "offline" | "unknown";
export type ConnectedDeviceActionAvailabilityStatus = "available" | "unavailable" | "degraded";
export type ConnectedDeviceCapabilityRefreshStatus = "accepted" | "duplicate" | "stale" | "superseded";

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
  status: ConnectedDeviceActionAvailabilityStatus;
  componentId?: string;
  reason?: string;
  updatedAt: string;
}

export type DeviceActionParameterType = "string" | "number" | "integer" | "boolean" | "enum";
export type DeviceActionParameterValue = string | number | boolean;

export interface DeviceActionParameterOption {
  label: string;
  value: DeviceActionParameterValue;
}

export interface DeviceActionParameterDescriptor {
  name: string;
  label: string;
  type: DeviceActionParameterType;
  required?: boolean;
  description?: string;
  defaultValue?: DeviceActionParameterValue;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: DeviceActionParameterOption[];
  advanced?: boolean;
}

export interface DeviceActionDescriptor {
  action: string;
  capability: string;
  capabilityLabel: string;
  label: string;
  kind: DeviceActionKind;
  parameters?: DeviceActionParameterDescriptor[];
}

export interface DeviceEventDescriptor {
  event: string;
  capability: string;
  capabilityLabel: string;
  label: string;
  delivery?: {
    mode: ConnectedDeviceEventDeliveryMode;
    maximumAgeMs?: number;
  };
}

export interface ConnectedDevice {
  id: string;
  userId: string;
  label?: string;
  deviceName?: string;
  deviceKind?: string;
  platform?: string;
  runtimeKind: ConnectedDeviceRuntimeKind;
  identityMode?: ConnectedDeviceIdentityMode;
  transport?: ConnectedDeviceTransport;
  physicalLink?: string | null;
  parentDeviceId?: string | null;
  gatewayDeviceId?: string | null;
  clientKind?: string;
  clientVersion?: string;
  status: ConnectedDeviceStatus;
  trusted: boolean;
  components?: ConnectedDeviceComponent[];
  supportedActions?: string[];
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDeviceActionAvailability[];
  supportedEvents?: string[];
  eventDescriptors?: DeviceEventDescriptor[];
  realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
  capabilitySnapshotVersion?: number;
  capabilitySnapshotCorrelationId?: string | null;
  capabilitySnapshotAcceptedAt?: Date | null;
  capabilitySnapshotConnectionId?: string | null;
  revokedAt?: Date | null;
  defaultAllowedRoots?: string[];
  defaultWorkingDirectory?: string;
  defaultPermissions: ConnectedDevicePermissions;
  firstSeenAt: Date;
  lastSeenAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConnectedDeviceConnection {
  id: string;
  userId: string;
  deviceId?: string;
  sessionId: string;
  ownerGeneration?: number;
  runtimeKind: ConnectedDeviceRuntimeKind;
  transport: ConnectedDeviceTransport;
  status: ConnectedDeviceConnectionStatus;
  label?: string;
  conversationId?: string;
  connectedAt?: Date;
  disconnectedAt?: Date;
  expiresAt?: Date;
  lastHeartbeatAt?: Date;
  allowedRoots: string[];
  workingDirectory?: string;
  permissions: ConnectedDevicePermissions;
  metadata?: ConnectedDeviceMetadata;
  supportedActions?: string[];
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDeviceActionAvailability[];
  supportedEvents?: string[];
  eventDescriptors?: DeviceEventDescriptor[];
  realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
  capabilitySnapshotVersion?: number;
  capabilitySnapshotCorrelationId?: string | null;
  capabilitySnapshotAcceptedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConnectedDeviceCredential {
  id: string;
  userId: string;
  deviceId: string;
  method: ConnectedDeviceCredentialMethod;
  transport: ConnectedDeviceTransport;
  brokerCredentialId?: string | null;
  brokerProvider?: "mosquitto" | "azure_event_grid" | null;
  brokerAuthenticationMethod?: "username_password" | "x509_thumbprint" | null;
  brokerCertificateThumbprint?: string | null;
  brokerCertificateExpiresAt?: Date | null;
  brokerResourceId?: string | null;
  activationStatus: "active" | "pending";
  activatedAt?: Date | null;
  brokerRevokedAt?: Date | null;
  keyHash: string;
  keyPrefix: string;
  scopes: ConnectedDeviceCredentialScope[];
  createdByEnrollmentId?: string;
  lastUsedAt?: Date;
  expiresAt?: Date | null;
  rotatedAt?: Date | null;
  revokedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConnectedDeviceEnrollment {
  id: string;
  userId: string;
  status: ConnectedDeviceEnrollmentStatus;
  requestedLabel?: string;
  requestedDeviceName?: string;
  requestedDeviceKind?: string;
  runtimeKind: ConnectedDeviceRuntimeKind;
  requestedTransport: ConnectedDeviceTransport;
  userCodeHash: string;
  userCodeLookupHash: string;
  redeemAttemptCount: number;
  lastRedeemAttemptAt?: Date | null;
  lockedAt?: Date | null;
  expiresAt: Date;
  consumedAt?: Date | null;
  revokedAt?: Date | null;
  deviceId?: string | null;
  credentialId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConnectedDeviceActionAudit {
  id: string;
  userId: string;
  deviceId?: string;
  connectionId?: string;
  sessionId?: string;
  runtimeKind: ConnectedDeviceRuntimeKind;
  action: string;
  permissionCategory: ConnectedDevicePermissionCategory;
  status: ConnectedDeviceActionAuditStatus;
  requestedAt: Date;
  completedAt?: Date;
  targetSummary?: string;
  error?: string;
}

export interface ConnectedDeviceEvent {
  id: string;
  userId: string;
  deviceId: string;
  connectionId?: string;
  sessionId: string;
  eventType: string;
  sourceEventId?: string;
  sourceEventHash?: string;
  streamKey?: string;
  deliveryMode?: ConnectedDeviceEventDeliveryMode;
  expiresAt?: Date;
  ingressTransport: ConnectedDeviceEventIngressTransport;
  payload?: unknown;
  severity: ConnectedDeviceEventSeverity;
  occurredAt: Date;
  receivedAt: Date;
}

export type ConnectedDeviceCommandStatus =
  | "pending"
  | "dispatched"
  | "received"
  | "succeeded"
  | "failed"
  | "expired"
  | "canceled"
  | "outcome_unknown";

export interface ConnectedDeviceCommand {
  id: string;
  userId: string;
  deviceId: string;
  actionAuditId?: string;
  action: string;
  payload?: unknown;
  requiredPermission: ConnectedDevicePermissionCategory;
  transport: ConnectedDeviceTransport;
  commandHash: string;
  status: ConnectedDeviceCommandStatus;
  outcomeCertainty: "known" | "outcome_unknown";
  idempotencyKey?: string;
  leaseExpiresAt?: Date | null;
  expiresAt: Date;
  attemptCount: number;
  dispatchedAt?: Date | null;
  receivedAt?: Date | null;
  deliveredAt?: Date | null;
  cancellationRequestedAt?: Date | null;
  cancellationLeaseExpiresAt?: Date | null;
  cancellationDispatchedAt?: Date | null;
  cancellationAcknowledgedAt?: Date | null;
  cancellationAcknowledgmentStatus?: "applied" | "already_terminal" | "not_active" | null;
  cancellationAttemptCount?: number;
  completedAt?: Date | null;
  resultPayload?: unknown;
  lastError?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ConnectedDeviceCommandHistoryKind = "action_audit" | "device_command";

export interface ConnectedDeviceCommandHistoryItem {
  id: string;
  kind: ConnectedDeviceCommandHistoryKind;
  deviceId?: string;
  deviceLabel?: string;
  action: string;
  status: string;
  runtimeKind?: ConnectedDeviceRuntimeKind;
  transport?: ConnectedDeviceTransport;
  outcomeCertainty?: "known" | "outcome_unknown";
  createdAt: Date;
  deliveredAt?: Date | null;
  completedAt?: Date | null;
  expiresAt?: Date | null;
  attemptCount?: number;
  errorSummary?: string;
  resultSummary?: string;
  actionAuditId?: string;
  commandId?: string;
}

export type ConnectedDeviceEventRuleCondition =
  | { operator: "payload_equals"; path: string; value: unknown }
  | { operator: "number_greater_than"; path: string; value: number }
  | { operator: "number_less_than"; path: string; value: number }
  | { operator: "time_window"; timezone?: string; start: string; end: string };

export type ConnectedDeviceEventRuleEffectTarget =
  | { kind: "event_device" }
  | { kind: "device"; deviceId: string };

export interface ConnectedDeviceEventRuleEffectBase {
  id: string;
  type: ConnectedDeviceEventRuleEffectType;
  enabled: boolean;
  required: boolean;
  delaySeconds?: number;
  label?: string;
}

export interface ConnectedDeviceEventRuleNotifyEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "notify";
  delivery: ConnectedDeviceEventRuleDelivery;
  title?: string;
  message?: string;
}

export interface ConnectedDeviceEventRulePostMessageEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "post_message";
  delivery: Exclude<ConnectedDeviceEventRuleDelivery, "notification_only">;
  title?: string;
  message?: string;
  notify?: boolean;
  includeEventMedia?: boolean;
}

export interface ConnectedDeviceEventRuleRunAiEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "run_ai";
  delivery: Exclude<ConnectedDeviceEventRuleDelivery, "notification_only">;
  title?: string;
  message?: string;
  instructions: string;
  notifyOnCompletion?: boolean;
  includeEventMedia?: boolean;
}

export interface ConnectedDeviceEventRuleInvokeDeviceActionEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "invoke_device_action";
  target: ConnectedDeviceEventRuleEffectTarget;
  action: string;
  payload?: unknown;
  requiredPermission: ConnectedDevicePermissionCategory;
  timeoutMs?: number;
}

export interface ConnectedDeviceEventRuleRealtimeMediaEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "realtime_media";
  operation: "start_stream" | "start_recording" | "analyze_stream";
  target: ConnectedDeviceEventRuleEffectTarget;
  sourceId: string;
  profileId: string;
  maximumSeconds: number;
  prompt?: string;
  frameCount?: number;
  retainEvidence?: boolean;
}

export type ConnectedDeviceEventRuleEffect =
  | ConnectedDeviceEventRuleNotifyEffect
  | ConnectedDeviceEventRulePostMessageEffect
  | ConnectedDeviceEventRuleRunAiEffect
  | ConnectedDeviceEventRuleInvokeDeviceActionEffect
  | ConnectedDeviceEventRuleRealtimeMediaEffect;

export interface ConnectedDeviceEventRule {
  deviceId?: string | null;
  eventType: string;
  condition?: ConnectedDeviceEventRuleCondition | null;
  cooldownSeconds: number;
  failureBackoffSeconds: number;
  hourlyAttemptLimit: number;
  effects: ConnectedDeviceEventRuleEffect[];
  originConversationId?: string | null;
}

export interface ConnectedDeviceEventWatcher {
  /** Bound from server authority for model-origin watcher management. */
  managementScope?: ContextScope;
  id: string;
  userId: string;
  name: string;
  enabled: boolean;
  rule: ConnectedDeviceEventRule;
  targetConversationId?: string | null;
  lastAttemptedAt?: Date | null;
  lastTriggeredAt?: Date | null;
  lastAdmittedAt?: Date | null;
  admissionVersion?: number;
  lastErrorAt?: Date | null;
  lastMatchedEventId?: string | null;
  attemptCount: number;
  triggerCount: number;
  lastError?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ConnectedDeviceEventWatcherExecutionStatus = "pending" | "success" | "partial" | "error";
export type ConnectedDeviceEventWatcherEffectExecutionStatus =
  | "pending"
  | "success"
  | "skipped"
  | "error"
  | "outcome_unknown";

export interface ConnectedDeviceEventWatcherExecution {
  id: string;
  userId: string;
  watcherId: string;
  eventId: string;
  deviceId: string;
  status: ConnectedDeviceEventWatcherExecutionStatus;
  error?: string | null;
  createdAt: Date;
}

export interface ConnectedDeviceEventWatcherEffectExecution {
  id: string;
  userId: string;
  executionId: string;
  watcherId: string;
  eventId: string;
  deviceId: string;
  effectId: string;
  effectType: ConnectedDeviceEventRuleEffectType;
  status: ConnectedDeviceEventWatcherEffectExecutionStatus;
  notificationId?: string | null;
  conversationId?: string | null;
  runId?: string | null;
  actionAuditId?: string | null;
  error?: string | null;
  startedAt: Date;
  completedAt?: Date | null;
}

export interface ConnectedDeviceHealthIssue {
  eventType: string;
  severity: ConnectedDeviceEventSeverity;
  occurredAt: Date;
  receivedAt: Date;
}

export interface ConnectedDeviceHealthSummary {
  status: ConnectedDeviceStatus;
  lastSeenAt?: Date;
  lastHeartbeatAt?: Date;
  lastEventAt?: Date;
  lastIssue?: ConnectedDeviceHealthIssue;
  activeConnectionCount: number;
  recentReconnectCount: number;
  artifactPendingCount: number;
  artifactPendingBytes: number;
  artifactOldestPendingAgeMs?: number;
}
