import { inject, injectable, optional } from "inversify";
import type { ArtifactChunkFrame, JsonObject } from "@gaia-framework/connected-device-protocol";
import type { ConnectedDeviceCommand, ConnectedDeviceEventDeliveryHealth } from "../../domain/entities/ConnectedDevice.js";
import type { ConnectedDeviceRepository } from "../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { DeviceTypes } from "../../infrastructure/di/types.js";
import type { ConnectedDeviceAppService } from "./ConnectedDeviceAppService.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { ConnectedDeviceArtifactIngress } from "../ports/services/ConnectedDeviceArtifactIngress.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import { RealtimeMediaControlBridge } from "../../../../shared/application/services/media/RealtimeMediaControlBridge.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { RealtimeMediaDownlinkMessage, RealtimeMediaUplinkMessage } from "../../../../shared/application/services/media/RealtimeMediaControlBridge.js";

const COMMAND_LEASE_MS = 15_000;

@injectable()
export class ConnectedDeviceMqttGatewayService {
  @inject(CoreTypes.MetricsService) @optional()
  private readonly metrics?: MetricsService;

  constructor(
    @inject(DeviceTypes.ConnectedDeviceRepository) private readonly repository: ConnectedDeviceRepository,
    @inject(DeviceTypes.ConnectedDeviceAppService) private readonly devices: ConnectedDeviceAppService,
    @inject(DeviceTypes.ConnectedDeviceArtifactIngress) private readonly artifactIngress: ConnectedDeviceArtifactIngress,
    @inject(SharedTypes.RealtimeMediaControlBridge) private readonly realtimeMediaBridge: RealtimeMediaControlBridge,
  ) {}

  registerRealtimeMediaPublisher(publisher: (deviceId: string, message: RealtimeMediaDownlinkMessage) => Promise<void>): () => void {
    return this.realtimeMediaBridge.registerMqttPublisher(publisher);
  }

  async acceptRealtimeMedia(deviceId: string, message: RealtimeMediaUplinkMessage): Promise<void> {
    const device = await this.requireMqttDevice(deviceId);
    await this.realtimeMediaBridge.accept({
      userId: device.userId,
      deviceId: device.id,
      sessionId: message.payload.sessionId,
      transport: "mqtt",
      message,
    });
  }

  async acceptHello(deviceId: string, payload: JsonObject): Promise<{ sessionId: string; deviceId: string }> {
    const device = await this.requireMqttDevice(deviceId);
    const sessionId = requiredString(payload.sessionId, "sessionId", 160);
    await this.devices.registerLocalAgentConnection({
      userId: device.userId,
      deviceId: device.id,
      sessionId,
      reconnectDisconnectedMqttSession: true,
      connectionId: optionalString(payload.connectionId, 160),
      ownerGeneration: optionalInteger(payload.ownerGeneration) ?? 0,
      hello: {
        deviceName: optionalString(payload.deviceName, 120),
        platform: optionalString(payload.platform, 80),
        allowedRoots: stringArray(payload.allowedRoots, 50, 1_024),
        workingDirectory: optionalString(payload.workingDirectory, 1_024),
        permissions: record(payload.permissions) as never,
        client: record(payload.client) as never,
        deviceKind: optionalString(payload.deviceKind, 80),
        supportedActions: stringArray(payload.supportedActions, 100, 160),
        actionDescriptors: array(payload.actionDescriptors) as never,
        actionAvailability: array(payload.actionAvailability) as never,
        supportedEvents: stringArray(payload.supportedEvents, 100, 160),
        eventDescriptors: array(payload.eventDescriptors) as never,
        identityMode: optionalString(payload.identityMode, 40) as never,
        transport: "mqtt",
        physicalLink: "mqtt",
        parentDeviceId: optionalString(payload.parentDeviceId, 160),
        gatewayDeviceId: optionalString(payload.gatewayDeviceId, 160),
        components: array(payload.components) as never,
        runtime: record(payload.runtime) as never,
        eventDeliveryHealth: record(payload.eventDeliveryHealth) as never,
        realtimeMediaSources: array(payload.realtimeMediaSources) as never,
      },
    });
    this.metrics?.incrementCounter("connected_device_mqtt_connections_total", 1, { outcome: "connected" });
    return { sessionId, deviceId: device.id };
  }

  async acceptHeartbeat(deviceId: string, payload: JsonObject): Promise<string> {
    const device = await this.requireMqttDevice(deviceId);
    const sessionId = requiredString(payload.sessionId, "sessionId", 160);
    const connection = await this.repository.findConnectionBySessionId(sessionId);
    if (connection?.userId !== device.userId || connection.deviceId !== device.id || connection.transport !== "mqtt") {
      throw new AppError(403, "MQTT heartbeat does not match an active device session", { code: "mqtt_session_mismatch" });
    }
    await this.devices.markLocalAgentHeartbeat(
      sessionId,
      connection.ownerGeneration ?? 0,
      record(payload.eventDeliveryHealth) as ConnectedDeviceEventDeliveryHealth | undefined,
    );
    return sessionId;
  }

  async resolveActiveSession(deviceId: string): Promise<string> {
    const device = await this.requireMqttDevice(deviceId);
    const connections = await this.repository.listActiveConnectionsForDevice(device.userId, device.id);
    const connection = connections
      .filter(candidate => candidate.transport === "mqtt" && candidate.status === "connected")
      .sort((left, right) => (right.connectedAt?.getTime() ?? right.updatedAt.getTime())
        - (left.connectedAt?.getTime() ?? left.updatedAt.getTime()))[0];
    if (!connection) {
      throw new AppError(409, "MQTT device has not completed hello registration", { code: "mqtt_session_required" });
    }
    return connection.sessionId;
  }

  async acceptCapabilitySnapshot(deviceId: string, sessionId: string, payload: JsonObject): Promise<void> {
    await this.requireMqttDevice(deviceId);
    const snapshot = record(payload.snapshot);
    if (!snapshot) throw new AppError(400, "MQTT capability snapshot is malformed", { code: "mqtt_capability_invalid" });
    await this.devices.refreshDeviceCapabilities(sessionId, {
      snapshotVersion: requiredInteger(snapshot.snapshotVersion, "snapshotVersion"),
      correlationId: requiredString(snapshot.correlationId, "correlationId", 120),
      supportedActions: stringArray(snapshot.supportedActions, 100, 160),
      actionDescriptors: array(snapshot.actionDescriptors) as never,
      actionAvailability: array(snapshot.actionAvailability) as never,
      supportedEvents: stringArray(snapshot.supportedEvents, 100, 160),
      eventDescriptors: array(snapshot.eventDescriptors) as never,
      components: array(snapshot.components) as never,
      realtimeMediaSources: array(snapshot.realtimeMediaSources) as never,
    });
  }

  async acceptDisconnect(deviceId: string, sessionId: string): Promise<void> {
    const device = await this.requireMqttDevice(deviceId, true);
    const connection = await this.repository.findConnectionBySessionId(sessionId);
    if (connection?.userId !== device.userId || connection.deviceId !== device.id || connection.transport !== "mqtt") {
      throw new AppError(403, "MQTT disconnect does not match a device session", { code: "mqtt_session_mismatch" });
    }
    await this.devices.markConnectionDisconnected(connection.sessionId, connection.ownerGeneration ?? 0);
    this.metrics?.incrementCounter("connected_device_mqtt_connections_total", 1, { outcome: "disconnected" });
  }

  async ingestEvent(deviceId: string, sessionId: string, payload: JsonObject) {
    const device = await this.requireMqttDevice(deviceId);
    return this.devices.ingestDeviceEvent({
      userId: device.userId,
      sessionId,
      ingressTransport: "mqtt",
      eventType: requiredString(payload.event, "event", 160),
      payload: payload.payload,
      severity: optionalString(payload.severity, 20) as never,
      occurredAt: optionalString(payload.occurredAt, 80),
      sourceEventId: requiredString(payload.sourceEventId, "sourceEventId", 128),
      streamKey: optionalString(payload.streamKey, 160),
      deliveryMode: optionalString(payload.deliveryMode, 40) as never,
    });
  }

  leaseCommands(limit = 50): Promise<ConnectedDeviceCommand[]> {
    const now = new Date();
    return this.repository.leaseCommandsForTransport({
      transport: "mqtt",
      limit,
      now,
      leaseExpiresAt: new Date(now.getTime() + COMMAND_LEASE_MS),
    });
  }

  leaseCommandCancellations(limit = 50): Promise<ConnectedDeviceCommand[]> {
    const now = new Date();
    return this.repository.leaseCommandCancellationsForTransport({
      transport: "mqtt",
      limit,
      now,
      leaseExpiresAt: new Date(now.getTime() + COMMAND_LEASE_MS),
    });
  }

  markCommandCancellationDispatched(commandId: string): Promise<boolean> {
    return this.repository.markCommandCancellationDispatched({ commandId, dispatchedAt: new Date() });
  }

  async acceptCommandCancellationAcknowledgment(deviceId: string, input: {
    commandId: string;
    commandHash: string;
    status: "applied" | "already_terminal" | "not_active" | "conflict";
  }): Promise<void> {
    const device = await this.requireMqttDevice(deviceId);
    const command = await this.repository.findCommandById(input.commandId);
    if (command?.deviceId !== device.id || command.userId !== device.userId || command.transport !== "mqtt") {
      throw new AppError(404, "MQTT command was not found", { code: "mqtt_command_not_found" });
    }
    if (command.commandHash !== input.commandHash || input.status === "conflict") {
      throw new AppError(409, "MQTT cancellation acknowledgment conflicted with the command", { code: "mqtt_command_hash_conflict" });
    }
    if (command.status !== "canceled") return;
    await this.repository.acknowledgeCommandCancellation({
      commandId: command.id,
      userId: device.userId,
      deviceId,
      commandHash: input.commandHash,
      status: input.status,
      acknowledgedAt: new Date(),
    });
    this.metrics?.incrementCounter("connected_device_command_cancellations_total", 1, {
      transport: "mqtt",
      outcome: input.status,
    });
  }

  async acceptCommandReceipt(deviceId: string, commandId: string): Promise<void> {
    const device = await this.requireMqttDevice(deviceId);
    const command = await this.repository.findCommandById(commandId);
    if (command?.deviceId !== device.id || command.userId !== device.userId || command.transport !== "mqtt") {
      throw new AppError(404, "MQTT command was not found", { code: "mqtt_command_not_found" });
    }
    const receivedAt = new Date();
    await this.repository.markCommandReceived({ commandId, userId: device.userId, deviceId, receivedAt });
    this.metrics?.incrementCounter("connected_device_commands_total", 1, { transport: "mqtt", outcome: "received" });
    this.metrics?.recordHistogram("connected_device_command_receipt_latency_ms", Math.max(0, receivedAt.getTime() - command.createdAt.getTime()), { transport: "mqtt" });
  }

  async acceptCommandResult(deviceId: string, input: {
    commandId: string;
    commandHash: string;
    certainty: "known" | "outcome_unknown";
    success: boolean;
    result?: unknown;
    error?: string;
  }): Promise<void> {
    const device = await this.requireMqttDevice(deviceId);
    const command = await this.repository.findCommandById(input.commandId);
    if (command?.deviceId !== device.id || command.userId !== device.userId || command.transport !== "mqtt") {
      throw new AppError(404, "MQTT command was not found", { code: "mqtt_command_not_found" });
    }
    if (command.commandHash !== input.commandHash) {
      throw new AppError(409, "MQTT command hash did not match", { code: "mqtt_command_hash_conflict" });
    }
    if (command.status === "canceled") {
      if (!command.cancellationAcknowledgedAt) {
        await this.repository.acknowledgeCommandCancellation({
          commandId: command.id,
          userId: device.userId,
          deviceId,
          commandHash: input.commandHash,
          status: "already_terminal",
          acknowledgedAt: new Date(),
        });
      }
      return;
    }
    if (["succeeded", "failed", "outcome_unknown", "expired"].includes(command.status)) return;
    const completedAt = new Date();
    const outcome = commandOutcome(input);
    const completed = await this.repository.completeCommand({
      commandId: input.commandId,
      userId: device.userId,
      deviceId,
      status: outcome,
      resultPayload: input.result,
      lastError: input.error?.slice(0, 500),
      completedAt,
    });
    if (completed?.status !== outcome) return;
    this.metrics?.incrementCounter("connected_device_commands_total", 1, { transport: "mqtt", outcome });
    this.metrics?.recordHistogram("connected_device_command_result_latency_ms", Math.max(0, completedAt.getTime() - command.createdAt.getTime()), { transport: "mqtt", certainty: input.certainty });
  }

  async startArtifact(deviceId: string, sessionId: string, payload: JsonObject) {
    const context = await this.artifactContext(deviceId, sessionId);
    const parent = record(payload.parent);
    if (!parent) throw new AppError(400, "MQTT artifact parent is invalid", { code: "mqtt_artifact_invalid" });
    return this.artifactIngress.start({
      ...context,
      transferId: requiredString(payload.transferId, "transferId", 128),
      purpose: requiredString(payload.purpose, "purpose", 128),
      contentType: requiredString(payload.contentType, "contentType", 160),
      size: requiredInteger(payload.size, "size"),
      sha256: requiredString(payload.sha256, "sha256", 64),
      parent: {
        type: requiredString(parent.type, "parent.type", 16) as "command" | "event",
        id: requiredString(parent.id, "parent.id", 128),
      },
    });
  }

  async acceptArtifactChunk(deviceId: string, sessionId: string, frame: ArtifactChunkFrame) {
    const context = await this.artifactContext(deviceId, sessionId);
    return this.artifactIngress.acceptChunk({
      ...context,
      transferId: frame.transferId,
      sequence: frame.sequence,
      offset: frame.offset,
      sha256: frame.sha256,
      bytes: Buffer.from(frame.bytes),
    });
  }

  async completeArtifact(deviceId: string, sessionId: string, transferId: string) {
    const context = await this.artifactContext(deviceId, sessionId);
    return this.artifactIngress.complete({ ...context, transferId });
  }

  async cancelArtifact(deviceId: string, sessionId: string, transferId: string): Promise<void> {
    const context = await this.artifactContext(deviceId, sessionId);
    await this.artifactIngress.cancel({ ...context, transferId });
  }

  private async artifactContext(deviceId: string, sessionId: string) {
    const device = await this.requireMqttDevice(deviceId);
    const connection = await this.repository.findConnectionBySessionId(sessionId);
    if (connection?.userId !== device.userId || connection.deviceId !== device.id
      || connection.transport !== "mqtt" || connection.status !== "connected") {
      throw new AppError(403, "MQTT artifact session does not match the device", { code: "mqtt_session_mismatch" });
    }
    return {
      userId: device.userId,
      deviceId: device.id,
      sessionId,
      connectionId: connection.id,
      transport: "mqtt" as const,
    };
  }

  private async requireMqttDevice(deviceId: string, allowRevoked = false) {
    const device = await this.repository.findDeviceByGlobalId(deviceId);
    if (device?.transport !== "mqtt" || (!allowRevoked && device.status === "revoked")) {
      throw new AppError(403, "MQTT device is not authorized", { code: "mqtt_device_not_authorized" });
    }
    return device;
  }
}

function commandOutcome(input: { certainty: "known" | "outcome_unknown"; success: boolean }): "succeeded" | "failed" | "outcome_unknown" {
  if (input.certainty === "outcome_unknown") return "outcome_unknown";
  return input.success ? "succeeded" : "failed";
}

function record(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function array(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function optionalString(value: unknown, maximumLength: number): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= maximumLength ? value : undefined;
}

function requiredString(value: unknown, label: string, maximumLength: number): string {
  const normalized = optionalString(value, maximumLength);
  if (!normalized) throw new AppError(400, `MQTT ${label} is invalid`, { code: "mqtt_message_invalid" });
  return normalized;
}

function optionalInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
}

function requiredInteger(value: unknown, label: string): number {
  const normalized = optionalInteger(value);
  if (normalized === undefined) throw new AppError(400, `MQTT ${label} is invalid`, { code: "mqtt_message_invalid" });
  return normalized;
}

function stringArray(value: unknown, maximumItems: number, maximumLength: number): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > maximumItems || value.some(item => typeof item !== "string" || item.length === 0 || item.length > maximumLength)) {
    throw new AppError(400, "MQTT string collection is invalid", { code: "mqtt_message_invalid" });
  }
  return [...value] as string[];
}
