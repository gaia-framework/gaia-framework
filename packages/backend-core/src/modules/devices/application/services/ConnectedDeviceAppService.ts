import { ConnectedDevice, ConnectedDeviceActionAudit, ConnectedDeviceActionAuditStatus, ConnectedDeviceActionAvailability, ConnectedDeviceCapabilityRefreshStatus, ConnectedDeviceCommandHistoryItem, ConnectedDeviceComponent, ConnectedDeviceConnection, ConnectedDeviceCredential, ConnectedDeviceCommand, ConnectedDeviceEnrollment, ConnectedDeviceEvent, ConnectedDeviceEventDeliveryHealth, ConnectedDeviceEventDeliveryMode, ConnectedDeviceEventIngressTransport, ConnectedDeviceEventRuleCondition, ConnectedDeviceEventRuleEffect, ConnectedDeviceEventSeverity, ConnectedDeviceEventWatcher, ConnectedDeviceHealthSummary, ConnectedDeviceIdentityMode, ConnectedDevicePermissionCategory, ConnectedDevicePermissions, ConnectedDeviceRuntimeKind, ConnectedDeviceRuntimeMetadata, ConnectedDeviceTransport, DeviceActionDescriptor, DeviceEventDescriptor } from "../../domain/entities/ConnectedDevice.js";
import { ConnectedDeviceCredentialAuthService } from "../../../../shared/application/services/devices/ConnectedDeviceCredentialAuthService.js";
import { ConnectedDeviceMediaUploadResult } from "../../../../core/application/services/media/MediaAppService.js";
import { ConnectedDeviceSessionAuthority } from "../../../../shared/application/services/devices/ConnectedDeviceSessionAuthority.js";
import type { MqttCertificateProof, ProvisionedMqttCredential } from "../ports/services/MqttCredentialProvisioner.js";
import type { RealtimeMediaSourceDescriptor } from "@gaia-framework/connected-device-protocol";

export interface RegisterLocalAgentConnectionInput {
  userId: string;
  sessionId: string;
  connectionId?: string;
  ownerGeneration?: number;
  deviceId?: string;
  reconnectDisconnectedMqttSession?: boolean;
  label?: string;
  conversationId?: string;
  expiresAt?: string;
  hello: {
    deviceName?: string;
    platform?: string;
    allowedRoots?: string[];
    workingDirectory?: string;
    permissions?: Partial<ConnectedDevicePermissions>;
    client?: { kind?: string; version?: string };
    deviceKind?: string;
    supportedActions?: string[];
    actionDescriptors?: DeviceActionDescriptor[];
    actionAvailability?: ConnectedDeviceActionAvailability[];
    supportedEvents?: string[];
    eventDescriptors?: DeviceEventDescriptor[];
    identityMode?: ConnectedDeviceIdentityMode;
    transport?: ConnectedDeviceTransport;
    physicalLink?: string | null;
    parentDeviceId?: string | null;
    gatewayDeviceId?: string | null;
    components?: ConnectedDeviceComponent[];
    runtime?: ConnectedDeviceRuntimeMetadata;
    eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth;
    realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
  };
}

export interface RegisterEmbeddedDeviceSessionInput {
  firmwareVersion?: string;
  bootId?: string;
  device?: {
    deviceName?: string;
    deviceKind?: string;
    platform?: string;
    client?: { kind?: string; version?: string };
  };
  supportedActions?: string[];
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDeviceActionAvailability[];
  supportedEvents?: string[];
  eventDescriptors?: DeviceEventDescriptor[];
  realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
  identityMode?: ConnectedDeviceIdentityMode;
  transport?: ConnectedDeviceTransport;
  physicalLink?: string | null;
  parentDeviceId?: string | null;
  gatewayDeviceId?: string | null;
  components?: ConnectedDeviceComponent[];
}

export interface EmbeddedDeviceCommandResultInput {
  commandId: string;
  success: boolean;
  payload?: unknown;
  error?: string;
}

export interface EmbeddedDeviceEventInput {
  event: string;
  payload?: unknown;
  severity?: ConnectedDeviceEventSeverity;
  occurredAt?: string;
  sourceEventId?: string;
  streamKey?: string;
  deliveryMode?: ConnectedDeviceEventDeliveryMode;
}

export interface AuthenticatedConnectedDevicePrincipal {
  userId: string;
  sessionId: string;
  ownerGeneration?: number;
  ingressTransport: ConnectedDeviceEventIngressTransport;
}

export interface ConnectedDeviceEventIngressInput {
  eventType: string;
  payload?: unknown;
  severity?: ConnectedDeviceEventSeverity;
  occurredAt?: string;
  sourceEventId?: string;
  streamKey?: string;
  deliveryMode?: ConnectedDeviceEventDeliveryMode;
}

export interface RefreshConnectedDeviceCapabilitiesInput {
  snapshotVersion: number;
  correlationId: string;
  supportedActions?: string[];
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDeviceActionAvailability[];
  supportedEvents?: string[];
  eventDescriptors?: DeviceEventDescriptor[];
  components?: ConnectedDeviceComponent[];
  realtimeMediaSources?: RealtimeMediaSourceDescriptor[];
}

export interface ConnectedDeviceCapabilityRefreshAck {
  status: ConnectedDeviceCapabilityRefreshStatus;
  snapshotVersion: number;
  correlationId: string;
  lastAcceptedVersion: number;
  acceptedAt?: string;
  deviceId: string;
}

export interface ConnectedDeviceAppService
  extends ConnectedDeviceCredentialAuthService, ConnectedDeviceSessionAuthority {
  createEnrollment(userId: string, input?: { label?: string; deviceKind?: string; deviceName?: string; runtimeKind?: ConnectedDeviceRuntimeKind; transport?: ConnectedDeviceTransport; expiresInMinutes?: number }): Promise<{ enrollment: ConnectedDeviceEnrollment; userCode: string }>;
  listEnrollments(userId: string, options?: { limit?: number; offset?: number; status?: string }): Promise<ConnectedDeviceEnrollment[]>;
  revokeEnrollment(userId: string, enrollmentId: string): Promise<ConnectedDeviceEnrollment>;
  redeemEnrollment(input: { code: string; deviceName?: string; deviceKind?: string; platform?: string; client?: { kind?: string; version?: string }; mqttCertificateProof?: MqttCertificateProof }): Promise<{ device: ConnectedDevice; credential: ConnectedDeviceCredential; deviceKey: string; mqtt?: ProvisionedMqttCredential }>;
  authenticateDeviceKey(rawDeviceKey: string): Promise<{ userId: string; deviceId: string; keyPrefix: string }>;
  activateMqttCredential(rawDeviceKey: string, sessionId: string): Promise<{ userId: string; deviceId: string; keyPrefix: string }>;
  rotateDeviceCredential(userId: string, deviceId: string): Promise<{ credential: ConnectedDeviceCredential; deviceKey: string; mqtt?: ProvisionedMqttCredential }>;
  rotateDeviceCredentialWithDeviceKey(rawDeviceKey: string, mqttCertificateProof?: MqttCertificateProof): Promise<{ credential: ConnectedDeviceCredential; deviceKey: string; mqtt?: ProvisionedMqttCredential }>;
  uploadDeviceMediaWithDeviceKey(rawDeviceKey: string, input: { buffer: Buffer; mimeType: string; fileSize: number; source?: string; eventType?: string; reason?: string; metadata?: Record<string, unknown> }): Promise<ConnectedDeviceMediaUploadResult>;
  listDevices(userId: string): Promise<Array<ConnectedDevice & { latestConnection?: ConnectedDeviceConnection; health?: ConnectedDeviceHealthSummary }>>;
  getDevice(userId: string, deviceId: string): Promise<ConnectedDevice & { latestConnection?: ConnectedDeviceConnection; health?: ConnectedDeviceHealthSummary }>;
  updateDevice(userId: string, deviceId: string, changes: { label?: string; defaultPermissions?: Partial<ConnectedDevicePermissions>; defaultAllowedRoots?: string[]; defaultWorkingDirectory?: string }): Promise<ConnectedDevice>;
  revokeDevice(userId: string, deviceId: string): Promise<{ device: ConnectedDevice; activeSessionIds: string[] }>;
  deleteDevice(userId: string, deviceId: string): Promise<void>;
  disconnectDevice(userId: string, deviceId: string): Promise<{ device: ConnectedDevice; activeSessionIds: string[] }>;
  listConnections(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]>;
  registerLocalAgentConnection(input: RegisterLocalAgentConnectionInput): Promise<{ device: ConnectedDevice; connection: ConnectedDeviceConnection }>;
  refreshDeviceCapabilities(sessionId: string, input: RefreshConnectedDeviceCapabilitiesInput): Promise<{ device: ConnectedDevice; connection: ConnectedDeviceConnection; ack: ConnectedDeviceCapabilityRefreshAck }>;
  assertDeviceActionAvailable(userId: string, deviceId: string, action: string): Promise<void>;
  markLocalAgentHeartbeat(sessionId: string, ownerGeneration?: number, eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth): Promise<void>;
  markStaleConnectionsOffline(
    cutoff: Date,
    lease?: {
      ownerId: string;
      now: Date;
      expiresAt: Date;
    },
  ): Promise<number>;
  markConnectionDisconnected(sessionId: string, ownerGeneration?: number): Promise<void>;
  createEmbeddedDeviceSessionWithDeviceKey(rawDeviceKey: string, input: RegisterEmbeddedDeviceSessionInput): Promise<{ sessionId: string; serverTime: string; pollIntervalMs: number; maxCommandsPerCheckIn: number; maxPayloadBytes: number }>;
  checkInEmbeddedDeviceWithDeviceKey(rawDeviceKey: string, input: { sessionId: string; results?: EmbeddedDeviceCommandResultInput[]; events?: EmbeddedDeviceEventInput[] }): Promise<{ serverTime: string; pollIntervalMs: number; commands: Array<{ id: string; action: string; payload?: unknown; expiresAt: string }>; eventAcknowledgments?: Array<{ sourceEventId: string; status: "accepted" | "duplicate" | "expired" | "rejected" }> }>;
  enqueueCommand(userId: string, input: { commandId?: string; deviceId: string; actionAuditId?: string; action: string; payload?: unknown; requiredPermission: ConnectedDevicePermissionCategory; timeoutMs?: number; idempotencyKey?: string }): Promise<ConnectedDeviceCommand>;
  completeDirectCommand(userId: string, input: { deviceId: string; commandId: string; status: "succeeded" | "failed" | "outcome_unknown"; resultPayload?: unknown; lastError?: string }): Promise<ConnectedDeviceCommand>;
  waitForCommandResult(userId: string, commandId: string, timeoutMs: number): Promise<ConnectedDeviceCommand>;
  cancelCommand(userId: string, deviceId: string, commandId: string): Promise<ConnectedDeviceCommand>;
  reconcileMqttBrokerCredentials(limit?: number): Promise<number>;
  startActionAudit(input: { userId: string; sessionId?: string; deviceId?: string; runtimeKind?: ConnectedDeviceRuntimeKind; action: string; permissionCategory: ConnectedDevicePermissionCategory; targetSummary?: string }): Promise<ConnectedDeviceActionAudit | undefined>;
  completeActionAudit(auditId: string | undefined, status: ConnectedDeviceActionAuditStatus, error?: string): Promise<void>;
  listAudit(userId: string, deviceId: string, options?: { limit?: number; offset?: number }): Promise<ConnectedDeviceActionAudit[]>;
  listCommandHistory(userId: string, options?: { deviceId?: string; status?: string; statusGroup?: "attention"; action?: string; runtimeKind?: string; from?: Date; to?: Date; limit?: number; offset?: number }): Promise<ConnectedDeviceCommandHistoryItem[]>;
  ingestDeviceEvent(input: AuthenticatedConnectedDevicePrincipal & ConnectedDeviceEventIngressInput): Promise<{ status: "accepted" | "duplicate" | "expired" | "rejected"; event?: ConnectedDeviceEvent }>;
  recordDeviceEvent(input: Omit<AuthenticatedConnectedDevicePrincipal, "ingressTransport"> & ConnectedDeviceEventIngressInput & { ingressTransport?: ConnectedDeviceEventIngressTransport }): Promise<ConnectedDeviceEvent | undefined>;
  listUserEvents(userId: string, options?: { limit?: number; offset?: number; eventType?: string; severity?: ConnectedDeviceEventSeverity; hasMedia?: boolean; from?: Date; to?: Date }): Promise<ConnectedDeviceEvent[]>;
  listEvents(userId: string, deviceId: string, options?: { limit?: number; offset?: number; eventType?: string; severity?: ConnectedDeviceEventSeverity; hasMedia?: boolean; from?: Date; to?: Date }): Promise<ConnectedDeviceEvent[]>;
  pruneEvents(options: { olderThan?: Date; maxEventsPerDevice?: number; batchSize?: number; maxBatches?: number; abortSignal?: AbortSignal }): Promise<{ deletedOldEvents: number; deletedOverflowEvents: number }>;
  createEventRule(userId: string, input: { name?: string; enabled?: boolean; deviceId?: string | null; eventType?: string; condition?: ConnectedDeviceEventRuleCondition | null; cooldownSeconds?: number; failureBackoffSeconds?: number; hourlyAttemptLimit?: number; effects?: ConnectedDeviceEventRuleEffect[]; originConversationId?: string | null }, managementScope?: ConnectedDeviceEventWatcher["managementScope"], reservedId?: string): Promise<ConnectedDeviceEventWatcher>;
  updateEventRule(userId: string, ruleId: string, input: { name?: string; enabled?: boolean; deviceId?: string | null; eventType?: string; condition?: ConnectedDeviceEventRuleCondition | null; cooldownSeconds?: number; failureBackoffSeconds?: number; hourlyAttemptLimit?: number; effects?: ConnectedDeviceEventRuleEffect[]; originConversationId?: string | null }): Promise<ConnectedDeviceEventWatcher>;
  deleteEventRule(userId: string, ruleId: string): Promise<void>;
  listEventRules(userId: string, options?: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number; offset?: number }): Promise<ConnectedDeviceEventWatcher[]>;
}
