import { querySuffix } from "./querySuffix";
import { Transport } from "../transport";
import { createApiClientError } from "./AuthClient";
import type { RealtimeMediaSourceDescriptor } from "./RealtimeMediaClient.js";

export interface ConnectedDevicePermissions {
  read: boolean;
  write: boolean;
  shell: boolean;
  gui: boolean;
}

export type DeviceActionKind = "sensor" | "actuator";
export type DeviceActionParameterType = "string" | "number" | "integer" | "boolean" | "enum";
export type DeviceActionParameterValue = string | number | boolean;

export interface DeviceActionParameterOption {
  label: string;
  value: DeviceActionParameterValue;
}

export type ConnectedDeviceRuntimeKind = "local_agent" | "embedded_http";
export type ConnectedDeviceIdentityMode = "standalone" | "bridged" | "subdevice";
export type ConnectedDeviceTransport = "local_agent_websocket" | "mqtt" | "usb_serial_bridge" | "embedded_http";

export interface ConnectedDeviceRuntimeMetadata {
  name: "linux";
  instance: string;
  profile?: string;
  executionIdentity: "desktop_user" | "dedicated_user" | "privileged";
  effectiveUserClass: "non_root" | "root";
  displayBackend: "x11" | "wayland" | "headless";
}

export interface ConnectedDeviceEventDeliveryHealth {
  pendingCount: number;
  pendingBytes: number;
  oldestPendingAgeMs?: number;
  overflowed: boolean;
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
    mode: "best_effort" | "latest_state" | "durable_event";
    maximumAgeMs?: number;
  };
}

export interface ConnectedDeviceComponent {
  id: string;
  type: string;
  label?: string;
  role?: string;
  connection?: string;
  status: "online" | "degraded" | "offline" | "unknown";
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

export interface LocalAgentSessionView {
  sessionId: string;
  deviceId?: string;
  connectionId?: string;
  conversationId?: string;
  label?: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  connectedAt?: string;
  disconnectedAt?: string;
  metadata?: {
    deviceName?: string;
    platform?: string;
    allowedRoots?: string[];
    workingDirectory?: string;
    permissions?: Partial<ConnectedDevicePermissions>;
    client?: { kind?: string; version?: string };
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
    runtime?: ConnectedDeviceRuntimeMetadata;
    eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth;
    realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
  };
}

export interface CreateLocalAgentSessionRequest {
  label?: string;
  expiresInMinutes?: number;
}

export interface ConnectedDeviceConnection {
  id: string;
  userId?: string;
  deviceId?: string;
  sessionId: string;
  runtimeKind: ConnectedDeviceRuntimeKind;
  transport: ConnectedDeviceTransport;
  status: string;
  label?: string;
  conversationId?: string;
  connectedAt?: string;
  disconnectedAt?: string;
  expiresAt?: string;
  lastHeartbeatAt?: string;
  allowedRoots: string[];
  workingDirectory?: string;
  permissions: ConnectedDevicePermissions;
  metadata?: {
    deviceName?: string;
    platform?: string;
    client?: { kind?: string; version?: string };
    runtime?: ConnectedDeviceRuntimeMetadata;
    eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth;
  };
  supportedActions?: string[];
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDeviceActionAvailability[];
  realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
  supportedEvents?: string[];
  eventDescriptors?: DeviceEventDescriptor[];
  capabilitySnapshotVersion?: number;
  capabilitySnapshotCorrelationId?: string | null;
  capabilitySnapshotAcceptedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectedDeviceHealthSummary {
  status: "online" | "offline" | "revoked";
  lastSeenAt?: string;
  lastHeartbeatAt?: string;
  lastEventAt?: string;
  lastIssue?: {
    eventType: string;
    severity: "info" | "warn" | "error";
    occurredAt: string;
    receivedAt: string;
  };
  activeConnectionCount: number;
  recentReconnectCount: number;
  artifactPendingCount: number;
  artifactPendingBytes: number;
  artifactOldestPendingAgeMs?: number;
}

export interface ConnectedDevice {
  id: string;
  label?: string;
  deviceName?: string;
  deviceKind?: string;
  platform?: string;
  runtimeKind: ConnectedDeviceRuntimeKind;
  identityMode?: ConnectedDeviceIdentityMode;
  transport?: ConnectedDeviceTransport;
  mqttProvider?: "generic" | "azure_event_grid";
  physicalLink?: string | null;
  parentDeviceId?: string | null;
  gatewayDeviceId?: string | null;
  clientKind?: string;
  clientVersion?: string;
  status: "online" | "offline" | "revoked";
  trusted: boolean;
  revokedAt?: string | null;
  defaultAllowedRoots?: string[];
  defaultWorkingDirectory?: string;
  defaultPermissions: ConnectedDevicePermissions;
  supportedActions?: string[];
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDeviceActionAvailability[];
  supportedEvents?: string[];
  eventDescriptors?: DeviceEventDescriptor[];
  components?: ConnectedDeviceComponent[];
  realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
  capabilitySnapshotVersion?: number;
  capabilitySnapshotCorrelationId?: string | null;
  capabilitySnapshotAcceptedAt?: string | null;
  capabilitySnapshotConnectionId?: string | null;
  firstSeenAt: string;
  lastSeenAt?: string;
  createdAt: string;
  updatedAt: string;
  latestConnection?: ConnectedDeviceConnection;
  health?: ConnectedDeviceHealthSummary;
}

export interface CreateConnectedDeviceEnrollmentRequest {
  label?: string;
  deviceKind?: string;
  deviceName?: string;
  runtimeKind?: ConnectedDeviceRuntimeKind;
  transport?: ConnectedDeviceTransport;
  expiresInMinutes?: number;
}

export interface ConnectedDeviceEnrollment {
  id: string;
  status: "pending" | "consumed" | "expired" | "revoked";
  requestedLabel?: string;
  requestedDeviceKind?: string;
  requestedDeviceName?: string;
  runtimeKind: ConnectedDeviceRuntimeKind;
  requestedTransport: ConnectedDeviceTransport;
  expiresAt: string;
  consumedAt?: string | null;
  revokedAt?: string | null;
  deviceId?: string | null;
  credentialId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateConnectedDeviceEnrollmentResponse {
  enrollment: ConnectedDeviceEnrollment;
  userCode: string;
}

export interface RotateConnectedDeviceCredentialResponse {
  credential: {
    id: string;
    deviceId: string;
    method: "device_key";
    keyPrefix: string;
    scopes: string[];
    expiresAt?: string | null;
    rotatedAt?: string | null;
    createdAt: string;
  };
  deviceId: string;
  keyPrefix: string;
  deviceKey: string;
  mqtt?: ConnectedDeviceMqttCredential;
}

interface ConnectedDeviceMqttCredentialBase {
  brokerUrl: string;
  clientId: string;
  topicRoot: string;
  protocolVersion: 5;
  caCertificate?: string;
}

export type ConnectedDeviceMqttCredential = ConnectedDeviceMqttCredentialBase & (
  | {
    provider?: "mosquitto";
    username: string;
    password: string;
    authentication?: { type: "username_password" };
  }
  | {
    provider: "azure_event_grid";
    authentication: {
      type: "x509_thumbprint";
      authenticationName: string;
      thumbprintSha256: string;
      expiresAt: string;
      provisionedAt: string;
    };
  }
);

export interface ConnectedDeviceRuntime {
  name: string;
  displayName: string;
  runtimeKind?: ConnectedDeviceRuntimeKind;
  identityMode?: ConnectedDeviceIdentityMode;
  transport?: ConnectedDeviceTransport;
  supportedTransports?: ConnectedDeviceTransport[];
  mqttProvider?: "generic" | "azure_event_grid";
  physicalLink?: string | null;
  gatewayDeviceId?: string | null;
  description?: string;
  defaultDeviceKind?: string;
  defaultLabel?: string;
  exampleDeviceName?: string;
}

export interface ConnectedDeviceActionAudit {
  id: string;
  deviceId?: string;
  connectionId?: string;
  sessionId?: string;
  runtimeKind: ConnectedDeviceRuntimeKind;
  action: string;
  permissionCategory: "read" | "write" | "shell" | "gui";
  status: "success" | "error" | "blocked" | "timeout";
  requestedAt: string;
  completedAt?: string;
  targetSummary?: string;
  error?: string;
}

export interface ConnectedDeviceCommandHistoryItem {
  id: string;
  kind: "action_audit" | "device_command";
  deviceId?: string;
  deviceLabel?: string;
  action: string;
  status: string;
  runtimeKind?: ConnectedDeviceRuntimeKind;
  transport?: ConnectedDeviceTransport;
  outcomeCertainty?: "known" | "outcome_unknown";
  createdAt: string;
  deliveredAt?: string | null;
  completedAt?: string | null;
  expiresAt?: string | null;
  attemptCount?: number;
  errorSummary?: string;
  resultSummary?: string;
  actionAuditId?: string;
  commandId?: string;
}

export interface ConnectedDeviceEvent {
  id: string;
  deviceId: string;
  connectionId?: string;
  sessionId: string;
  eventType: string;
  sourceEventId?: string;
  streamKey?: string;
  deliveryMode?: "best_effort" | "latest_state" | "durable_event";
  expiresAt?: string;
  ingressTransport: ConnectedDeviceTransport;
  payload?: unknown;
  severity: "info" | "warn" | "error";
  occurredAt: string;
  receivedAt: string;
}

/** Inclusive from / exclusive to, in ISO 8601. Events use occurrence time; commands use creation time. */
export interface ConnectedDeviceHistoryTimeRange {
  from?: string;
  to?: string;
}

export interface ListConnectedDeviceEventsOptions extends ConnectedDeviceHistoryTimeRange {
  deviceId?: string;
  eventType?: string;
  severity?: "info" | "warn" | "error";
  hasMedia?: boolean;
  limit?: number;
  offset?: number;
}

export interface ListConnectedDeviceCommandsOptions extends ConnectedDeviceHistoryTimeRange {
  deviceId?: string;
  status?: string;
  statusGroup?: "attention";
  action?: string;
  runtimeKind?: ConnectedDeviceRuntimeKind;
  limit?: number;
  offset?: number;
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
  id?: string;
  type: "notify" | "post_message" | "run_ai" | "invoke_device_action" | "realtime_media";
  enabled?: boolean;
  required?: boolean;
  delaySeconds?: number;
  label?: string;
}

export interface ConnectedDeviceEventRuleNotifyEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "notify";
  delivery?: "notification_only" | "origin_conversation" | "dedicated_conversation";
  title?: string;
  message?: string;
}

export interface ConnectedDeviceEventRulePostMessageEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "post_message";
  delivery?: "origin_conversation" | "dedicated_conversation";
  title?: string;
  message?: string;
  notify?: boolean;
  includeEventMedia?: boolean;
}

export interface ConnectedDeviceEventRuleRunAiEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "run_ai";
  delivery?: "origin_conversation" | "dedicated_conversation";
  title?: string;
  message?: string;
  instructions: string;
  notifyOnCompletion?: boolean;
  includeEventMedia?: boolean;
}

export interface ConnectedDeviceEventRuleInvokeDeviceActionEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "invoke_device_action";
  target?: ConnectedDeviceEventRuleEffectTarget;
  action: string;
  payload?: unknown;
  requiredPermission?: "read" | "write" | "shell" | "gui";
  timeoutMs?: number;
}

export interface ConnectedDeviceEventRuleRealtimeMediaEffect extends ConnectedDeviceEventRuleEffectBase {
  type: "realtime_media";
  target?: ConnectedDeviceEventRuleEffectTarget;
  operation: "start_stream" | "start_recording" | "analyze_stream";
  sourceId: string;
  profileId: string;
  maximumSeconds?: number;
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
  id: string;
  name: string;
  enabled: boolean;
  deviceId?: string | null;
  eventType: string;
  condition?: ConnectedDeviceEventRuleCondition | null;
  cooldownSeconds: number;
  failureBackoffSeconds: number;
  hourlyAttemptLimit: number;
  effects: ConnectedDeviceEventRuleEffect[];
  originConversationId?: string | null;
  targetConversationId?: string | null;
  lastAttemptedAt?: string | null;
  lastTriggeredAt?: string | null;
  lastErrorAt?: string | null;
  lastMatchedEventId?: string | null;
  attemptCount: number;
  triggerCount: number;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateConnectedDeviceEventRuleRequest {
  name?: string;
  enabled?: boolean;
  deviceId?: string | null;
  eventType: string;
  condition?: ConnectedDeviceEventRuleCondition | null;
  cooldownSeconds?: number;
  failureBackoffSeconds?: number;
  hourlyAttemptLimit?: number;
  effects?: ConnectedDeviceEventRuleEffect[];
  originConversationId?: string | null;
}

export type UpdateConnectedDeviceEventRuleRequest = Partial<CreateConnectedDeviceEventRuleRequest>;

export class ConnectedDevicesClient {
  constructor(private readonly transport: Transport) {}

  async createLocalAgentSession(request: CreateLocalAgentSessionRequest, token?: string): Promise<LocalAgentSessionView> {
    const response = await this.transport.request('/sessions/local-agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to create local-agent session: ${response.status}`);
    return response.json() as Promise<LocalAgentSessionView>;
  }

  async listLocalAgentSessions(token?: string): Promise<LocalAgentSessionView[]> {
    const response = await this.transport.request("/sessions/local-agent", { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list local-agent sessions: ${response.status}`);
    const data = await response.json() as { sessions?: LocalAgentSessionView[] };
    return data.sessions ?? [];
  }

  async getLocalAgentSession(sessionId: string, token?: string): Promise<LocalAgentSessionView> {
    const response = await this.transport.request(`/sessions/local-agent/${encodeURIComponent(sessionId)}`, { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to get local-agent session: ${response.status}`);
    return response.json() as Promise<LocalAgentSessionView>;
  }

  async disconnectLocalAgentSession(sessionId: string, token?: string): Promise<LocalAgentSessionView> {
    const response = await this.transport.request(`/sessions/local-agent/${encodeURIComponent(sessionId)}/disconnect`, { method: "POST" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to disconnect local-agent session: ${response.status}`);
    return response.json() as Promise<LocalAgentSessionView>;
  }

  async deleteLocalAgentSession(sessionId: string, token?: string): Promise<void> {
    const response = await this.transport.request(`/sessions/local-agent/${encodeURIComponent(sessionId)}`, { method: "DELETE" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to remove local-agent session: ${response.status}`);
  }

  async listDevices(token?: string): Promise<ConnectedDevice[]> {
    const response = await this.transport.request("/connected-devices", { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list connected devices: ${response.status}`);
    const data = await response.json() as { devices?: ConnectedDevice[] };
    return data.devices ?? [];
  }

  async createEnrollment(input: CreateConnectedDeviceEnrollmentRequest, token?: string): Promise<CreateConnectedDeviceEnrollmentResponse> {
    const response = await this.transport.request("/connected-devices/enrollments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to create connected device enrollment: ${response.status}`);
    return response.json() as Promise<CreateConnectedDeviceEnrollmentResponse>;
  }

  async listEnrollments(options: { limit?: number; offset?: number; status?: ConnectedDeviceEnrollment["status"] } = {}, token?: string): Promise<ConnectedDeviceEnrollment[]> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.status) params.set("status", options.status);
    const suffix = querySuffix(params.toString());
    const response = await this.transport.request(`/connected-devices/enrollments${suffix}`, { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list connected device enrollments: ${response.status}`);
    const data = await response.json() as { enrollments?: ConnectedDeviceEnrollment[] };
    return data.enrollments ?? [];
  }

  async revokeEnrollment(enrollmentId: string, token?: string): Promise<ConnectedDeviceEnrollment> {
    const response = await this.transport.request(`/connected-devices/enrollments/${encodeURIComponent(enrollmentId)}/revoke`, { method: "POST" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to revoke connected device enrollment: ${response.status}`);
    const data = await response.json() as { enrollment?: ConnectedDeviceEnrollment };
    if (!data.enrollment) throw new Error("Connected device enrollment response was missing enrollment.");
    return data.enrollment;
  }

  async listDeviceRuntimes(token?: string): Promise<ConnectedDeviceRuntime[]> {
    const response = await this.transport.request("/connected-devices/device-runtimes", { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list device runtimes: ${response.status}`);
    const data = await response.json() as { runtimes?: ConnectedDeviceRuntime[] };
    return data.runtimes ?? [];
  }

  async listEventRules(options: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number; offset?: number } = {}, token?: string): Promise<ConnectedDeviceEventRule[]> {
    const params = new URLSearchParams();
    if (options.deviceId) params.set("deviceId", options.deviceId);
    if (options.eventType) params.set("eventType", options.eventType);
    if (options.enabled !== undefined) params.set("enabled", String(options.enabled));
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    const suffix = querySuffix(params.toString());
    const response = await this.transport.request(`/connected-devices/event-rules${suffix}`, { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list connected device rules: ${response.status}`);
    const data = await response.json() as { rules?: ConnectedDeviceEventRule[] };
    return data.rules ?? [];
  }

  async createEventRule(input: CreateConnectedDeviceEventRuleRequest, token?: string): Promise<ConnectedDeviceEventRule> {
    const response = await this.transport.request("/connected-devices/event-rules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to create connected device rule: ${response.status}`);
    const data = await response.json() as { rule?: ConnectedDeviceEventRule };
    if (!data.rule) throw new Error("Connected device rule response was missing rule.");
    return data.rule;
  }

  async updateEventRule(ruleId: string, input: UpdateConnectedDeviceEventRuleRequest, token?: string): Promise<ConnectedDeviceEventRule> {
    const response = await this.transport.request(`/connected-devices/event-rules/${encodeURIComponent(ruleId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to update connected device rule: ${response.status}`);
    const data = await response.json() as { rule?: ConnectedDeviceEventRule };
    if (!data.rule) throw new Error("Connected device rule response was missing rule.");
    return data.rule;
  }

  async deleteEventRule(ruleId: string, token?: string): Promise<void> {
    const response = await this.transport.request(`/connected-devices/event-rules/${encodeURIComponent(ruleId)}`, { method: "DELETE" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to delete connected device rule: ${response.status}`);
  }

  async getDevice(deviceId: string, token?: string): Promise<ConnectedDevice> {
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}`, { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to get connected device: ${response.status}`);
    return response.json() as Promise<ConnectedDevice>;
  }

  async updateDevice(deviceId: string, changes: Partial<Pick<ConnectedDevice, "label" | "defaultAllowedRoots" | "defaultWorkingDirectory" | "defaultPermissions">>, token?: string): Promise<ConnectedDevice> {
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changes),
    }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to update connected device: ${response.status}`);
    return response.json() as Promise<ConnectedDevice>;
  }

  async disconnectDevice(deviceId: string, token?: string): Promise<ConnectedDevice> {
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}/disconnect`, { method: "POST" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to disconnect connected device: ${response.status}`);
    return response.json() as Promise<ConnectedDevice>;
  }

  async revokeDevice(deviceId: string, token?: string): Promise<ConnectedDevice> {
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}/revoke`, { method: "POST" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to revoke connected device: ${response.status}`);
    return response.json() as Promise<ConnectedDevice>;
  }

  async deleteDevice(deviceId: string, token?: string): Promise<void> {
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}`, { method: "DELETE" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to forget connected device: ${response.status}`);
  }

  async rotateDeviceCredential(deviceId: string, token?: string): Promise<RotateConnectedDeviceCredentialResponse> {
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}/credentials/rotate`, { method: "POST" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to rotate connected device credential: ${response.status}`);
    return response.json() as Promise<RotateConnectedDeviceCredentialResponse>;
  }

  async listConnections(deviceId: string, token?: string): Promise<ConnectedDeviceConnection[]> {
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}/connections`, { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list connected device connections: ${response.status}`);
    const data = await response.json() as { connections?: ConnectedDeviceConnection[] };
    return data.connections ?? [];
  }

  async listAudit(deviceId: string, token?: string): Promise<ConnectedDeviceActionAudit[]> {
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}/audit`, { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list connected device audit: ${response.status}`);
    const data = await response.json() as { audit?: ConnectedDeviceActionAudit[] };
    return data.audit ?? [];
  }

  async listCommands(options: ListConnectedDeviceCommandsOptions = {}, token?: string): Promise<ConnectedDeviceCommandHistoryItem[]> {
    const suffix = querySuffix(this.buildCommandHistoryQuery(options));
    const response = await this.transport.request(`/connected-devices/commands${suffix}`, { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list connected device commands: ${response.status}`);
    const data = await response.json() as { commands?: ConnectedDeviceCommandHistoryItem[] };
    return data.commands ?? [];
  }

  async listDeviceCommands(deviceId: string, options: Omit<ListConnectedDeviceCommandsOptions, "deviceId"> = {}, token?: string): Promise<ConnectedDeviceCommandHistoryItem[]> {
    const suffix = querySuffix(this.buildCommandHistoryQuery(options));
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}/commands${suffix}`, { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list connected device commands: ${response.status}`);
    const data = await response.json() as { commands?: ConnectedDeviceCommandHistoryItem[] };
    return data.commands ?? [];
  }

  async listEvents(options?: ListConnectedDeviceEventsOptions, token?: string): Promise<ConnectedDeviceEvent[]>;
  async listEvents(deviceId: string, options?: { limit?: number; offset?: number; eventType?: string }, token?: string): Promise<ConnectedDeviceEvent[]>;
  async listEvents(first: string | ListConnectedDeviceEventsOptions = {}, second: { limit?: number; offset?: number; eventType?: string } | string = {}, third?: string): Promise<ConnectedDeviceEvent[]> {
    if (typeof first !== "string") {
      const suffix = querySuffix(this.buildEventHistoryQuery(first));
      const token = typeof second === "string" ? second : third;
      const response = await this.transport.request(`/connected-devices/events${suffix}`, { method: "GET" }, token);
      if (!response.ok) throw await createApiClientError(response, `Failed to list connected device events: ${response.status}`);
      const data = await response.json() as { events?: ConnectedDeviceEvent[] };
      return data.events ?? [];
    }

    const deviceId = first;
    const options = typeof second === "string" ? {} : second;
    const token = typeof second === "string" ? second : third;
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.eventType) params.set("eventType", options.eventType);
    const suffix = querySuffix(params.toString());
    const response = await this.transport.request(`/connected-devices/${encodeURIComponent(deviceId)}/events${suffix}`, { method: "GET" }, token);
    if (!response.ok) throw await createApiClientError(response, `Failed to list connected device events: ${response.status}`);
    const data = await response.json() as { events?: ConnectedDeviceEvent[] };
    return data.events ?? [];
  }

  private buildEventHistoryQuery(options: ListConnectedDeviceEventsOptions): string {
    const params = new URLSearchParams();
    if (options.deviceId) params.set("deviceId", options.deviceId);
    if (options.eventType) params.set("eventType", options.eventType);
    if (options.severity) params.set("severity", options.severity);
    if (options.hasMedia !== undefined) params.set("hasMedia", String(options.hasMedia));
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.from) params.set("from", options.from);
    if (options.to) params.set("to", options.to);
    return params.toString();
  }

  private buildCommandHistoryQuery(options: ListConnectedDeviceCommandsOptions | Omit<ListConnectedDeviceCommandsOptions, "deviceId">): string {
    const params = new URLSearchParams();
    if ("deviceId" in options && options.deviceId) params.set("deviceId", options.deviceId);
    if (options.status) params.set("status", options.status);
    if (options.statusGroup) params.set("statusGroup", options.statusGroup);
    if (options.action) params.set("action", options.action);
    if (options.runtimeKind) params.set("runtimeKind", options.runtimeKind);
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.from) params.set("from", options.from);
    if (options.to) params.set("to", options.to);
    return params.toString();
  }
}
