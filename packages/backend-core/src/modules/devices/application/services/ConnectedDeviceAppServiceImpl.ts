import { inject, injectable, optional } from "inversify";
import bcrypt from "bcrypt";
import crypto, { randomBytes } from "node:crypto";
import { validateProtocolId, type RealtimeMediaSourceDescriptor } from "@gaia-framework/connected-device-protocol";
import { compareOrdinalStrings } from "@gaia-framework/workspace-machine-protocol/ordinal";
import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { ConfigService } from "@gaia-framework/config";
import { MediaAppService } from "../../../../core/application/services/media/MediaAppService.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { ConnectedDevice, ConnectedDeviceActionAudit, ConnectedDeviceActionAuditStatus, ConnectedDeviceActionAvailability, ConnectedDeviceActionAvailabilityStatus, ConnectedDeviceCapabilityRefreshStatus, ConnectedDeviceCommandHistoryItem, ConnectedDeviceComponent, ConnectedDeviceComponentStatus, ConnectedDeviceConnection, ConnectedDeviceCredential, ConnectedDeviceCredentialScope, ConnectedDeviceCommand, ConnectedDeviceEnrollment, ConnectedDeviceEvent, ConnectedDeviceEventDeliveryHealth, ConnectedDeviceEventRuleCondition, ConnectedDeviceEventRuleEffect, ConnectedDeviceEventSeverity, ConnectedDeviceEventWatcher, ConnectedDeviceHealthSummary, ConnectedDeviceIdentityMode, ConnectedDevicePermissionCategory, ConnectedDevicePermissions, ConnectedDeviceRuntimeKind, ConnectedDeviceRuntimeMetadata, ConnectedDeviceTransport, DeviceActionDescriptor, DeviceActionParameterDescriptor, DeviceActionParameterOption, DeviceActionParameterValue, DeviceEventDescriptor } from "../../domain/entities/ConnectedDevice.js";
import { ConnectedDeviceRepository } from "../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { ConnectedDeviceAppService, ConnectedDeviceCapabilityRefreshAck, RefreshConnectedDeviceCapabilitiesInput, RegisterEmbeddedDeviceSessionInput, RegisterLocalAgentConnectionInput } from "./ConnectedDeviceAppService.js";
import { DeviceTypes } from "../../infrastructure/di/types.js";
import { ConnectedDeviceInvocationSession } from "../../../../shared/application/services/devices/ConnectedDeviceSessionAuthority.js";
import { ConnectedDeviceEventWatcherService } from "./ConnectedDeviceEventWatcherService.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import { ConnectedDeviceEventIngestionService } from "./ConnectedDeviceEventIngestionService.js";
import { MqttCredentialProvisionerRegistry, type MqttCertificateProof, type ProvisionedMqttCredential } from "../ports/services/MqttCredentialProvisioner.js";
import type { ConnectedDeviceArtifactRepository } from "../../domain/ports/repositories/ConnectedDeviceArtifactRepository.js";
import type { ConnectedDeviceArtifactIngress } from "../ports/services/ConnectedDeviceArtifactIngress.js";

import { watcherEventIntakeType, type WatcherEventIntake } from "./WatcherEventIntake.js";

type CapabilityRefreshContext = {
  connection: ConnectedDeviceConnection;
  device: ConnectedDevice;
};

type CapabilitySnapshotIdentity = {
  snapshotVersion: number;
  correlationId: string;
};

type ResolvedCapabilityRefreshPayload = {
  supportedActions: string[] | undefined;
  actionDescriptors: DeviceActionDescriptor[] | undefined;
  actionAvailability: ConnectedDeviceActionAvailability[] | undefined;
  supportedEvents: string[] | undefined;
  eventDescriptors: DeviceEventDescriptor[] | undefined;
  components: ConnectedDeviceComponent[] | undefined;
  realtimeMediaSources: RealtimeMediaSourceDescriptor[] | undefined;
};

type ConnectedDeviceEventDeliveryMode = "best_effort" | "latest_state" | "durable_event";
type ConnectedDeviceEventIngressTransport = "local_agent_websocket" | "mqtt" | "usb_serial_bridge" | "embedded_http";
type IngestDeviceEventInput = {
  userId: string;
  sessionId: string;
  ownerGeneration?: number;
  eventType: string;
  payload?: unknown;
  severity?: ConnectedDeviceEventSeverity;
  occurredAt?: string;
  sourceEventId?: string;
  streamKey?: string;
  deliveryMode?: ConnectedDeviceEventDeliveryMode;
  ingressTransport: ConnectedDeviceEventIngressTransport;
};
type EmbeddedDeviceEventInput = {
  event: string;
  payload?: unknown;
  severity?: ConnectedDeviceEventSeverity;
  occurredAt?: string;
  sourceEventId?: string;
  streamKey?: string;
  deliveryMode?: ConnectedDeviceEventDeliveryMode;
};
type IngestDeviceEventResult = {
  status: "accepted" | "duplicate" | "expired" | "rejected";
  event?: ConnectedDeviceEvent;
};
type ActiveEventConnection = ConnectedDeviceConnection & { deviceId: string };
type DeviceEventContext = { connection: ActiveEventConnection; device: ConnectedDevice };

@injectable()
export class ConnectedDeviceAppServiceImpl implements ConnectedDeviceAppService {
  @inject(CoreTypes.MetricsService) @optional()
  private readonly metricsService?: MetricsService;

  @inject(DeviceTypes.ConnectedDeviceArtifactIngress) @optional()
  private readonly artifactIngress?: ConnectedDeviceArtifactIngress;

  private static readonly DEFAULT_ENROLLMENT_TTL_MINUTES = 10;
  private static readonly MAX_ENROLLMENT_TTL_MINUTES = 60;
  private static readonly MAX_REDEEM_ATTEMPTS = 5;
  private static readonly MAX_EVENT_PAYLOAD_BYTES = 16_384;
  private static readonly LOCAL_AGENT_DEVICE_KEY_SCOPES: ConnectedDeviceCredentialScope[] = [
    "local_agent.session:create",
    "local_agent.session:verify",
    "local_agent.connect",
  ];
  private static readonly EMBEDDED_DEVICE_KEY_SCOPES: ConnectedDeviceCredentialScope[] = [
    "embedded.session:create",
    "embedded.check_in",
  ];
  private static readonly EMBEDDED_POLL_INTERVAL_MS = 1_000;
  private static readonly EMBEDDED_MAX_COMMANDS_PER_CHECK_IN = 5;
  private static readonly EMBEDDED_COMMAND_LEASE_MS = 15_000;
  private static readonly EMBEDDED_DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
  private static readonly MAX_CAPABILITY_SNAPSHOT_VERSION = 2_147_483_647;
  private static readonly HELLO_CAPABILITY_CORRELATION_ID = "local_agent_hello";

  constructor(
    @inject(DeviceTypes.ConnectedDeviceRepository) private readonly repository: ConnectedDeviceRepository,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.MediaAppService) private readonly mediaAppService: MediaAppService,
    @inject(DeviceTypes.ConnectedDeviceEventWatcherService)
    private readonly eventWatcherService: ConnectedDeviceEventWatcherService,
    @inject(DeviceTypes.ConnectedDeviceEventIngestionService)
    private readonly eventIngestionService: ConnectedDeviceEventIngestionService,
    @inject(DeviceTypes.MqttCredentialProvisionerRegistry)
    private readonly mqttProvisioners: MqttCredentialProvisionerRegistry = new MqttCredentialProvisionerRegistry(),
    @inject(DeviceTypes.ConnectedDeviceArtifactRepository)
    private readonly artifactRepository: ConnectedDeviceArtifactRepository,
    @inject(watcherEventIntakeType) @optional() private readonly watcherIntake?: WatcherEventIntake,
  ) {}

  async createEnrollment(
    userId: string,
    input: { label?: string; deviceKind?: string; deviceName?: string; runtimeKind?: ConnectedDeviceRuntimeKind; transport?: ConnectedDeviceTransport; expiresInMinutes?: number } = {},
  ): Promise<{ enrollment: ConnectedDeviceEnrollment; userCode: string }> {
    if (!userId) {
      throw new AppError(401, "User is required to create a connected device enrollment", { code: "unauthorized" });
    }

    const now = new Date();
    const userCode = this.generateUserCode();
    const ttlMinutes = Math.min(
      input.expiresInMinutes ?? ConnectedDeviceAppServiceImpl.DEFAULT_ENROLLMENT_TTL_MINUTES,
      ConnectedDeviceAppServiceImpl.MAX_ENROLLMENT_TTL_MINUTES,
    );
    const runtimeKind = this.normalizeRuntimeKind(input.runtimeKind);
    const enrollment: ConnectedDeviceEnrollment = {
      id: uuidv4(),
      userId,
      status: "pending",
      requestedLabel: input.label,
      requestedDeviceKind: input.deviceKind,
      requestedDeviceName: input.deviceName,
      runtimeKind,
      requestedTransport: this.normalizeTransport(input.transport, runtimeKind),
      userCodeHash: await bcrypt.hash(this.normalizeUserCode(userCode), 10),
      userCodeLookupHash: this.hashUserCodeLookup(userCode),
      redeemAttemptCount: 0,
      expiresAt: new Date(now.getTime() + ttlMinutes * 60_000),
      createdAt: now,
      updatedAt: now,
    };

    return {
      enrollment: await this.repository.createEnrollment(enrollment),
      userCode,
    };
  }

  async listEnrollments(userId: string, options: { limit?: number; offset?: number; status?: string } = {}): Promise<ConnectedDeviceEnrollment[]> {
    const status = options.status ? this.normalizeDescriptorText(options.status, 40) : undefined;
    return this.repository.listEnrollments(userId, {
      limit: options.limit,
      offset: options.offset,
      status,
    });
  }

  async revokeEnrollment(userId: string, enrollmentId: string): Promise<ConnectedDeviceEnrollment> {
    const enrollment = await this.repository.findEnrollmentById(userId, enrollmentId);
    if (!enrollment) {
      throw new AppError(404, "Connected device enrollment not found", { code: "connected_device_enrollment_not_found" });
    }

    if (enrollment.status !== "pending" || enrollment.consumedAt || enrollment.revokedAt) {
      return enrollment;
    }

    const now = new Date();
    const updated = await this.repository.claimPendingEnrollment(enrollment.id, {
      status: "revoked",
      revokedAt: now,
      updatedAt: now,
    });
    if (updated) return updated;
    return await this.repository.findEnrollmentById(userId, enrollmentId) ?? enrollment;
  }

  async redeemEnrollment(input: {
    code: string;
    deviceName?: string;
    deviceKind?: string;
    platform?: string;
    client?: { kind?: string; version?: string };
    mqttCertificateProof?: MqttCertificateProof;
  }): Promise<{ device: ConnectedDevice; credential: ConnectedDeviceCredential; deviceKey: string; mqtt?: ProvisionedMqttCredential }> {
    const enrollment = await this.findRedeemableEnrollment(input.code);
    const now = new Date();
    const deviceId = uuidv4();
    let mqtt: ProvisionedMqttCredential | undefined;
    if (enrollment.requestedTransport === "mqtt") {
      try {
        mqtt = await this.mqttProvisioners.getRequired().provision({
          deviceId,
          enrollmentId: enrollment.id,
          certificateProof: input.mqttCertificateProof,
          certificateProofPurpose: "enrollment",
          certificateProofBinding: input.code,
        });
      } catch (error) {
        this.loggerService.warn("MQTT connected-device credential provisioning failed", {
          category: "mqtt_provisioning_unavailable",
        });
        throw new AppError(503, "MQTT device enrollment is temporarily unavailable", {
          code: "mqtt_provisioning_unavailable",
          cause: error instanceof Error ? error : new Error("Unknown MQTT provisioning failure"),
        });
      }
    }

    const device: ConnectedDevice = {
      id: deviceId,
      userId: enrollment.userId,
      label: enrollment.requestedLabel ?? input.deviceName ?? enrollment.requestedDeviceName,
      deviceName: enrollment.requestedDeviceName ?? input.deviceName,
      deviceKind: input.deviceKind ?? enrollment.requestedDeviceKind,
      platform: input.platform,
      runtimeKind: enrollment.runtimeKind,
      identityMode: "standalone",
      transport: enrollment.requestedTransport,
      physicalLink: this.defaultPhysicalLink(enrollment.requestedTransport),
      clientKind: input.client?.kind,
      clientVersion: input.client?.version,
      status: "offline",
      trusted: true,
      defaultAllowedRoots: [],
      defaultPermissions: this.normalizePermissions(),
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
    const { rawDeviceKey, keyPrefix } = this.generateDeviceKey();
    const credential: ConnectedDeviceCredential = {
      id: uuidv4(),
      userId: enrollment.userId,
      deviceId,
      method: "device_key",
      transport: enrollment.requestedTransport,
      brokerCredentialId: mqtt?.brokerCredentialId,
      brokerProvider: mqtt?.provider ?? (mqtt ? "mosquitto" : null),
      brokerAuthenticationMethod: mqtt?.authentication?.type ?? (mqtt ? "username_password" : null),
      brokerCertificateThumbprint: mqtt?.provider === "azure_event_grid" ? mqtt.authentication.thumbprintSha256 : null,
      brokerCertificateExpiresAt: mqtt?.provider === "azure_event_grid" ? new Date(mqtt.authentication.expiresAt) : null,
      brokerResourceId: mqtt?.brokerResourceId ?? null,
      activationStatus: "active",
      activatedAt: now,
      keyHash: await bcrypt.hash(rawDeviceKey, 10),
      keyPrefix,
      scopes: this.deviceKeyScopesForRuntime(enrollment.runtimeKind),
      createdByEnrollmentId: enrollment.id,
      createdAt: now,
      updatedAt: now,
    };
    try {
      const consumed = await this.repository.consumeEnrollmentAndCreateDevice({
        enrollmentId: enrollment.id,
        consumedAt: now,
        device,
        credential,
      });
      if (!consumed) {
        this.metricsService?.incrementCounter("connected_device_enrollment_claim_conflicts_total");
        throw this.invalidEnrollmentCode();
      }
      return { device: consumed.device, credential: consumed.credential, deviceKey: rawDeviceKey, mqtt };
    } catch (error) {
      if (mqtt) {
        await this.mqttProvisioners.getRequired().revoke(mqtt.brokerCredentialId).catch(() => {
          this.loggerService.error("Failed to revoke an uncommitted MQTT device credential", {
            category: "mqtt_provisioning_compensation_failed",
          });
        });
      }
      throw error;
    }
  }

  async rotateDeviceCredential(userId: string, deviceId: string): Promise<{ credential: ConnectedDeviceCredential; deviceKey: string; mqtt?: ProvisionedMqttCredential }> {
    const device = await this.requireDevice(userId, deviceId);
    this.assertNotRevoked(device);
    if (device.transport === "mqtt"
      && this.configService.getString("connectedDevices.mqtt.provider") === "azure_event_grid") {
      throw new AppError(409, "Azure Event Grid credentials must be rotated by the enrolled device.", {
        code: "mqtt_device_initiated_rotation_required",
      });
    }
    return this.rotateCredentialForDevice(userId, deviceId);
  }

  async rotateDeviceCredentialWithDeviceKey(rawDeviceKey: string, mqttCertificateProof?: MqttCertificateProof): Promise<{ credential: ConnectedDeviceCredential; deviceKey: string; mqtt?: ProvisionedMqttCredential }> {
    const principal = await this.authenticateDeviceKey(rawDeviceKey);
    return this.rotateCredentialForDevice(principal.userId, principal.deviceId, mqttCertificateProof);
  }

  async uploadDeviceMediaWithDeviceKey(
    rawDeviceKey: string,
    input: { buffer: Buffer; mimeType: string; fileSize: number; source?: string; eventType?: string; reason?: string; metadata?: Record<string, unknown> },
  ) {
    if ((this.configService.getOptionalBoolean("connectedDevices.media.enabled") ?? true) !== true) {
      throw new AppError(404, "Connected device media upload is disabled", { code: "connected_device_media_disabled" });
    }
    const allowedMimeTypes = this.configService.getOptionalStringArray("connectedDevices.media.allowedMimeTypes") ?? ["image/jpeg", "image/png"];
    if (!allowedMimeTypes.includes(input.mimeType)) {
      throw new AppError(415, "Connected device media type is not supported", { code: "connected_device_media_type_unsupported" });
    }
    const maxImageBytes = this.configService.getOptionalNumber("connectedDevices.media.maxImageBytes") ?? 5 * 1024 * 1024;
    if (input.fileSize <= 0 || input.buffer.length <= 0) {
      throw new AppError(400, "Connected device media upload is empty", { code: "connected_device_media_empty" });
    }
    if (input.fileSize > maxImageBytes || input.buffer.length > maxImageBytes) {
      throw new AppError(413, "Connected device media upload is too large", { code: "connected_device_media_too_large" });
    }
    const principal = await this.authenticateDeviceKey(rawDeviceKey);
    const [connection] = await this.repository.listActiveConnectionsForDevice(principal.userId, principal.deviceId);
    return this.mediaAppService.ingestConnectedDeviceMedia({
      userId: principal.userId,
      deviceId: principal.deviceId,
      sessionId: connection?.sessionId,
      connectionId: connection?.id,
      buffer: input.buffer,
      mimeType: input.mimeType,
      fileSize: input.fileSize,
      source: input.source,
      eventType: input.eventType,
      reason: input.reason,
      metadata: input.metadata,
    });
  }

  async authenticateDeviceKey(rawDeviceKey: string): Promise<{ userId: string; deviceId: string; keyPrefix: string }> {
    return this.authenticateDeviceKeyForScopes(rawDeviceKey, [
      "local_agent.session:create",
      "local_agent.session:verify",
    ]);
  }

  async activateMqttCredential(rawDeviceKey: string, sessionId: string): Promise<{ userId: string; deviceId: string; keyPrefix: string }> {
    const { credential, device, now } = await this.resolveDeviceKeyForScopes(rawDeviceKey, [
      "local_agent.session:create",
      "local_agent.session:verify",
    ], true);
    if (credential.transport !== "mqtt" || device.transport !== "mqtt") {
      throw new AppError(409, "Device credential is not bound to MQTT", { code: "mqtt_credential_transport_mismatch" });
    }
    const activeConnections = await this.repository.listActiveConnectionsForDevice(credential.userId, credential.deviceId);
    const registeredConnection = activeConnections.some(connection => connection.sessionId === sessionId
      && connection.transport === "mqtt" && connection.status === "connected");
    if (!registeredConnection) {
      throw new AppError(409, "MQTT credential requires a registered broker session", {
        code: "mqtt_credential_session_required",
      });
    }

    if (credential.activationStatus === "pending") {
      const activation = await this.repository.activateCredentialAndRevokeOthers({
        credentialId: credential.id,
        userId: credential.userId,
        deviceId: credential.deviceId,
        activatedAt: now,
      });
      if (!activation) {
        throw new AppError(401, "Device credential is not active", { code: "connected_device_credential_inactive" });
      }
      for (const connection of activeConnections) {
        if (connection.sessionId === sessionId) continue;
        await this.repository.updateConnectionBySessionId(connection.sessionId, {
          status: "disconnected",
          disconnectedAt: now,
          updatedAt: now,
        });
      }
      await this.revokeMqttBrokerCredentials(activation.revoked);
    }

    await this.repository.touchCredentialLastUsedAt(credential.id, now);
    return { userId: credential.userId, deviceId: credential.deviceId, keyPrefix: credential.keyPrefix };
  }

  private async authenticateDeviceKeyForScopes(
    rawDeviceKey: string,
    requiredScopes: ConnectedDeviceCredentialScope[],
  ): Promise<{ userId: string; deviceId: string; keyPrefix: string }> {
    const { credential, now } = await this.resolveDeviceKeyForScopes(rawDeviceKey, requiredScopes, false);
    await this.repository.touchCredentialLastUsedAt(credential.id, now);
    return { userId: credential.userId, deviceId: credential.deviceId, keyPrefix: credential.keyPrefix };
  }

  private async resolveDeviceKeyForScopes(
    rawDeviceKey: string,
    requiredScopes: ConnectedDeviceCredentialScope[],
    allowPending: boolean,
  ): Promise<{ credential: ConnectedDeviceCredential; device: ConnectedDevice; now: Date }> {
    const keyPrefix = this.extractKeyPrefix(rawDeviceKey);
    if (!keyPrefix) {
      throw this.invalidDeviceKey();
    }

    const credential = await this.repository.findCredentialByPrefix(keyPrefix);
    if (!credential || credential.method !== "device_key") {
      throw this.invalidDeviceKey();
    }

    const now = new Date();
    if (credential.revokedAt || (credential.expiresAt && credential.expiresAt <= now)) {
      throw new AppError(401, "Device credential is not active", { code: "connected_device_credential_inactive" });
    }

    if (!requiredScopes.every(scope => credential.scopes.includes(scope))) {
      throw new AppError(403, "Device credential does not include the required scope", { code: "connected_device_credential_scope_denied" });
    }

    const matches = await bcrypt.compare(rawDeviceKey, credential.keyHash);
    if (!matches) {
      throw this.invalidDeviceKey();
    }

    const device = await this.repository.findDeviceById(credential.userId, credential.deviceId);
    if (!device || device.status === "revoked" || device.revokedAt) {
      throw new AppError(401, "Connected device is not active", { code: "connected_device_inactive" });
    }

    if (credential.activationStatus === "pending" && !allowPending) {
      throw new AppError(409, "MQTT credential must connect before activation", {
        code: "mqtt_credential_activation_required",
      });
    }
    return { credential, device, now };
  }

  async listDevices(userId: string): Promise<Array<ConnectedDevice & { latestConnection?: ConnectedDeviceConnection; health?: ConnectedDeviceHealthSummary }>> {
    const devices = await this.repository.listDevices(userId);
    const latestConnections = await this.repository.listLatestConnectionsForDevices(userId, devices.map(device => device.id));
    const health = await this.buildHealthSummaries(userId, devices, latestConnections);
    return devices.map(device => ({
      ...device,
      latestConnection: latestConnections.get(device.id),
      health: health.get(device.id),
    }));
  }

  async getDevice(userId: string, deviceId: string): Promise<ConnectedDevice & { latestConnection?: ConnectedDeviceConnection; health?: ConnectedDeviceHealthSummary }> {
    const device = await this.requireDevice(userId, deviceId);
    const [latestConnection] = await this.repository.listConnections(userId, deviceId);
    const health = await this.buildHealthSummaries(userId, [device], new Map(latestConnection ? [[device.id, latestConnection]] : []));
    return { ...device, latestConnection, health: health.get(device.id) };
  }

  async updateDevice(
    userId: string,
    deviceId: string,
    changes: { label?: string; defaultPermissions?: Partial<ConnectedDevicePermissions>; defaultAllowedRoots?: string[]; defaultWorkingDirectory?: string },
  ): Promise<ConnectedDevice> {
    const device = await this.requireDevice(userId, deviceId);
    this.assertNotRevoked(device);

    const updated = await this.repository.updateDevice(deviceId, userId, {
      label: changes.label ?? device.label,
      defaultAllowedRoots: changes.defaultAllowedRoots ?? device.defaultAllowedRoots,
      defaultWorkingDirectory: changes.defaultWorkingDirectory ?? device.defaultWorkingDirectory,
      defaultPermissions: this.normalizePermissions(changes.defaultPermissions ?? device.defaultPermissions),
      updatedAt: new Date(),
    });

    if (!updated) {
      throw this.deviceNotFound(deviceId);
    }

    return updated;
  }

  async revokeDevice(userId: string, deviceId: string): Promise<{ device: ConnectedDevice; activeSessionIds: string[] }> {
    const activeSessionIds = (await this.repository.listActiveConnectionsForDevice(userId, deviceId)).map(connection => connection.sessionId);
    const now = new Date();
    const device = await this.repository.updateDevice(deviceId, userId, {
      status: "revoked",
      revokedAt: now,
      updatedAt: now,
    });

    if (!device) {
      throw this.deviceNotFound(deviceId);
    }

    for (const sessionId of activeSessionIds) {
      await this.repository.updateConnectionBySessionId(sessionId, {
        status: "revoked",
        disconnectedAt: now,
        updatedAt: now,
      });
    }
    const activeCredentials = await this.repository.listActiveCredentialsForDevice(userId, deviceId);
    await this.repository.revokeActiveCredentialsForDevice(userId, deviceId, now);
    await this.revokeMqttBrokerCredentials(activeCredentials);
    await this.eventWatcherService.disableRulesForDevice(userId, deviceId, "Connected device was revoked");

    return { device, activeSessionIds };
  }

  async deleteDevice(userId: string, deviceId: string): Promise<void> {
    const device = await this.requireDevice(userId, deviceId);
    if (device.status !== "revoked") {
      throw new AppError(409, "Connected device must be revoked before it can be forgotten.", { code: "connected_device_not_revoked" });
    }

    const activeConnections = await this.repository.listActiveConnectionsForDevice(userId, deviceId);
    if (activeConnections.length > 0) {
      throw new AppError(409, "Connected device still has an active connection.", { code: "connected_device_has_active_connections" });
    }

    const deleted = await this.repository.deleteDevice(deviceId, userId);
    if (!deleted) {
      throw this.deviceNotFound(deviceId);
    }
  }

  async disconnectDevice(userId: string, deviceId: string): Promise<{ device: ConnectedDevice; activeSessionIds: string[] }> {
    const device = await this.requireDevice(userId, deviceId);
    const activeSessionIds = (await this.repository.listActiveConnectionsForDevice(userId, deviceId)).map(connection => connection.sessionId);
    const now = new Date();

    for (const sessionId of activeSessionIds) {
      await this.repository.updateConnectionBySessionId(sessionId, {
        status: "disconnected",
        disconnectedAt: now,
        updatedAt: now,
      });
    }

    const updated = await this.repository.updateDevice(deviceId, userId, {
      status: device.status === "revoked" ? "revoked" : "offline",
      updatedAt: now,
    });

    return { device: updated ?? device, activeSessionIds };
  }

  async listConnections(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]> {
    await this.requireDevice(userId, deviceId);
    return this.repository.listConnections(userId, deviceId);
  }

  async registerLocalAgentConnection(input: RegisterLocalAgentConnectionInput): Promise<{ device: ConnectedDevice; connection: ConnectedDeviceConnection }> {
    const now = new Date();
    const runtimeMetadata = this.normalizeRuntimeMetadata(input.hello.runtime, input.hello.deviceKind);
    const pendingConnection = await this.repository.findConnectionBySessionId(input.sessionId);
    if (pendingConnection) {
      this.assertPendingConnectionEligible(pendingConnection, input, now);
    }

    const connectionId = pendingConnection?.id ?? input.connectionId ?? uuidv4();
    const permissions = this.normalizePermissions(input.hello.permissions);
    const existingDevice = input.deviceId
      ? await this.repository.findDeviceById(input.userId, input.deviceId)
      : null;

    if (input.deviceId && !existingDevice) {
      throw this.deviceNotFound(input.deviceId);
    }

    if (existingDevice) {
      this.assertNotRevoked(existingDevice);
      await this.assertRuntimeBinding(existingDevice, runtimeMetadata);
    }

    const device = existingDevice
      ?? await this.createDevice(input, permissions, now, connectionId);

    const connection: ConnectedDeviceConnection = {
      id: connectionId,
      userId: input.userId,
      deviceId: device.id,
      sessionId: input.sessionId,
      ownerGeneration: input.ownerGeneration ?? 0,
      runtimeKind: "local_agent",
      transport: this.normalizeTransport(input.hello.transport ?? device.transport, "local_agent"),
      status: "connected",
      label: input.label ?? pendingConnection?.label,
      conversationId: input.conversationId ?? pendingConnection?.conversationId,
      connectedAt: now,
      expiresAt: input.expiresAt
        ? new Date(input.expiresAt)
        : pendingConnection?.expiresAt,
      lastHeartbeatAt: now,
      allowedRoots: input.hello.allowedRoots ?? [],
      workingDirectory: input.hello.workingDirectory,
      permissions,
      metadata: {
        deviceName: input.hello.deviceName,
        platform: input.hello.platform,
        client: input.hello.client,
        runtime: runtimeMetadata,
        eventDeliveryHealth: this.normalizeEventDeliveryHealth(input.hello.eventDeliveryHealth),
      },
      supportedActions: this.normalizeSupportedActions(input.hello.supportedActions),
      actionDescriptors: this.normalizeActionDescriptors(input.hello.actionDescriptors, input.hello.supportedActions),
      actionAvailability: this.normalizeActionAvailability(
        input.hello.actionAvailability,
        input.hello.supportedActions,
        input.hello.actionDescriptors,
        input.hello.components,
        now,
      ),
      supportedEvents: this.normalizeSupportedEvents(input.hello.supportedEvents),
      eventDescriptors: this.normalizeEventDescriptors(input.hello.eventDescriptors, input.hello.supportedEvents),
      realtimeMediaSources: this.normalizeRealtimeMediaSources(input.hello.realtimeMediaSources),
      capabilitySnapshotVersion: 0,
      capabilitySnapshotCorrelationId: ConnectedDeviceAppServiceImpl.HELLO_CAPABILITY_CORRELATION_ID,
      capabilitySnapshotAcceptedAt: now,
      createdAt: pendingConnection?.createdAt ?? now,
      updatedAt: now,
    };

    const savedConnection = await this.repository.activateLocalAgentConnection(connection);
    if (!savedConnection) {
      throw new AppError(409, "Local agent session changed during connection", {
        code: "local_agent_session_race",
      });
    }
    const savedDevice = existingDevice
      ? await this.updateExistingDevice(input, existingDevice, permissions, now, connectionId)
      : device;
    return { device: savedDevice, connection: savedConnection };
  }

  async refreshDeviceCapabilities(
    sessionId: string,
    input: RefreshConnectedDeviceCapabilitiesInput,
  ): Promise<{ device: ConnectedDevice; connection: ConnectedDeviceConnection; ack: ConnectedDeviceCapabilityRefreshAck }> {
    const { connection, device } = await this.loadCapabilityRefreshContext(sessionId);
    const now = new Date();
    const snapshot = this.normalizeCapabilitySnapshotIdentity(input);
    const nonNewerResult = await this.ackNonNewerCapabilitySnapshotIfNeeded(sessionId, device, connection, snapshot, now);

    if (nonNewerResult) {
      return nonNewerResult;
    }

    const payload = this.resolveCapabilityRefreshPayload(device, input, now);
    const updatedConnection = await this.persistCapabilityConnectionSnapshot(sessionId, payload, snapshot, now);
    const deviceWriteStatus = this.getCapabilityDeviceWriteStatus(device, connection, snapshot.snapshotVersion);

    if (deviceWriteStatus !== "accepted") {
      return this.buildNonDeviceWriteCapabilityResult(sessionId, device, connection, updatedConnection, snapshot, deviceWriteStatus);
    }

    return this.persistCapabilityDeviceSnapshot(sessionId, device, connection, updatedConnection, payload, snapshot, now);
  }

  async assertDeviceActionAvailable(userId: string, deviceId: string, action: string): Promise<void> {
    const device = await this.requireDevice(userId, deviceId);
    this.assertDeviceActionAvailableForDevice(device, action);
  }

  async createEmbeddedDeviceSessionWithDeviceKey(
    rawDeviceKey: string,
    input: RegisterEmbeddedDeviceSessionInput,
  ): Promise<{ sessionId: string; serverTime: string; pollIntervalMs: number; maxCommandsPerCheckIn: number; maxPayloadBytes: number }> {
    const principal = await this.authenticateDeviceKeyForScopes(rawDeviceKey, ["embedded.session:create"]);
    const device = await this.requireDevice(principal.userId, principal.deviceId);
    this.assertNotRevoked(device);
    if (device.runtimeKind !== "embedded_http") {
      throw new AppError(409, "Connected device is not an embedded HTTP device", { code: "connected_device_runtime_kind_mismatch" });
    }

    const now = new Date();
    const normalizedActions = this.normalizeSupportedActions(input.supportedActions);
    const normalizedActionDescriptors = this.normalizeActionDescriptors(input.actionDescriptors, input.supportedActions);
    const normalizedActionAvailability = this.normalizeActionAvailability(
      input.actionAvailability,
      normalizedActions,
      normalizedActionDescriptors,
      input.components,
      now,
    ) ?? this.defaultActionAvailability(normalizedActions ?? device.supportedActions, now);
    const normalizedEvents = this.normalizeSupportedEvents(input.supportedEvents);
    const normalizedEventDescriptors = this.normalizeEventDescriptors(input.eventDescriptors, input.supportedEvents);
    const sessionId = `embedded_${uuidv4()}`;

    await this.repository.updateDevice(device.id, device.userId, {
      deviceName: input.device?.deviceName ?? device.deviceName,
      deviceKind: input.device?.deviceKind ?? device.deviceKind,
      platform: input.device?.platform ?? device.platform,
      clientKind: input.device?.client?.kind ?? device.clientKind ?? "embedded-http",
      clientVersion: input.device?.client?.version ?? input.firmwareVersion ?? device.clientVersion,
      status: "online",
      supportedActions: normalizedActions ?? device.supportedActions,
      actionDescriptors: normalizedActionDescriptors ?? device.actionDescriptors,
      actionAvailability: normalizedActionAvailability ?? device.actionAvailability,
      supportedEvents: normalizedEvents ?? device.supportedEvents,
      eventDescriptors: normalizedEventDescriptors ?? device.eventDescriptors,
      identityMode: this.normalizeIdentityMode(input.identityMode ?? device.identityMode),
      transport: this.normalizeTransport(input.transport ?? device.transport, "embedded_http"),
      physicalLink: this.normalizeOptionalString(input.physicalLink ?? device.physicalLink ?? "wifi", 80),
      parentDeviceId: this.normalizeOptionalString(input.parentDeviceId ?? device.parentDeviceId, 120),
      gatewayDeviceId: this.normalizeOptionalString(input.gatewayDeviceId ?? device.gatewayDeviceId, 120),
      components: this.normalizeComponents(input.components) ?? device.components,
      lastSeenAt: now,
      updatedAt: now,
    });

    await this.repository.createConnection({
      id: uuidv4(),
      userId: device.userId,
      deviceId: device.id,
      sessionId,
      runtimeKind: "embedded_http",
      transport: "embedded_http",
      status: "connected",
      label: device.label,
      connectedAt: now,
      lastHeartbeatAt: now,
      allowedRoots: [],
      permissions: device.defaultPermissions,
      metadata: {
        bootId: input.bootId,
        firmwareVersion: input.firmwareVersion,
        deviceName: input.device?.deviceName ?? device.deviceName,
        platform: input.device?.platform ?? device.platform,
        client: input.device?.client ?? { kind: "embedded-http", version: input.firmwareVersion },
      },
      supportedActions: normalizedActions ?? device.supportedActions,
      actionDescriptors: normalizedActionDescriptors ?? device.actionDescriptors,
      actionAvailability: normalizedActionAvailability ?? device.actionAvailability,
      supportedEvents: normalizedEvents ?? device.supportedEvents,
      eventDescriptors: normalizedEventDescriptors ?? device.eventDescriptors,
      createdAt: now,
      updatedAt: now,
    });

    return {
      sessionId,
      serverTime: now.toISOString(),
      pollIntervalMs: ConnectedDeviceAppServiceImpl.EMBEDDED_POLL_INTERVAL_MS,
      maxCommandsPerCheckIn: ConnectedDeviceAppServiceImpl.EMBEDDED_MAX_COMMANDS_PER_CHECK_IN,
      maxPayloadBytes: this.maxEventPayloadBytes(),
    };
  }

  async checkInEmbeddedDeviceWithDeviceKey(
    rawDeviceKey: string,
    input: {
      sessionId: string;
      results?: Array<{ commandId: string; success: boolean; payload?: unknown; error?: string }>;
      events?: EmbeddedDeviceEventInput[];
    },
  ): Promise<{ serverTime: string; pollIntervalMs: number; commands: Array<{ id: string; action: string; payload?: unknown; expiresAt: string }> }> {
    const principal = await this.authenticateDeviceKeyForScopes(rawDeviceKey, ["embedded.check_in"]);
    const connection = await this.repository.findConnectionBySessionId(input.sessionId);
    if (!connection || connection.userId !== principal.userId || connection.deviceId !== principal.deviceId || connection.runtimeKind !== "embedded_http") {
      throw new AppError(404, "Embedded connected-device session not found", { code: "connected_device_embedded_session_not_found" });
    }
    if (connection.status === "revoked") {
      throw new AppError(401, "Embedded connected-device session is revoked", { code: "connected_device_embedded_session_revoked" });
    }

    const device = await this.requireDevice(principal.userId, principal.deviceId);
    this.assertNotRevoked(device);

    const now = new Date();
    await this.repository.updateConnectionBySessionId(connection.sessionId, {
      status: "connected",
      lastHeartbeatAt: now,
      updatedAt: now,
    });
    await this.repository.updateDevice(device.id, device.userId, {
      status: "online",
      lastSeenAt: now,
      updatedAt: now,
    });

    for (const result of input.results?.slice(0, 10) ?? []) {
      await this.recordEmbeddedCommandResult(device.userId, device.id, result, now);
    }

    const eventAcknowledgments: Array<{ sourceEventId: string; status: "accepted" | "duplicate" | "expired" | "rejected" }> = [];
    for (const event of input.events?.slice(0, 10) ?? []) {
      const result = await this.ingestDeviceEvent({
        userId: device.userId,
        sessionId: connection.sessionId,
        eventType: event.event,
        payload: event.payload,
        severity: event.severity,
        occurredAt: event.occurredAt,
        sourceEventId: event.sourceEventId,
        streamKey: event.streamKey,
        deliveryMode: event.deliveryMode,
        ingressTransport: "embedded_http",
      });
      if (event.sourceEventId) eventAcknowledgments.push({ sourceEventId: event.sourceEventId, status: result.status });
    }

    await this.repository.expireCommands(now);
    const leaseExpiresAt = new Date(now.getTime() + ConnectedDeviceAppServiceImpl.EMBEDDED_COMMAND_LEASE_MS);
    const commands = await this.repository.leaseCommandsForDevice({
      userId: device.userId,
      deviceId: device.id,
      transport: "embedded_http",
      limit: ConnectedDeviceAppServiceImpl.EMBEDDED_MAX_COMMANDS_PER_CHECK_IN,
      leaseExpiresAt,
      now,
    });

    return {
      serverTime: now.toISOString(),
      pollIntervalMs: ConnectedDeviceAppServiceImpl.EMBEDDED_POLL_INTERVAL_MS,
      commands: commands.map(command => ({
        id: command.id,
        action: command.action,
        payload: command.payload,
        expiresAt: command.expiresAt.toISOString(),
      })),
      ...(eventAcknowledgments.length ? { eventAcknowledgments } : {}),
    };
  }

  async enqueueCommand(
    userId: string,
    input: {
      commandId?: string;
      deviceId: string;
      actionAuditId?: string;
      action: string;
      payload?: unknown;
      requiredPermission: ConnectedDevicePermissionCategory;
      timeoutMs?: number;
      idempotencyKey?: string;
    },
  ): Promise<ConnectedDeviceCommand> {
    const device = await this.requireDevice(userId, input.deviceId);
    this.assertNotRevoked(device);
    const action = this.normalizeDescriptorText(input.action, 120);
    if (!action) {
      throw new AppError(400, "Connected device action is required", { code: "connected_device_action_invalid" });
    }
    this.assertDevicePermission(device, input.requiredPermission);
    this.assertDeviceSupportsAction(device, action);
    this.assertDeviceActionAvailableForDevice(device, action);
    const payload = this.normalizeEventPayload(input.payload);
    const commandHash = this.hashCommand(action, payload);
    const now = new Date();
    // The signed workspace command must still be admitted within its original one-minute window.
    const maximum = action === "local_agent_code_workspace" ? 30 * 60_000 : 120_000;
    const timeoutMs = Math.max(500, Math.min(input.timeoutMs ?? ConnectedDeviceAppServiceImpl.EMBEDDED_DEFAULT_COMMAND_TIMEOUT_MS, maximum));

    const commandId = input.commandId ?? uuidv4();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(commandId)) {
      throw new AppError(400, "Connected-device command ID is invalid", { code: "connected_device_command_id_invalid" });
    }
    const command: ConnectedDeviceCommand = {
      id: commandId,
      userId,
      deviceId: device.id,
      actionAuditId: input.actionAuditId,
      action,
      payload,
      requiredPermission: input.requiredPermission,
      transport: this.normalizeTransport(device.transport, device.runtimeKind),
      commandHash,
      status: "pending",
      outcomeCertainty: "known",
      idempotencyKey: input.idempotencyKey ? this.normalizeDescriptorText(input.idempotencyKey, 160) : undefined,
      expiresAt: new Date(now.getTime() + timeoutMs),
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    const existing = await this.repository.findCommandById(commandId);
    if (existing) return this.assertMatchingCommand(existing, command);
    try {
      return await this.repository.createCommand(command);
    } catch (error) {
      const raced = await this.repository.findCommandById(commandId);
      if (raced) return this.assertMatchingCommand(raced, command);
      throw error;
    }
  }

  private assertPendingConnectionEligible(
    pendingConnection: ConnectedDeviceConnection,
    input: RegisterLocalAgentConnectionInput,
    now: Date,
  ): void {
    const mayReconnectMqttSession = input.reconnectDisconnectedMqttSession === true
      && pendingConnection.transport === "mqtt"
      && input.hello.transport === "mqtt";
    const sessionInvalid = pendingConnection.runtimeKind !== "local_agent"
      || pendingConnection.userId !== input.userId
      || pendingConnection.status === "disconnected" && !mayReconnectMqttSession
      || pendingConnection.expiresAt != null && pendingConnection.expiresAt <= now;
    if (sessionInvalid) {
      throw new AppError(403, "Local agent session is not eligible for connection", {
        code: "local_agent_session_invalid",
      });
    }
    const boundToAnotherDevice = pendingConnection.deviceId !== null
      && input.deviceId !== undefined
      && pendingConnection.deviceId !== input.deviceId;
    if (boundToAnotherDevice) {
      throw new AppError(403, "Local agent session is bound to another device", {
        code: "local_agent_session_device_mismatch",
      });
    }
  }

  async completeDirectCommand(
    userId: string,
    input: {
      deviceId: string;
      commandId: string;
      status: "succeeded" | "failed" | "outcome_unknown";
      resultPayload?: unknown;
      lastError?: string;
    },
  ): Promise<ConnectedDeviceCommand> {
    const device = await this.requireDevice(userId, input.deviceId);
    if (device.transport !== "local_agent_websocket") {
      throw new AppError(409, "Connected-device command is not using the direct transport", {
        code: "connected_device_transport_mismatch",
      });
    }
    const existing = await this.repository.findCommandById(input.commandId);
    if (existing?.userId !== userId || existing.deviceId !== input.deviceId
      || existing.transport !== "local_agent_websocket") {
      throw new AppError(404, "Connected-device command not found", {
        code: "connected_device_device_command_not_found",
      });
    }
    if (["succeeded", "failed", "outcome_unknown"].includes(existing.status)) return existing;
    const completed = await this.repository.completeCommand({
      commandId: existing.id,
      userId,
      deviceId: input.deviceId,
      status: input.status,
      resultPayload: input.status === "succeeded" ? this.normalizeEventPayload(input.resultPayload) : undefined,
      lastError: input.status === "succeeded" ? undefined : this.sanitizeError(input.lastError ?? "Connected-device command failed"),
      completedAt: new Date(),
    });
    if (!completed) {
      throw new AppError(409, "Connected-device command could not be completed", {
        code: "connected_device_command_state_conflict",
      });
    }
    return completed;
  }

  async waitForCommandResult(userId: string, commandId: string, timeoutMs: number): Promise<ConnectedDeviceCommand> {
    let deadline = Date.now() + Math.max(500, Math.min(timeoutMs, 30 * 60_000));
    while (Date.now() <= deadline) {
      const command = await this.repository.findCommandById(commandId);
      if (!command || command.userId !== userId) {
        throw new AppError(404, "Embedded connected-device command not found", { code: "connected_device_device_command_not_found" });
      }
      deadline = Math.min(deadline, command.expiresAt.getTime());
      if (command.status === "succeeded" || command.status === "failed" || command.status === "expired" || command.status === "canceled" || command.status === "outcome_unknown") {
        return command;
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }

    await this.repository.expireCommands(new Date());
    const command = await this.repository.findCommandById(commandId);
    if (command?.userId === userId) {
      return command;
    }
    throw new AppError(504, "Timed out waiting for embedded connected-device command", { code: "connected_device_device_command_timeout" });
  }

  async cancelCommand(userId: string, deviceId: string, commandId: string): Promise<ConnectedDeviceCommand> {
    await this.requireDevice(userId, deviceId);
    const canceled = await this.repository.cancelCommand({ commandId, userId, deviceId, canceledAt: new Date() });
    if (!canceled) {
      throw new AppError(404, "Connected-device command not found", {
        code: "connected_device_device_command_not_found",
      });
    }
    await this.artifactIngress?.cancelForCommand(userId, deviceId, commandId);
    return canceled;
  }

  async reconcileMqttBrokerCredentials(limit = 100): Promise<number> {
    const now = new Date();
    const credentials = await this.repository.listMqttCredentialsNeedingBrokerRevocation(now, limit);
    let completed = 0;
    for (const credential of credentials) {
      if (!credential.brokerCredentialId) continue;
      try {
        await this.mqttProvisioners.getRequired().revoke(credential.brokerCredentialId);
        const completedAt = new Date();
        await this.repository.updateCredential(credential.id, {
          revokedAt: credential.revokedAt ?? completedAt,
          brokerRevokedAt: completedAt,
          updatedAt: completedAt,
        });
        completed += 1;
      } catch {
        this.loggerService.warn("[ConnectedDevices] MQTT broker credential cleanup was deferred", {
          credentialId: credential.id,
          deviceId: credential.deviceId,
        });
      }
    }
    return completed;
  }

  async markLocalAgentHeartbeat(
    sessionId: string,
    ownerGeneration: number = 0,
    eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth,
  ): Promise<void> {
    await this.repository.touchLocalAgentConnection(
      sessionId,
      ownerGeneration,
      new Date(),
      this.normalizeEventDeliveryHealth(eventDeliveryHealth),
    );
  }

  async markStaleConnectionsOffline(
    cutoff: Date,
    lease?: {
      ownerId: string;
      now: Date;
      expiresAt: Date;
    },
  ): Promise<number> {
    if (lease && !await this.repository.tryAcquireLivenessSweepLease(lease)) {
      return 0;
    }

    const now = lease?.now ?? new Date();
    try {
      const disconnectedConnections =
        await this.repository.markStaleConnectedConnectionsDisconnected(cutoff, now);

      return disconnectedConnections.length;
    } finally {
      if (lease) {
        await this.repository.releaseLivenessSweepLease(lease.ownerId);
      }
    }
  }

  async createPendingInvocationSession(input: {
    sessionId: string;
    userId: string;
    deviceId?: string;
    conversationId?: string;
    label?: string;
    expiresAt: Date;
  }): Promise<ConnectedDeviceInvocationSession> {
    if (input.deviceId) {
      const device = await this.requireDevice(input.userId, input.deviceId);
      this.assertNotRevoked(device);
    }

    const now = new Date();
    const connection: ConnectedDeviceConnection = {
      id: input.sessionId,
      userId: input.userId,
      deviceId: input.deviceId,
      sessionId: input.sessionId,
      runtimeKind: "local_agent",
      transport: "local_agent_websocket",
      status: "pending",
      label: input.label,
      conversationId: input.conversationId,
      expiresAt: input.expiresAt,
      allowedRoots: [],
      permissions: this.normalizePermissions(),
      createdAt: now,
      updatedAt: now,
    };
    return this.toInvocationSession(await this.repository.createConnection(connection));
  }

  async getInvocationSession(
    sessionId: string,
  ): Promise<ConnectedDeviceInvocationSession | null> {
    const connection = await this.repository.findConnectionBySessionId(sessionId);
    return connection?.runtimeKind === "local_agent"
      ? this.toInvocationSession(connection)
      : null;
  }

  async listInvocationSessions(
    userId: string,
  ): Promise<readonly ConnectedDeviceInvocationSession[]> {
    return (await this.repository.listConnectionsForUser(userId))
      .filter(connection => connection.runtimeKind === "local_agent")
      .map(connection => this.toInvocationSession(connection));
  }

  async disconnectInvocationSession(
    sessionId: string,
    disconnectedAt: Date,
  ): Promise<void> {
    await this.repository.updateConnectionBySessionId(sessionId, {
      status: "disconnected",
      disconnectedAt,
      updatedAt: disconnectedAt,
    });
  }

  async deleteInvocationSession(sessionId: string): Promise<void> {
    const connection = await this.repository.findConnectionBySessionId(sessionId);
    if (connection?.runtimeKind === "local_agent") {
      await this.repository.deleteConnectionBySessionId(sessionId);
    }
  }

  async resolveInvocationSession(input: {
    userId: string;
    sessionId?: string;
    deviceId?: string;
    action: string;
  }): Promise<ConnectedDeviceInvocationSession | null> {
    if (input.sessionId && input.deviceId) {
      throw new AppError(400, "Specify either sessionId or deviceId, not both", {
        code: "connected_device_target_ambiguous",
      });
    }

    const connections = await this.repository.listConnectedConnectionsForUser(input.userId);
    const candidates = this.filterInvocationCandidates(connections, input);
    const eligible = candidates.filter(connection =>
        !connection.supportedActions?.length
        || connection.supportedActions.includes(input.action),
    );
    const eligibleTargets = input.sessionId || input.deviceId
      ? eligible
      : this.latestInvocationConnectionPerDevice(eligible);

    if (!input.sessionId && !input.deviceId && eligibleTargets.length > 1) {
      throw new AppError(409, "Multiple connected devices support this action; specify deviceId", {
        code: "connected_device_target_required",
      });
    }

    return eligibleTargets[0] ? this.toInvocationSession(eligibleTargets[0]) : null;
  }

  private latestInvocationConnectionPerDevice(
    connections: ConnectedDeviceConnection[],
  ): ConnectedDeviceConnection[] {
    const latest = new Map<string, ConnectedDeviceConnection>();
    for (const connection of connections) {
      const key = connection.deviceId ?? connection.sessionId;
      const current = latest.get(key);
      if (!current || current.updatedAt < connection.updatedAt) {
        latest.set(key, connection);
      }
    }
    return [...latest.values()];
  }

  private filterInvocationCandidates(
    connections: ConnectedDeviceConnection[],
    input: { sessionId?: string; deviceId?: string },
  ): ConnectedDeviceConnection[] {
    if (input.sessionId) {
      return connections.filter(connection => connection.sessionId === input.sessionId);
    }
    if (input.deviceId) {
      return connections.filter(connection => connection.deviceId === input.deviceId);
    }
    return connections;
  }

  private toInvocationSession(
    connection: ConnectedDeviceConnection,
  ): ConnectedDeviceInvocationSession {
    return {
      sessionId: connection.sessionId,
      userId: connection.userId,
      deviceId: connection.deviceId,
      conversationId: connection.conversationId,
      label: connection.label,
      status: connection.status,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
      expiresAt: connection.expiresAt,
      permissions: connection.permissions,
      supportedActions: connection.supportedActions,
      actionAvailability: connection.actionAvailability,
    };
  }

  async markConnectionDisconnected(sessionId: string, ownerGeneration: number = 0): Promise<void> {
    await this.repository.disconnectLocalAgentConnection(sessionId, ownerGeneration, new Date());
  }

  async startActionAudit(input: { userId: string; sessionId?: string; deviceId?: string; runtimeKind?: ConnectedDeviceRuntimeKind; action: string; permissionCategory: ConnectedDevicePermissionCategory; targetSummary?: string }): Promise<ConnectedDeviceActionAudit | undefined> {
    if (!input.sessionId && !input.deviceId) {
      return undefined;
    }

    const connection = input.sessionId ? await this.repository.findConnectionBySessionId(input.sessionId) : undefined;
    const audit: ConnectedDeviceActionAudit = {
      id: uuidv4(),
      userId: input.userId,
      deviceId: connection?.deviceId ?? input.deviceId,
      connectionId: connection?.id,
      sessionId: input.sessionId,
      runtimeKind: connection?.runtimeKind ?? input.runtimeKind ?? "local_agent",
      action: input.action,
      permissionCategory: input.permissionCategory,
      status: "blocked",
      requestedAt: new Date(),
      targetSummary: input.targetSummary,
    };

    return this.repository.createAudit(audit);
  }

  async completeActionAudit(auditId: string | undefined, status: ConnectedDeviceActionAuditStatus, error?: string): Promise<void> {
    if (!auditId) {
      return;
    }

    await this.repository.updateAudit(auditId, {
      status,
      completedAt: new Date(),
      error: error ? this.sanitizeError(error) : undefined,
    });
  }

  listAudit(userId: string, deviceId: string, options?: { limit?: number; offset?: number }): Promise<ConnectedDeviceActionAudit[]> {
    return this.repository.listAudit(userId, deviceId, options);
  }

  async listCommandHistory(userId: string, options: { deviceId?: string; status?: string; statusGroup?: "attention"; action?: string; runtimeKind?: string; from?: Date; to?: Date; limit?: number; offset?: number } = {}): Promise<ConnectedDeviceCommandHistoryItem[]> {
    if (options.deviceId) {
      await this.requireDevice(userId, options.deviceId);
    }

    return this.repository.listCommandHistory(userId, {
      deviceId: options.deviceId,
      status: options.status,
      statusGroup: options.statusGroup,
      from: options.from,
      to: options.to,
      action: options.action ? this.normalizeDescriptorText(options.action, 160) : undefined,
      runtimeKind: options.runtimeKind,
      limit: options.limit,
      offset: options.offset,
    });
  }

  async recordDeviceEvent(input: Omit<IngestDeviceEventInput, "ingressTransport"> & { ingressTransport?: ConnectedDeviceEventIngressTransport }): Promise<ConnectedDeviceEvent | undefined> {
    return (await this.ingestDeviceEvent({ ...input, ingressTransport: input.ingressTransport ?? "local_agent_websocket" })).event;
  }

  async ingestDeviceEvent(input: IngestDeviceEventInput): Promise<IngestDeviceEventResult> {
    const context = await this.resolveDeviceEventContext(input);
    if (!context) return { status: "rejected" };
    const { connection: activeConnection, device } = context;
    const now = new Date();
    const normalized = this.normalizeIncomingDeviceEvent(input, activeConnection, now);
    const event: ConnectedDeviceEvent = {
      id: uuidv4(),
      userId: activeConnection.userId,
      deviceId: activeConnection.deviceId,
      connectionId: activeConnection.id,
      sessionId: activeConnection.sessionId,
      eventType: normalized.eventType,
      sourceEventId: input.sourceEventId,
      streamKey: normalized.streamKey,
      deliveryMode: normalized.deliveryMode,
      expiresAt: normalized.expiresAt,
      ingressTransport: input.ingressTransport,
      payload: normalized.payload,
      severity: this.normalizeEventSeverity(input.severity),
      occurredAt: normalized.occurredAt,
      receivedAt: now,
    };

    if (!await this.repository.touchLocalAgentConnection(activeConnection.sessionId, input.ownerGeneration ?? 0, now)) {
      this.rejectDeviceEvent("connection_authority_changed");
      return { status: "rejected" };
    }
    if (event.expiresAt && event.expiresAt <= now) {
      await this.recordExpiredObservation(event);
      this.metricsService?.incrementCounter("connected_device_events_total", 1, { outcome: "expired" });
      return { status: "expired" };
    }

    const result = await this.eventIngestionService.ingest(event);
    if (result.status === "conflict") {
      this.metricsService?.incrementCounter("connected_device_events_total", 1, { outcome: "conflicting" });
      return { status: "rejected" };
    }

    const componentStatusUpdate = normalized.eventType === "device.component.status"
      ? this.mergeComponentStatus(device.components, normalized.payload, normalized.occurredAt)
      : undefined;
    await this.repository.updateDevice(activeConnection.deviceId, activeConnection.userId, {
      status: "online",
      lastSeenAt: now,
      ...(componentStatusUpdate ? { components: componentStatusUpdate } : {}),
      updatedAt: now,
    });

    this.metricsService?.incrementCounter("connected_device_events_total", 1, { outcome: result.status });
    return result.status === "duplicate"
      ? { status: "duplicate", event: result.event }
      : { status: "accepted", event: result.event };
  }

  private async recordExpiredObservation(event: ConnectedDeviceEvent): Promise<void> {
    if (!this.watcherIntake) return;
    if (event.sourceEventId && await this.repository.findEventBySourceId(event.deviceId, event.sourceEventId)) {
      // The canonical evaluation already owns this delivery, including any receipt from before the replay.
      return;
    }

    const identity = [event.deviceId, event.eventType, event.streamKey, event.sourceEventId, event.occurredAt.toISOString()];
    const id = uuidv5(JSON.stringify(identity), "28720c2a-6bef-4c32-82c3-040abebd1674");
    await this.watcherIntake.ingestEvent({ ...event, id, payload: undefined });
  }

  private async resolveDeviceEventContext(input: IngestDeviceEventInput): Promise<DeviceEventContext | undefined> {
    const connection = await this.repository.findConnectionBySessionId(input.sessionId);
    const rejectionReason = this.getDeviceEventConnectionRejectionReason(
      connection,
      input.userId,
      input.ownerGeneration ?? 0,
    );
    if (rejectionReason) {
      this.rejectDeviceEvent(rejectionReason);
      return undefined;
    }
    const activeConnection = connection as ActiveEventConnection;
    const device = await this.repository.findDeviceById(activeConnection.userId, activeConnection.deviceId);
    if (!device || device.status === "revoked") {
      this.rejectDeviceEvent("device_unavailable");
      return undefined;
    }
    return { connection: activeConnection, device };
  }

  private normalizeIncomingDeviceEvent(
    input: IngestDeviceEventInput,
    connection: ActiveEventConnection,
    now: Date,
  ): {
    eventType: string;
    payload: unknown;
    occurredAt: Date;
    deliveryMode: ConnectedDeviceEventDeliveryMode;
    streamKey?: string;
    expiresAt?: Date;
  } {
    const eventType = this.normalizeDescriptorText(input.eventType, 160);
    if (!eventType) throw new AppError(400, "Device event type is required", { code: "connected_device_event_invalid" });
    if (connection.supportedEvents?.length && !connection.supportedEvents.includes(eventType)) {
      throw new AppError(400, "Device event is not advertised by this connection", { code: "connected_device_event_unsupported" });
    }
    const descriptor = connection.eventDescriptors?.find(candidate => candidate.event === eventType);
    const deliveryMode = descriptor?.delivery?.mode ?? "best_effort";
    this.validateIncomingEventIdentity(input, deliveryMode);
    const occurredAt = this.parseEventOccurredAt(input.occurredAt, now);
    return {
      eventType,
      payload: this.normalizeEventPayload(input.payload),
      occurredAt,
      deliveryMode,
      streamKey: input.streamKey ? this.normalizeDescriptorText(input.streamKey, 160) : undefined,
      expiresAt: descriptor?.delivery?.maximumAgeMs
        ? new Date(occurredAt.getTime() + descriptor.delivery.maximumAgeMs)
        : undefined,
    };
  }

  private validateIncomingEventIdentity(
    input: IngestDeviceEventInput,
    deliveryMode: ConnectedDeviceEventDeliveryMode,
  ): void {
    if (input.deliveryMode && input.deliveryMode !== deliveryMode) {
      throw new AppError(400, "Device event delivery mode does not match the active descriptor", { code: "connected_device_event_delivery_mismatch" });
    }
    if (deliveryMode !== "best_effort" && !input.sourceEventId) {
      throw new AppError(400, "Reliable device event source ID is required", { code: "connected_device_event_source_id_required" });
    }
    if (input.sourceEventId) {
      try {
        validateProtocolId(input.sourceEventId, "source event ID");
      } catch {
        throw new AppError(400, "Device event source ID is invalid", { code: "connected_device_event_source_id_invalid" });
      }
    }
  }

  private getDeviceEventConnectionRejectionReason(
    connection: ConnectedDeviceConnection | null,
    userId: string,
    ownerGeneration: number,
  ): string | undefined {
    if (!connection) return "connection_missing";
    if (connection.userId !== userId) return "connection_user_mismatch";
    if (!connection.deviceId) return "connection_device_missing";
    if (connection.status === "revoked") return "connection_revoked";
    const currentGeneration = connection.ownerGeneration ?? 0;
    if (ownerGeneration < currentGeneration) return "stale_generation";
    if (ownerGeneration > currentGeneration) return "unrecognized_generation";
    return undefined;
  }

  private rejectDeviceEvent(reason: string): undefined {
    this.metricsService?.incrementCounter(
      "connected_device_event_rejections_total",
      1,
      { reason },
    );
    this.loggerService.warn(
      "[ConnectedDevices] Ignored device event without current connection authority",
      { reason },
    );
    return undefined;
  }

  async listEvents(userId: string, deviceId: string, options?: { limit?: number; offset?: number; eventType?: string; severity?: ConnectedDeviceEventSeverity; hasMedia?: boolean; from?: Date; to?: Date }): Promise<ConnectedDeviceEvent[]> {
    await this.requireDevice(userId, deviceId);
    return this.repository.listEvents(userId, deviceId, {
      limit: options?.limit,
      offset: options?.offset,
      eventType: options?.eventType ? this.normalizeDescriptorText(options.eventType, 160) : undefined,
      severity: options?.severity,
      hasMedia: options?.hasMedia,
      from: options?.from,
      to: options?.to,
    });
  }

  async listUserEvents(userId: string, options?: { limit?: number; offset?: number; eventType?: string; severity?: ConnectedDeviceEventSeverity; hasMedia?: boolean; from?: Date; to?: Date }): Promise<ConnectedDeviceEvent[]> {
    return this.repository.listUserEvents(userId, {
      limit: options?.limit,
      offset: options?.offset,
      eventType: options?.eventType ? this.normalizeDescriptorText(options.eventType, 160) : undefined,
      severity: options?.severity,
      hasMedia: options?.hasMedia,
      from: options?.from,
      to: options?.to,
    });
  }

  private async recordEmbeddedCommandResult(
    userId: string,
    deviceId: string,
    result: { commandId: string; success: boolean; payload?: unknown; error?: string },
    now: Date,
  ): Promise<void> {
    const existing = await this.repository.findCommandById(result.commandId);
    if (!existing || existing.userId !== userId || existing.deviceId !== deviceId) {
      throw new AppError(404, "Embedded connected-device command not found", { code: "connected_device_device_command_not_found" });
    }

    if (existing.status === "succeeded" || existing.status === "failed" || existing.status === "expired" || existing.status === "canceled") {
      return;
    }

    const completed = await this.repository.completeCommand({
      commandId: existing.id,
      userId,
      deviceId,
      status: result.success ? "succeeded" : "failed",
      resultPayload: result.success ? this.normalizeEventPayload(result.payload) : undefined,
      lastError: result.success ? undefined : this.sanitizeError(result.error ?? "Embedded command failed"),
      completedAt: now,
    });

    if (completed?.actionAuditId) {
      await this.completeActionAudit(
        completed.actionAuditId,
        completed.status === "succeeded" ? "success" : "error",
        completed.status === "failed" ? completed.lastError ?? "Embedded command failed" : undefined,
      );
    }
  }

  pruneEvents(options: { olderThan?: Date; maxEventsPerDevice?: number; batchSize?: number; maxBatches?: number; abortSignal?: AbortSignal }): Promise<{ deletedOldEvents: number; deletedOverflowEvents: number }> {
    return this.repository.pruneEvents(options);
  }

  createEventRule(
    userId: string,
    input: { name?: string; enabled?: boolean; deviceId?: string | null; eventType?: string; condition?: ConnectedDeviceEventRuleCondition | null; cooldownSeconds?: number; failureBackoffSeconds?: number; hourlyAttemptLimit?: number; effects?: ConnectedDeviceEventRuleEffect[]; originConversationId?: string | null },
    managementScope?: ConnectedDeviceEventWatcher["managementScope"],
    reservedId?: string,
  ): Promise<ConnectedDeviceEventWatcher> {
    return this.eventWatcherService.createRule(userId, input, managementScope, ...(reservedId ? [reservedId] : []));
  }

  updateEventRule(
    userId: string,
    ruleId: string,
    input: { name?: string; enabled?: boolean; deviceId?: string | null; eventType?: string; condition?: ConnectedDeviceEventRuleCondition | null; cooldownSeconds?: number; failureBackoffSeconds?: number; hourlyAttemptLimit?: number; effects?: ConnectedDeviceEventRuleEffect[]; originConversationId?: string | null },
  ): Promise<ConnectedDeviceEventWatcher> {
    return this.eventWatcherService.updateRule(userId, ruleId, input);
  }

  deleteEventRule(userId: string, ruleId: string): Promise<void> {
    return this.eventWatcherService.deleteRule(userId, ruleId);
  }

  listEventRules(userId: string, options: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number; offset?: number } = {}): Promise<ConnectedDeviceEventWatcher[]> {
    return this.eventWatcherService.listRules(userId, options);
  }

  private async rotateCredentialForDevice(userId: string, deviceId: string, mqttCertificateProof?: MqttCertificateProof): Promise<{ credential: ConnectedDeviceCredential; deviceKey: string; mqtt?: ProvisionedMqttCredential }> {
    const device = await this.requireDevice(userId, deviceId);
    const now = new Date();
    let mqtt: ProvisionedMqttCredential | undefined;
    if (device.transport === "mqtt") {
      await this.reconcileMqttBrokerCredentials(100);
      const previousPending = (await this.repository.listActiveCredentialsForDevice(userId, deviceId))
        .filter(item => item.activationStatus === "pending");
      for (const pending of previousPending) {
        await this.repository.updateCredential(pending.id, { revokedAt: now, rotatedAt: now, updatedAt: now });
      }
      await this.revokeMqttBrokerCredentials(previousPending);
      const activeBrokerCredentialIds = (await this.repository.listActiveCredentialsForDevice(userId, deviceId))
        .filter(item => item.activationStatus === "active" && item.brokerCredentialId && !item.brokerRevokedAt)
        .map(item => item.brokerCredentialId as string);
      try {
        mqtt = await this.mqttProvisioners.getRequired().provision({
          deviceId,
          enrollmentId: `rotation-${uuidv4()}`,
          certificateProof: mqttCertificateProof,
          certificateProofPurpose: "rotation",
          certificateProofBinding: deviceId,
          previousBrokerCredentialIds: activeBrokerCredentialIds,
        });
      } catch (error) {
        throw new AppError(503, "MQTT credential rotation is temporarily unavailable", {
          code: "mqtt_provisioning_unavailable",
          cause: error instanceof Error ? error : new Error("Unknown MQTT provisioning failure"),
        });
      }
    }
    const { rawDeviceKey, keyPrefix } = this.generateDeviceKey();
    const credential: ConnectedDeviceCredential = {
      id: uuidv4(),
      userId,
      deviceId,
      method: "device_key",
      transport: this.normalizeTransport(device.transport, device.runtimeKind),
      brokerCredentialId: mqtt?.brokerCredentialId,
      brokerProvider: mqtt?.provider ?? (mqtt ? "mosquitto" : null),
      brokerAuthenticationMethod: mqtt?.authentication?.type ?? (mqtt ? "username_password" : null),
      brokerCertificateThumbprint: mqtt?.provider === "azure_event_grid" ? mqtt.authentication.thumbprintSha256 : null,
      brokerCertificateExpiresAt: mqtt?.provider === "azure_event_grid" ? new Date(mqtt.authentication.expiresAt) : null,
      brokerResourceId: mqtt?.brokerResourceId ?? null,
      activationStatus: mqtt ? "pending" : "active",
      activatedAt: mqtt ? null : now,
      keyHash: await bcrypt.hash(rawDeviceKey, 10),
      keyPrefix,
      scopes: this.deviceKeyScopesForRuntime(device.runtimeKind),
      expiresAt: mqtt ? new Date(now.getTime() + 10 * 60_000) : null,
      createdAt: now,
      updatedAt: now,
    };
    let saved: ConnectedDeviceCredential;
    try {
      saved = await this.repository.createCredential(credential);
    } catch (error) {
      if (mqtt) await this.mqttProvisioners.getRequired().revoke(mqtt.brokerCredentialId).catch(() => undefined);
      throw error;
    }
    if (!mqtt) await this.repository.revokeActiveCredentialsForDevice(userId, deviceId, now, saved.id);
    this.loggerService.info("Rotated connected device credential", {
      userId,
      deviceId,
      keyPrefix: saved.keyPrefix,
    });
    return { credential: saved, deviceKey: rawDeviceKey, mqtt };
  }

  private async revokeMqttBrokerCredentials(credentials: readonly ConnectedDeviceCredential[]): Promise<void> {
    for (const credential of credentials) {
      if (credential.transport !== "mqtt" || !credential.brokerCredentialId || credential.brokerRevokedAt) continue;
      try {
        await this.mqttProvisioners.getRequired().revoke(credential.brokerCredentialId);
        const completedAt = new Date();
        await this.repository.updateCredential(credential.id, { brokerRevokedAt: completedAt, updatedAt: completedAt });
      } catch {
        this.loggerService.error("MQTT broker credential revocation was deferred", {
          category: "mqtt_credential_revocation_deferred",
          credentialId: credential.id,
          deviceId: credential.deviceId,
        });
      }
    }
  }

  private async buildHealthSummaries(
    userId: string,
    devices: ConnectedDevice[],
    latestConnections: Map<string, ConnectedDeviceConnection>,
  ): Promise<Map<string, ConnectedDeviceHealthSummary>> {
    const deviceIds = devices.map(device => device.id);
    const now = new Date();
    const [latestEvents, latestIssues, activeCounts, reconnectCounts, artifactHealth] = await Promise.all([
      this.repository.listLatestEventsForDevices(userId, deviceIds),
      this.repository.listLatestEventsForDevices(userId, deviceIds, { severities: ["warn", "error"] }),
      this.repository.countActiveConnectionsForDevices(userId, deviceIds),
      this.repository.countConnectionsSinceForDevices(userId, deviceIds, new Date(now.getTime() - 24 * 60 * 60 * 1000)),
      this.artifactRepository.summarizeActiveTransfers(userId, deviceIds, now),
    ]);

    const health = new Map<string, ConnectedDeviceHealthSummary>();
    for (const device of devices) {
      const latestConnection = latestConnections.get(device.id);
      const latestEvent = latestEvents.get(device.id);
      const latestIssue = latestIssues.get(device.id);
      const pendingArtifacts = artifactHealth.get(device.id);
      health.set(device.id, {
        status: device.status,
        lastSeenAt: device.lastSeenAt,
        lastHeartbeatAt: latestConnection?.lastHeartbeatAt,
        lastEventAt: latestEvent?.receivedAt,
        lastIssue: latestIssue
          ? {
              eventType: latestIssue.eventType,
              severity: latestIssue.severity,
              occurredAt: latestIssue.occurredAt,
              receivedAt: latestIssue.receivedAt,
            }
          : undefined,
        activeConnectionCount: activeCounts.get(device.id) ?? 0,
        recentReconnectCount: reconnectCounts.get(device.id) ?? 0,
        artifactPendingCount: pendingArtifacts?.pendingCount ?? 0,
        artifactPendingBytes: pendingArtifacts?.pendingBytes ?? 0,
        artifactOldestPendingAgeMs: pendingArtifacts?.oldestCreatedAt
          ? Math.max(0, now.getTime() - pendingArtifacts.oldestCreatedAt.getTime())
          : undefined,
      });
    }
    return health;
  }

  private async createDevice(input: RegisterLocalAgentConnectionInput, permissions: ConnectedDevicePermissions, now: Date, connectionId: string): Promise<ConnectedDevice> {
    const device: ConnectedDevice = {
      id: uuidv4(),
      userId: input.userId,
      label: input.label,
      deviceName: input.hello.deviceName,
      deviceKind: input.hello.deviceKind,
      platform: input.hello.platform,
      runtimeKind: "local_agent",
      identityMode: this.normalizeIdentityMode(input.hello.identityMode),
      transport: this.normalizeTransport(input.hello.transport, "local_agent"),
      physicalLink: this.normalizeOptionalString(input.hello.physicalLink, 80) ?? "websocket",
      parentDeviceId: this.normalizeOptionalString(input.hello.parentDeviceId, 120),
      gatewayDeviceId: this.normalizeOptionalString(input.hello.gatewayDeviceId, 120),
      clientKind: input.hello.client?.kind,
      clientVersion: input.hello.client?.version,
      status: "online",
      trusted: true,
      supportedActions: this.normalizeSupportedActions(input.hello.supportedActions),
      actionDescriptors: this.normalizeActionDescriptors(input.hello.actionDescriptors, input.hello.supportedActions),
      actionAvailability: this.normalizeActionAvailability(
        input.hello.actionAvailability,
        input.hello.supportedActions,
        input.hello.actionDescriptors,
        input.hello.components,
        now,
      ),
      supportedEvents: this.normalizeSupportedEvents(input.hello.supportedEvents),
      eventDescriptors: this.normalizeEventDescriptors(input.hello.eventDescriptors, input.hello.supportedEvents),
      realtimeMediaSources: this.normalizeRealtimeMediaSources(input.hello.realtimeMediaSources),
      components: this.normalizeComponents(input.hello.components),
      capabilitySnapshotVersion: 0,
      capabilitySnapshotCorrelationId: ConnectedDeviceAppServiceImpl.HELLO_CAPABILITY_CORRELATION_ID,
      capabilitySnapshotAcceptedAt: now,
      capabilitySnapshotConnectionId: connectionId,
      defaultAllowedRoots: input.hello.allowedRoots ?? [],
      defaultWorkingDirectory: input.hello.workingDirectory,
      defaultPermissions: permissions,
      firstSeenAt: now,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };

    return this.repository.createDevice(device);
  }

  private async updateExistingDevice(input: RegisterLocalAgentConnectionInput, device: ConnectedDevice, permissions: ConnectedDevicePermissions, now: Date, connectionId: string): Promise<ConnectedDevice> {
    const updated = await this.repository.updateDevice(device.id, input.userId, {
      label: device.label ?? input.label,
      deviceName: device.deviceName ?? input.hello.deviceName,
      deviceKind: input.hello.deviceKind ?? device.deviceKind,
      platform: input.hello.platform ?? device.platform,
      clientKind: input.hello.client?.kind ?? device.clientKind,
      clientVersion: input.hello.client?.version ?? device.clientVersion,
      identityMode: this.normalizeIdentityMode(input.hello.identityMode ?? device.identityMode),
      transport: this.normalizeTransport(input.hello.transport ?? device.transport, "local_agent"),
      physicalLink: this.normalizeOptionalString(input.hello.physicalLink ?? device.physicalLink ?? "websocket", 80),
      parentDeviceId: this.normalizeOptionalString(input.hello.parentDeviceId ?? device.parentDeviceId, 120),
      gatewayDeviceId: this.normalizeOptionalString(input.hello.gatewayDeviceId ?? device.gatewayDeviceId, 120),
      status: "online",
      supportedActions: this.normalizeSupportedActions(input.hello.supportedActions) ?? device.supportedActions,
      actionDescriptors: this.normalizeActionDescriptors(input.hello.actionDescriptors, input.hello.supportedActions),
      actionAvailability: this.normalizeActionAvailability(
        input.hello.actionAvailability,
        input.hello.supportedActions ?? device.supportedActions,
        input.hello.actionDescriptors ?? device.actionDescriptors,
        input.hello.components ?? device.components,
        now,
      ) ?? this.defaultActionAvailability(
        this.normalizeSupportedActions(input.hello.supportedActions) ?? device.supportedActions,
        now,
      ),
      supportedEvents: this.normalizeSupportedEvents(input.hello.supportedEvents) ?? device.supportedEvents,
      eventDescriptors: this.normalizeEventDescriptors(input.hello.eventDescriptors, input.hello.supportedEvents),
      realtimeMediaSources: this.normalizeRealtimeMediaSources(input.hello.realtimeMediaSources) ?? device.realtimeMediaSources,
      components: this.normalizeComponents(input.hello.components) ?? device.components,
      capabilitySnapshotVersion: 0,
      capabilitySnapshotCorrelationId: ConnectedDeviceAppServiceImpl.HELLO_CAPABILITY_CORRELATION_ID,
      capabilitySnapshotAcceptedAt: now,
      capabilitySnapshotConnectionId: connectionId,
      defaultAllowedRoots: input.hello.allowedRoots ?? device.defaultAllowedRoots,
      defaultWorkingDirectory: input.hello.workingDirectory ?? device.defaultWorkingDirectory,
      defaultPermissions: permissions,
      lastSeenAt: now,
      updatedAt: now,
    });

    if (!updated) {
      this.loggerService.warn(`Connected device disappeared during update: ${device.id}`);
      throw this.deviceNotFound(device.id);
    }

    return updated;
  }

  private async requireDevice(userId: string, deviceId: string): Promise<ConnectedDevice> {
    const device = await this.repository.findDeviceById(userId, deviceId);
    if (!device) {
      throw this.deviceNotFound(deviceId);
    }
    return device;
  }

  private assertNotRevoked(device: ConnectedDevice): void {
    if (device.status === "revoked" || device.revokedAt) {
      throw new AppError(409, `Connected device is revoked: ${device.id}`, { code: "connected_device_revoked" });
    }
  }

  private deviceNotFound(deviceId: string): AppError {
    return new AppError(404, `Connected device not found: ${deviceId}`, { code: "connected_device_not_found" });
  }

  private normalizePermissions(permissions?: Partial<ConnectedDevicePermissions>): ConnectedDevicePermissions {
    return {
      read: permissions?.read !== false,
      write: permissions?.write !== false,
      shell: permissions?.shell !== false,
      gui: permissions?.gui !== false,
    };
  }

  private normalizeRuntimeKind(runtimeKind: ConnectedDeviceRuntimeKind | undefined): ConnectedDeviceRuntimeKind {
    return runtimeKind === "embedded_http" ? "embedded_http" : "local_agent";
  }

  private normalizeIdentityMode(identityMode: ConnectedDeviceIdentityMode | undefined): ConnectedDeviceIdentityMode {
    return identityMode === "bridged" || identityMode === "subdevice" ? identityMode : "standalone";
  }

  private normalizeTransport(transport: ConnectedDeviceTransport | undefined, runtimeKind: ConnectedDeviceRuntimeKind): ConnectedDeviceTransport {
    if (transport === "usb_serial_bridge" || transport === "embedded_http" || transport === "local_agent_websocket" || transport === "mqtt") {
      return transport;
    }
    return runtimeKind === "embedded_http" ? "embedded_http" : "local_agent_websocket";
  }

  private defaultPhysicalLink(transport: ConnectedDeviceTransport): string {
    if (transport === "embedded_http") return "wifi";
    return transport === "mqtt" ? "mqtt" : "websocket";
  }

  private hashCommand(action: string, payload: unknown): string {
    return crypto.createHash("sha256")
      .update(this.stableSerialize({ action, payload }))
      .digest("hex");
  }

  private assertMatchingCommand(
    existing: ConnectedDeviceCommand,
    expected: ConnectedDeviceCommand,
  ): ConnectedDeviceCommand {
    const matches = existing.userId === expected.userId
      && existing.deviceId === expected.deviceId
      && existing.action === expected.action
      && existing.transport === expected.transport
      && existing.commandHash === expected.commandHash
      && existing.requiredPermission === expected.requiredPermission
      && existing.idempotencyKey === expected.idempotencyKey;
    if (!matches) {
      throw new AppError(409, "Connected-device command ID was already used for different input", {
        code: "connected_device_command_id_conflict",
      });
    }
    return existing;
  }

  private stableSerialize(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(item => this.stableSerialize(item)).join(",")}]`;
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort((left, right) => left.localeCompare(right))
      .map(key => `${JSON.stringify(key)}:${this.stableSerialize(record[key])}`);
    return `{${entries.join(",")}}`;
  }

  private normalizeOptionalString(value: unknown, maxLength: number): string | null | undefined {
    if (value === null) {
      return null;
    }
    if (typeof value !== "string") {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, maxLength) : undefined;
  }

  private normalizeRuntimeMetadata(
    runtime: ConnectedDeviceRuntimeMetadata | undefined,
    deviceKind?: string,
  ): ConnectedDeviceRuntimeMetadata | undefined {
    if (!runtime) {
      return undefined;
    }
    if (runtime.name !== "linux" || deviceKind !== "linux_agent") {
      throw new AppError(400, "Linux runtime metadata requires the linux_agent device kind", {
        code: "connected_device_runtime_metadata_invalid",
      });
    }
    const instance = this.normalizeOptionalString(runtime.instance, 64);
    if (!instance || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(instance)) {
      throw new AppError(400, "Linux runtime instance is invalid", {
        code: "connected_device_runtime_metadata_invalid",
      });
    }
    if (!["desktop_user", "dedicated_user", "privileged"].includes(runtime.executionIdentity)) {
      throw new AppError(400, "Linux execution identity is invalid", {
        code: "connected_device_runtime_metadata_invalid",
      });
    }
    const expectedUserClass = runtime.executionIdentity === "privileged" ? "root" : "non_root";
    if (runtime.effectiveUserClass !== expectedUserClass) {
      throw new AppError(400, "Linux execution identity does not match the effective user", {
        code: "connected_device_runtime_metadata_invalid",
      });
    }
    if (!["x11", "wayland", "headless"].includes(runtime.displayBackend)) {
      throw new AppError(400, "Linux display backend is invalid", {
        code: "connected_device_runtime_metadata_invalid",
      });
    }
    const profile = this.normalizeOptionalString(runtime.profile, 120);
    return {
      name: "linux",
      instance,
      ...(profile ? { profile } : {}),
      executionIdentity: runtime.executionIdentity,
      effectiveUserClass: runtime.effectiveUserClass,
      displayBackend: runtime.displayBackend,
    };
  }

  private async assertRuntimeBinding(
    device: ConnectedDevice,
    runtime: ConnectedDeviceRuntimeMetadata | undefined,
  ): Promise<void> {
    const connections = await this.repository.listConnections(device.userId, device.id);
    const previousRuntime = connections
      .filter(connection => connection.metadata?.runtime)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0]
      ?.metadata?.runtime;
    if (!previousRuntime) {
      return;
    }
    if (
      runtime?.name !== previousRuntime.name
      || runtime?.instance !== previousRuntime.instance
      || runtime?.executionIdentity !== previousRuntime.executionIdentity
    ) {
      throw new AppError(409, "Connected device runtime binding does not match its credential", {
        code: "connected_device_runtime_binding_mismatch",
      });
    }
  }

  private normalizeCapabilitySnapshotVersion(value: unknown): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > ConnectedDeviceAppServiceImpl.MAX_CAPABILITY_SNAPSHOT_VERSION) {
      throw new AppError(400, "Capability snapshot version must be a positive integer", { code: "connected_device_capability_snapshot_version_invalid" });
    }
    return value;
  }

  private normalizeCapabilityCorrelationId(value: unknown): string {
    if (typeof value !== "string") {
      throw new AppError(400, "Capability snapshot correlation id is required", { code: "connected_device_capability_correlation_id_invalid" });
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 120 || !/^[A-Za-z0-9_.:-]+$/.test(trimmed)) {
      throw new AppError(400, "Capability snapshot correlation id is invalid", { code: "connected_device_capability_correlation_id_invalid" });
    }
    return trimmed;
  }

  private async loadCapabilityRefreshContext(sessionId: string): Promise<CapabilityRefreshContext> {
    const connection = await this.repository.findConnectionBySessionId(sessionId);
    if (!connection?.deviceId) {
      throw new AppError(404, "Connected device session was not found", { code: "connected_device_session_not_found" });
    }
    if (connection.runtimeKind !== "local_agent") {
      throw new AppError(409, "Capability refresh is only supported for local-agent devices", { code: "connected_device_capability_refresh_runtime_mismatch" });
    }

    const device = await this.requireDevice(connection.userId, connection.deviceId);
    this.assertNotRevoked(device);
    return { connection, device };
  }

  private normalizeCapabilitySnapshotIdentity(input: RefreshConnectedDeviceCapabilitiesInput): CapabilitySnapshotIdentity {
    return {
      snapshotVersion: this.normalizeCapabilitySnapshotVersion(input.snapshotVersion),
      correlationId: this.normalizeCapabilityCorrelationId(input.correlationId),
    };
  }

  private async ackNonNewerCapabilitySnapshotIfNeeded(
    sessionId: string,
    device: ConnectedDevice,
    connection: ConnectedDeviceConnection,
    snapshot: CapabilitySnapshotIdentity,
    now: Date,
  ): Promise<{ device: ConnectedDevice; connection: ConnectedDeviceConnection; ack: ConnectedDeviceCapabilityRefreshAck } | undefined> {
    const currentConnectionVersion = connection.capabilitySnapshotVersion ?? 0;
    const currentConnectionCorrelationId = connection.capabilitySnapshotCorrelationId ?? undefined;
    const createAckResult = async (
      status: ConnectedDeviceCapabilityRefreshStatus,
    ): Promise<{ device: ConnectedDevice; connection: ConnectedDeviceConnection; ack: ConnectedDeviceCapabilityRefreshAck }> => {
      const updatedConnection = await this.touchCapabilityRefreshConnection(sessionId, now);
      return {
        device,
        connection: updatedConnection ?? connection,
        ack: this.createCapabilityRefreshAck(
          status,
          snapshot.snapshotVersion,
          snapshot.correlationId,
          currentConnectionVersion,
          connection.capabilitySnapshotAcceptedAt,
          device.id,
        ),
      };
    };

    if (snapshot.snapshotVersion < currentConnectionVersion) {
      return createAckResult("stale");
    }

    if (snapshot.snapshotVersion === currentConnectionVersion && currentConnectionCorrelationId === snapshot.correlationId) {
      return createAckResult("duplicate");
    }

    if (snapshot.snapshotVersion === currentConnectionVersion && currentConnectionCorrelationId) {
      return createAckResult("stale");
    }

    return undefined;
  }

  private resolveCapabilityRefreshPayload(
    device: ConnectedDevice,
    input: RefreshConnectedDeviceCapabilitiesInput,
    now: Date,
  ): ResolvedCapabilityRefreshPayload {
    const supportedActions = input.supportedActions !== undefined
      ? this.normalizeSupportedActions(input.supportedActions)
      : device.supportedActions;
    const actionDescriptors = input.actionDescriptors !== undefined
      ? this.normalizeActionDescriptors(input.actionDescriptors, supportedActions)
      : device.actionDescriptors;
    const supportedEvents = input.supportedEvents !== undefined
      ? this.normalizeSupportedEvents(input.supportedEvents)
      : device.supportedEvents;
    const eventDescriptors = input.eventDescriptors !== undefined
      ? this.normalizeEventDescriptors(input.eventDescriptors, supportedEvents)
      : device.eventDescriptors;
    const components = input.components !== undefined
      ? this.normalizeComponents(input.components)
      : device.components;
    const realtimeMediaSources = input.realtimeMediaSources !== undefined
      ? this.normalizeRealtimeMediaSources(input.realtimeMediaSources)
      : device.realtimeMediaSources;
    const actionAvailability = input.actionAvailability !== undefined
      ? this.normalizeActionAvailability(input.actionAvailability, supportedActions, actionDescriptors, components, now)
      : device.actionAvailability;

    return {
      supportedActions,
      actionDescriptors,
      actionAvailability,
      supportedEvents,
      eventDescriptors,
      components,
      realtimeMediaSources,
    };
  }

  private async persistCapabilityConnectionSnapshot(
    sessionId: string,
    payload: ResolvedCapabilityRefreshPayload,
    snapshot: CapabilitySnapshotIdentity,
    now: Date,
  ): Promise<ConnectedDeviceConnection> {
    const updatedConnection = await this.repository.updateConnectionBySessionId(sessionId, {
      supportedActions: payload.supportedActions,
      actionDescriptors: payload.actionDescriptors,
      actionAvailability: payload.actionAvailability,
      supportedEvents: payload.supportedEvents,
      eventDescriptors: payload.eventDescriptors,
      realtimeMediaSources: payload.realtimeMediaSources,
      status: "connected",
      lastHeartbeatAt: now,
      capabilitySnapshotVersion: snapshot.snapshotVersion,
      capabilitySnapshotCorrelationId: snapshot.correlationId,
      capabilitySnapshotAcceptedAt: now,
      updatedAt: now,
    });

    if (!updatedConnection) {
      throw new AppError(404, "Connected device capability refresh target disappeared", { code: "connected_device_capability_refresh_target_missing" });
    }

    return updatedConnection;
  }

  private buildNonDeviceWriteCapabilityResult(
    sessionId: string,
    device: ConnectedDevice,
    sourceConnection: ConnectedDeviceConnection,
    updatedConnection: ConnectedDeviceConnection,
    snapshot: CapabilitySnapshotIdentity,
    status: ConnectedDeviceCapabilityRefreshStatus,
  ): { device: ConnectedDevice; connection: ConnectedDeviceConnection; ack: ConnectedDeviceCapabilityRefreshAck } {
    this.loggerService.info(`Connected device capability refresh superseded: sessionId=${sessionId}, deviceId=${device.id}, snapshotVersion=${snapshot.snapshotVersion}, sourceConnectionId=${sourceConnection.id}`);
    return {
      device,
      connection: updatedConnection,
      ack: this.createCapabilityRefreshAck(status, snapshot.snapshotVersion, snapshot.correlationId, device.capabilitySnapshotVersion ?? 0, device.capabilitySnapshotAcceptedAt, device.id),
    };
  }

  private async persistCapabilityDeviceSnapshot(
    sessionId: string,
    device: ConnectedDevice,
    sourceConnection: ConnectedDeviceConnection,
    updatedConnection: ConnectedDeviceConnection,
    payload: ResolvedCapabilityRefreshPayload,
    snapshot: CapabilitySnapshotIdentity,
    now: Date,
  ): Promise<{ device: ConnectedDevice; connection: ConnectedDeviceConnection; ack: ConnectedDeviceCapabilityRefreshAck }> {
    const updatedDevice = await this.repository.updateDevice(device.id, device.userId, {
      supportedActions: payload.supportedActions,
      actionDescriptors: payload.actionDescriptors,
      actionAvailability: payload.actionAvailability,
      supportedEvents: payload.supportedEvents,
      eventDescriptors: payload.eventDescriptors,
      realtimeMediaSources: payload.realtimeMediaSources,
      components: payload.components,
      status: "online",
      lastSeenAt: now,
      capabilitySnapshotVersion: snapshot.snapshotVersion,
      capabilitySnapshotCorrelationId: snapshot.correlationId,
      capabilitySnapshotAcceptedAt: now,
      capabilitySnapshotConnectionId: sourceConnection.id,
      updatedAt: now,
    });

    if (!updatedDevice) {
      throw new AppError(404, "Connected device capability refresh target disappeared", { code: "connected_device_capability_refresh_target_missing" });
    }

    this.loggerService.info(`Connected device capabilities refreshed: sessionId=${sessionId}, deviceId=${device.id}, snapshotVersion=${snapshot.snapshotVersion}, actions=${payload.supportedActions?.length ?? 0}, availability=${payload.actionAvailability?.length ?? 0}`);
    return {
      device: updatedDevice,
      connection: updatedConnection,
      ack: this.createCapabilityRefreshAck("accepted", snapshot.snapshotVersion, snapshot.correlationId, snapshot.snapshotVersion, now, device.id),
    };
  }

  private async touchCapabilityRefreshConnection(sessionId: string, now: Date): Promise<ConnectedDeviceConnection | null> {
    return this.repository.updateConnectionBySessionId(sessionId, {
      status: "connected",
      lastHeartbeatAt: now,
      updatedAt: now,
    });
  }

  private getCapabilityDeviceWriteStatus(
    device: ConnectedDevice,
    connection: ConnectedDeviceConnection,
    snapshotVersion: number,
  ): ConnectedDeviceCapabilityRefreshStatus {
    const deviceSourceConnectionId = device.capabilitySnapshotConnectionId;
    if (!deviceSourceConnectionId || deviceSourceConnectionId === connection.id) {
      const deviceVersion = device.capabilitySnapshotVersion ?? 0;
      if (snapshotVersion < deviceVersion) {
        return "stale";
      }
      if (snapshotVersion === deviceVersion && device.capabilitySnapshotCorrelationId) {
        return "duplicate";
      }
      return "accepted";
    }

    const connectedAt = connection.connectedAt?.getTime() ?? 0;
    const acceptedAt = device.capabilitySnapshotAcceptedAt?.getTime() ?? 0;
    return connectedAt > acceptedAt ? "accepted" : "superseded";
  }

  private createCapabilityRefreshAck(
    status: ConnectedDeviceCapabilityRefreshStatus,
    snapshotVersion: number,
    correlationId: string,
    lastAcceptedVersion: number,
    acceptedAt: Date | null | undefined,
    deviceId: string,
  ): ConnectedDeviceCapabilityRefreshAck {
    return {
      status,
      snapshotVersion,
      correlationId,
      lastAcceptedVersion,
      ...(acceptedAt ? { acceptedAt: acceptedAt.toISOString() } : {}),
      deviceId,
    };
  }

  private normalizeComponents(components?: ConnectedDeviceComponent[]): ConnectedDeviceComponent[] | undefined {
    if (!Array.isArray(components)) {
      return undefined;
    }

    const normalized = components
      .slice(0, 20)
      .map(component => this.normalizeComponent(component))
      .filter((component): component is ConnectedDeviceComponent => Boolean(component));
    return normalized.length ? normalized : undefined;
  }

  private normalizeRealtimeMediaSources(sources?: RealtimeMediaSourceDescriptor[]): RealtimeMediaSourceDescriptor[] | undefined {
    if (!Array.isArray(sources)) return undefined;
    const normalized: RealtimeMediaSourceDescriptor[] = [];
    const sourceIds = new Set<string>();
    for (const source of sources.slice(0, 8)) {
      const sourceId = this.normalizeDescriptorText(source?.sourceId, 80);
      if (!sourceId || sourceIds.has(sourceId) || !Array.isArray(source.kinds) || !source.kinds.length) continue;
      const kinds = [...new Set(source.kinds.filter(kind => kind === "video" || kind === "audio"))];
      const publisherModes = [...new Set((source.publisherModes ?? []).filter(mode => mode === "whip"))];
      if (!kinds.length || !publisherModes.length || !Array.isArray(source.profiles)) continue;
      const profileIds = new Set<string>();
      const profiles = source.profiles.slice(0, 12).flatMap(profile => {
        const profileId = this.normalizeDescriptorText(profile?.id, 80);
        if (!profileId || profileIds.has(profileId) || profile.codec !== "h264") return [];
        if (!Number.isInteger(profile.width) || profile.width < 160 || profile.width > 7680) return [];
        if (!Number.isInteger(profile.height) || profile.height < 120 || profile.height > 4320) return [];
        if (!Number.isInteger(profile.framesPerSecond) || profile.framesPerSecond < 1 || profile.framesPerSecond > 60) return [];
        if (!Number.isInteger(profile.bitrateBps) || profile.bitrateBps < 64_000 || profile.bitrateBps > 50_000_000) return [];
        profileIds.add(profileId);
        return [{ id: profileId, kind: "video" as const, codec: "h264" as const, width: profile.width, height: profile.height, framesPerSecond: profile.framesPerSecond, bitrateBps: profile.bitrateBps }];
      });
      if (!profiles.length) continue;
      sourceIds.add(sourceId);
      normalized.push({
        sourceId,
        ...(this.normalizeDescriptorText(source.label, 120) ? { label: this.normalizeDescriptorText(source.label, 120) } : {}),
        kinds,
        profiles,
        publisherModes,
        ...(source.interactive === true ? { interactive: true } : {}),
      });
    }
    return normalized.length ? normalized : undefined;
  }

  private normalizeComponent(component: ConnectedDeviceComponent | undefined): ConnectedDeviceComponent | undefined {
    const id = this.normalizeDescriptorText(component?.id, 80);
    const type = this.normalizeDescriptorText(component?.type, 80);
    if (!id || !type) {
      return undefined;
    }

    return {
      id,
      type,
      status: this.normalizeComponentStatus(component?.status),
      ...(this.normalizeDescriptorText(component?.label, 120) ? { label: this.normalizeDescriptorText(component?.label, 120) } : {}),
      ...(this.normalizeDescriptorText(component?.role, 80) ? { role: this.normalizeDescriptorText(component?.role, 80) } : {}),
      ...(this.normalizeDescriptorText(component?.connection, 80) ? { connection: this.normalizeDescriptorText(component?.connection, 80) } : {}),
      ...(this.normalizeDescriptorText(component?.lastSeenAt, 80) ? { lastSeenAt: this.normalizeDescriptorText(component?.lastSeenAt, 80) } : {}),
      ...(component?.details ? { details: this.normalizeComponentDetails(component.details) } : {}),
    };
  }

  private normalizeComponentStatus(status: ConnectedDeviceComponentStatus | undefined): ConnectedDeviceComponentStatus {
    return status === "online" || status === "degraded" || status === "offline" ? status : "unknown";
  }

  private normalizeComponentDetails(details: Record<string, string | number | boolean | null>): Record<string, string | number | boolean | null> | undefined {
    const output: Record<string, string | number | boolean | null> = {};
    for (const [key, value] of Object.entries(details).slice(0, 12)) {
      const normalizedKey = this.normalizeDescriptorText(key, 80);
      if (!normalizedKey) continue;
      if (typeof value === "string") output[normalizedKey] = value.slice(0, 240);
      else if (typeof value === "number" && Number.isFinite(value)) output[normalizedKey] = value;
      else if (typeof value === "boolean" || value === null) output[normalizedKey] = value;
    }
    return Object.keys(output).length ? output : undefined;
  }

  private mergeComponentStatus(
    currentComponents: ConnectedDeviceComponent[] | undefined,
    payload: unknown,
    occurredAt: Date,
  ): ConnectedDeviceComponent[] | undefined {
    if (!currentComponents?.length || typeof payload !== "object" || payload === null) {
      return undefined;
    }
    const record = payload as Record<string, unknown>;
    const componentId = this.normalizeDescriptorText(record.componentId ?? record.id, 80);
    if (!componentId) {
      return undefined;
    }
    const status = this.normalizeComponentStatus(record.status as ConnectedDeviceComponentStatus | undefined);
    const label = this.normalizeDescriptorText(record.label, 120);
    const details = typeof record.details === "object" && record.details !== null
      ? this.normalizeComponentDetails(record.details as Record<string, string | number | boolean | null>)
      : undefined;

    let matched = false;
    const updated = currentComponents.map(component => {
      if (component.id !== componentId) {
        return component;
      }
      matched = true;
      return {
        ...component,
        ...(label ? { label } : {}),
        status,
        lastSeenAt: occurredAt.toISOString(),
        ...(details ? { details } : {}),
      };
    });

    return matched ? updated : undefined;
  }

  private deviceKeyScopesForRuntime(runtimeKind: ConnectedDeviceRuntimeKind): ConnectedDeviceCredentialScope[] {
    return runtimeKind === "embedded_http"
      ? ConnectedDeviceAppServiceImpl.EMBEDDED_DEVICE_KEY_SCOPES
      : ConnectedDeviceAppServiceImpl.LOCAL_AGENT_DEVICE_KEY_SCOPES;
  }

  private assertDevicePermission(device: ConnectedDevice, permission: ConnectedDevicePermissionCategory): void {
    const permissions = this.normalizePermissions(device.defaultPermissions);
    if (permissions[permission] !== true) {
      throw new AppError(403, "Connected device permission is not allowed", { code: "connected_device_permission_denied" });
    }
  }

  private assertDeviceSupportsAction(device: ConnectedDevice, action: string): void {
    const normalizedAction = this.normalizeDescriptorText(action, 120);
    if (!normalizedAction) {
      throw new AppError(400, "Connected device action is required", { code: "connected_device_action_invalid" });
    }
    if (device.supportedActions?.length && !device.supportedActions.includes(normalizedAction)) {
      throw new AppError(400, "Connected device action is not advertised by this device", { code: "connected_device_action_unsupported" });
    }
  }

  private assertDeviceActionAvailableForDevice(device: ConnectedDevice, action: string): void {
    const normalizedAction = this.normalizeDescriptorText(action, 120);
    if (!normalizedAction) {
      throw new AppError(400, "Connected device action is required", { code: "connected_device_action_invalid" });
    }
    if (device.status !== "online") {
      throw new AppError(409, "Connected device is offline", {
        code: "connected_device_offline",
        details: { deviceId: device.id },
      });
    }

    const availability = device.actionAvailability?.find(entry => entry.action === normalizedAction);
    if (!availability || availability.status === "available") {
      return;
    }

    const statusText = availability.status === "degraded" ? "degraded" : "unavailable";
    const reason = availability.reason ? `: ${availability.reason}` : "";
    throw new AppError(409, `Connected device action is ${statusText}${reason}`, {
      code: "connected_device_action_unavailable",
      details: {
        action: normalizedAction,
        status: availability.status,
        reason: availability.reason,
        componentId: availability.componentId,
      },
    });
  }

  private normalizeActionAvailability(
    availability: ConnectedDeviceActionAvailability[] | undefined,
    supportedActions: string[] | undefined,
    actionDescriptors: DeviceActionDescriptor[] | undefined,
    components: ConnectedDeviceComponent[] | undefined,
    now: Date,
  ): ConnectedDeviceActionAvailability[] | undefined {
    if (!Array.isArray(availability)) {
      return undefined;
    }

    const allowedActions = this.buildAllowedActionSet(supportedActions, actionDescriptors);
    const componentIds = new Set((this.normalizeComponents(components) ?? []).map(component => component.id));
    const normalized = new Map<string, ConnectedDeviceActionAvailability>();
    for (const entry of availability.slice(0, 100)) {
      if (!entry || typeof entry !== "object") continue;
      const action = this.normalizeDescriptorText(entry.action, 120);
      if (!action) continue;
      if (allowedActions.size > 0 && !allowedActions.has(action)) continue;

      const status = this.normalizeActionAvailabilityStatus(entry.status);
      const componentId = this.normalizeDescriptorText(entry.componentId, 80);
      const reason = this.normalizeDescriptorText(entry.reason, 200);
      const updatedAt = this.normalizeTimestamp(entry.updatedAt, now);

      normalized.set(action, {
        action,
        status,
        ...(componentId && (!componentIds.size || componentIds.has(componentId)) ? { componentId } : {}),
        ...(reason ? { reason } : {}),
        updatedAt,
      });
    }

    const result = [...normalized.values()].sort((a, b) => a.action.localeCompare(b.action));
    return result.length ? result : undefined;
  }

  private defaultActionAvailability(actions: string[] | undefined, now: Date): ConnectedDeviceActionAvailability[] | undefined {
    if (!actions?.length) {
      return undefined;
    }
    const updatedAt = now.toISOString();
    return [...new Set(actions)]
      .filter(action => Boolean(this.normalizeDescriptorText(action, 120)))
      .sort(compareOrdinalStrings)
      .slice(0, 100)
      .map(action => ({ action, status: "available" as const, updatedAt }));
  }

  private buildAllowedActionSet(
    supportedActions: string[] | undefined,
    actionDescriptors: DeviceActionDescriptor[] | undefined,
  ): Set<string> {
    const allowed = new Set<string>();
    for (const action of this.normalizeSupportedActions(supportedActions) ?? []) {
      allowed.add(action);
    }
    for (const descriptor of this.normalizeActionDescriptors(actionDescriptors, supportedActions) ?? []) {
      allowed.add(descriptor.action);
    }
    return allowed;
  }

  private normalizeActionAvailabilityStatus(status: ConnectedDeviceActionAvailabilityStatus | undefined): ConnectedDeviceActionAvailabilityStatus {
    return status === "unavailable" || status === "degraded" ? status : "available";
  }

  private normalizeTimestamp(value: unknown, fallback: Date): string {
    if (typeof value !== "string") {
      return fallback.toISOString();
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return fallback.toISOString();
    }
    const maxFutureMs = fallback.getTime() + 5 * 60 * 1000;
    return new Date(Math.min(parsed.getTime(), maxFutureMs)).toISOString();
  }

  private maxEventPayloadBytes(): number {
    return this.configService.getOptionalNumber("connectedDevices.events.maxPayloadBytes")
      ?? ConnectedDeviceAppServiceImpl.MAX_EVENT_PAYLOAD_BYTES;
  }

  private sanitizeError(error: string): string {
    return error.length > 500 ? `${error.slice(0, 500)}...` : error;
  }

  private async findRedeemableEnrollment(code: string): Promise<ConnectedDeviceEnrollment> {
    const normalizedCode = this.normalizeUserCode(code);
    const now = new Date();
    const enrollment = await this.repository.findEnrollmentByLookupHash(this.hashNormalizedUserCodeLookup(normalizedCode));

    if (!enrollment) {
      throw this.invalidEnrollmentCode();
    }

    if (enrollment.lockedAt || enrollment.status !== "pending" || enrollment.consumedAt || enrollment.revokedAt) {
      await this.recordRedeemAttempt(enrollment, now);
      throw this.invalidEnrollmentCode();
    }

    if (enrollment.expiresAt <= now) {
      await this.recordRedeemAttempt(enrollment, now, { status: "expired" });
      throw this.invalidEnrollmentCode();
    }

    if (!(await bcrypt.compare(normalizedCode, enrollment.userCodeHash))) {
      await this.recordRedeemAttempt(enrollment, now);
      throw this.invalidEnrollmentCode();
    }

    return enrollment;
  }

  private async recordRedeemAttempt(enrollment: ConnectedDeviceEnrollment, now: Date, changes: Partial<ConnectedDeviceEnrollment> = {}): Promise<void> {
    const updated = await this.repository.recordEnrollmentRedeemAttempt({
      enrollmentId: enrollment.id,
      attemptedAt: now,
      maximumAttempts: ConnectedDeviceAppServiceImpl.MAX_REDEEM_ATTEMPTS,
      status: changes.status,
    });
    let outcome = "suppressed";
    if (updated?.lockedAt) {
      outcome = "locked";
    } else if (updated) {
      outcome = "recorded";
    }
    this.metricsService?.incrementCounter("connected_device_enrollment_redeem_failures_total", 1, { outcome });
  }

  private invalidEnrollmentCode(): AppError {
    return new AppError(404, "Invalid or expired connected device enrollment code", { code: "connected_device_enrollment_invalid" });
  }

  private generateUserCode(): string {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const chars = Array.from({ length: 8 }, () => alphabet[randomBytes(1)[0] % alphabet.length]);
    return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
  }

  private normalizeUserCode(code: string): string {
    return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  private hashUserCodeLookup(code: string): string {
    return this.hashNormalizedUserCodeLookup(this.normalizeUserCode(code));
  }

  private hashNormalizedUserCodeLookup(normalizedCode: string): string {
    return crypto
      .createHmac("sha256", this.configService.getString("auth.identityLinkTokenHmacKey"))
      .update(normalizedCode)
      .digest("hex");
  }

  private generateDeviceKey(): { rawDeviceKey: string; keyPrefix: string } {
    const publicPrefix = randomBytes(4).toString("hex");
    const keyPrefix = `gdk_${publicPrefix}`;
    const secret = randomBytes(32).toString("base64url");
    return { rawDeviceKey: `${keyPrefix}_${secret}`, keyPrefix };
  }

  private extractKeyPrefix(rawDeviceKey: string): string | undefined {
    const parts = rawDeviceKey.trim().split("_");
    if (parts.length < 3 || parts[0] !== "gdk" || !parts[1]) {
      return undefined;
    }
    return `${parts[0]}_${parts[1]}`;
  }

  private invalidDeviceKey(): AppError {
    return new AppError(401, "Invalid connected device credential", { code: "connected_device_credential_invalid" });
  }

  private normalizeSupportedActions(actions?: string[]): string[] | undefined {
    if (!actions) {
      return undefined;
    }
    return [...new Set(actions.filter(action => typeof action === "string" && action.trim()).map(action => action.trim()))]
      .sort(compareOrdinalStrings);
  }

  private normalizeSupportedEvents(events?: string[]): string[] | undefined {
    if (!events) {
      return undefined;
    }
    return [...new Set(events.filter(event => typeof event === "string" && event.trim()).map(event => event.trim().slice(0, 160)))]
      .sort(compareOrdinalStrings);
  }

  private normalizeActionDescriptors(
    descriptors?: DeviceActionDescriptor[],
    supportedActions?: string[],
  ): DeviceActionDescriptor[] | undefined {
    if (!descriptors?.length) {
      return undefined;
    }

    const supported = new Set(this.normalizeSupportedActions(supportedActions) ?? []);
    const normalized = new Map<string, DeviceActionDescriptor>();

    for (const descriptor of descriptors) {
      if (!descriptor || typeof descriptor !== "object") continue;
      const action = this.normalizeDescriptorText(descriptor.action, 120);
      const capability = this.normalizeDescriptorText(descriptor.capability, 80);
      const capabilityLabel = this.normalizeDescriptorText(descriptor.capabilityLabel, 120);
      const label = this.normalizeDescriptorText(descriptor.label, 120);
      const kind = descriptor.kind;

      if (!action || !capability || !capabilityLabel || !label) continue;
      if (kind !== "sensor" && kind !== "actuator") continue;
      if (supported.size > 0 && !supported.has(action)) continue;

      const parameters = this.normalizeActionParameters(descriptor.parameters);
      normalized.set(action, {
        action,
        capability,
        capabilityLabel,
        label,
        kind,
        ...(parameters ? { parameters } : {}),
      });
    }

    const result = [...normalized.values()].sort((a, b) => a.action.localeCompare(b.action));
    return result.length > 0 ? result : undefined;
  }

  private normalizeActionParameters(parameters?: DeviceActionParameterDescriptor[]): DeviceActionParameterDescriptor[] | undefined {
    if (!parameters?.length) return undefined;

    const seen = new Set<string>();
    const normalized: DeviceActionParameterDescriptor[] = [];
    for (const parameter of parameters) {
      if (!parameter || typeof parameter !== "object") continue;
      const name = this.normalizeDescriptorText(parameter.name, 64);
      const label = this.normalizeDescriptorText(parameter.label, 120);
      const type = parameter.type;
      if (!name || !label || !/^[A-Za-z_]\w*$/.test(name) || seen.has(name)) continue;
      if (type !== "string" && type !== "number" && type !== "integer" && type !== "boolean" && type !== "enum") continue;

      const options = this.normalizeActionParameterOptions(parameter);
      if (type === "enum" && !options?.length) continue;
      const defaultValue = this.normalizeActionParameterDefault(parameter, options);
      if (parameter.defaultValue !== undefined && defaultValue === undefined) continue;

      seen.add(name);
      normalized.push({
        name,
        label,
        type,
        ...(parameter.required === undefined ? {} : { required: Boolean(parameter.required) }),
        ...(parameter.description ? { description: parameter.description.trim().slice(0, 240) } : {}),
        ...(defaultValue === undefined ? {} : { defaultValue }),
        ...(Number.isFinite(parameter.min) ? { min: parameter.min } : {}),
        ...(Number.isFinite(parameter.max) ? { max: parameter.max } : {}),
        ...(Number.isFinite(parameter.step) ? { step: parameter.step } : {}),
        ...(parameter.unit ? { unit: parameter.unit.trim().slice(0, 24) } : {}),
        ...(options ? { options } : {}),
        ...(parameter.advanced === undefined ? {} : { advanced: Boolean(parameter.advanced) }),
      });
    }

    return normalized.length > 0 ? normalized : undefined;
  }

  private normalizeActionParameterOptions(parameter: DeviceActionParameterDescriptor): DeviceActionParameterOption[] | undefined {
    if (parameter.type !== "enum") return undefined;
    if (!parameter.options?.length) return undefined;
    const options = parameter.options
      .filter(option => option && typeof option === "object")
      .map(option => {
        const label = this.normalizeDescriptorText(option.label, 120);
        if (!label || !this.isActionParameterValue(option.value)) return undefined;
        return { label, value: option.value };
      })
      .filter((option): option is DeviceActionParameterOption => Boolean(option));
    return options.length > 0 ? options : undefined;
  }

  private normalizeActionParameterDefault(
    parameter: DeviceActionParameterDescriptor,
    options?: DeviceActionParameterOption[],
  ): DeviceActionParameterValue | undefined {
    const value = parameter.defaultValue;
    if (value === undefined) return undefined;
    if (!this.isActionParameterValue(value)) return undefined;
    if (parameter.type === "enum") {
      return options?.some(option => option.value === value) ? value : undefined;
    }
    if (parameter.type === "integer") {
      return typeof value === "number" && Number.isInteger(value) ? value : undefined;
    }
    if (parameter.type === "number") {
      return typeof value === "number" ? value : undefined;
    }
    if (parameter.type === "boolean") {
      return typeof value === "boolean" ? value : undefined;
    }
    return typeof value === "string" ? value : undefined;
  }

  private isActionParameterValue(value: unknown): value is DeviceActionParameterValue {
    return typeof value === "string"
      || typeof value === "boolean"
      || typeof value === "number" && Number.isFinite(value);
  }

  private normalizeEventDescriptors(
    descriptors?: DeviceEventDescriptor[],
    supportedEvents?: string[],
  ): DeviceEventDescriptor[] | undefined {
    if (!descriptors?.length) {
      return undefined;
    }

    const supported = new Set(this.normalizeSupportedEvents(supportedEvents) ?? []);
    const normalized = new Map<string, DeviceEventDescriptor>();

    for (const descriptor of descriptors) {
      if (!descriptor || typeof descriptor !== "object") continue;
      const allowedKeys = new Set(["event", "capability", "capabilityLabel", "label", "delivery"]);
      if (Object.keys(descriptor).some(key => !allowedKeys.has(key))) {
        throw new AppError(400, "Device event descriptor contains an unknown field", { code: "connected_device_event_descriptor_invalid" });
      }
      const event = this.normalizeDescriptorText(descriptor.event, 160);
      const capability = this.normalizeDescriptorText(descriptor.capability, 80);
      const capabilityLabel = this.normalizeDescriptorText(descriptor.capabilityLabel, 120);
      const label = this.normalizeDescriptorText(descriptor.label, 120);

      if (!event || !capability || !capabilityLabel || !label) continue;
      if (supported.size > 0 && !supported.has(event)) continue;

      const delivery = this.normalizeEventDeliveryPolicy(descriptor.delivery);
      normalized.set(event, {
        event,
        capability,
        capabilityLabel,
        label,
        ...(delivery ? { delivery } : {}),
      });
    }

    const result = [...normalized.values()].sort((a, b) => a.event.localeCompare(b.event));
    return result.length > 0 ? result : undefined;
  }

  private normalizeEventDeliveryPolicy(
    delivery: DeviceEventDescriptor["delivery"],
  ): DeviceEventDescriptor["delivery"] {
    if (delivery === undefined) return undefined;
    if (!delivery || typeof delivery !== "object") {
      throw new AppError(400, "Device event delivery policy is invalid", { code: "connected_device_event_delivery_invalid" });
    }
    if (Object.keys(delivery).some(key => key !== "mode" && key !== "maximumAgeMs")) {
      throw new AppError(400, "Device event delivery policy contains an unknown field", { code: "connected_device_event_delivery_invalid" });
    }

    const mode = delivery.mode;
    if (mode !== "best_effort" && mode !== "latest_state" && mode !== "durable_event") {
      throw new AppError(400, "Device event delivery mode is invalid", { code: "connected_device_event_delivery_invalid" });
    }
    if (mode === "best_effort") {
      if (delivery.maximumAgeMs !== undefined) {
        throw new AppError(400, "Best-effort events cannot define a maximum age", { code: "connected_device_event_delivery_invalid" });
      }
      return { mode };
    }

    const maximumAgeMs = delivery.maximumAgeMs;
    if (!Number.isInteger(maximumAgeMs) || (maximumAgeMs as number) < 1_000 || (maximumAgeMs as number) > 24 * 60 * 60 * 1_000) {
      throw new AppError(400, "Reliable events require a maximum age between one second and 24 hours", { code: "connected_device_event_delivery_invalid" });
    }
    return { mode, maximumAgeMs };
  }

  private normalizeEventSeverity(severity: ConnectedDeviceEventSeverity | undefined): ConnectedDeviceEventSeverity {
    return severity === "warn" || severity === "error" ? severity : "info";
  }

  private normalizeEventDeliveryHealth(value: ConnectedDeviceEventDeliveryHealth | undefined): ConnectedDeviceEventDeliveryHealth | undefined {
    if (!value || typeof value !== "object") return undefined;
    const pendingCount = this.normalizeBoundedInteger(value.pendingCount, 0, 10_000);
    const pendingBytes = this.normalizeBoundedInteger(value.pendingBytes, 0, 128 * 1024 * 1024);
    const oldestPendingAgeMs = value.oldestPendingAgeMs === undefined
      ? undefined
      : this.normalizeBoundedInteger(value.oldestPendingAgeMs, 0, 24 * 60 * 60 * 1_000);
    if (pendingCount === undefined || pendingBytes === undefined || typeof value.overflowed !== "boolean") return undefined;
    return {
      pendingCount,
      pendingBytes,
      ...(oldestPendingAgeMs === undefined ? {} : { oldestPendingAgeMs }),
      overflowed: value.overflowed,
    };
  }

  private normalizeBoundedInteger(value: unknown, minimum: number, maximum: number): number | undefined {
    return typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum
      ? value
      : undefined;
  }

  private parseEventOccurredAt(value: string | undefined, fallback: Date): Date {
    if (!value) {
      return fallback;
    }

    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new AppError(400, "Device event timestamp is invalid", { code: "connected_device_event_timestamp_invalid" });
    }
    if (parsed.getTime() > fallback.getTime() + 30_000) {
      throw new AppError(400, "Device event timestamp is too far in the future", { code: "connected_device_event_timestamp_future" });
    }
    return parsed;
  }

  private normalizeEventPayload(payload: unknown): unknown {
    if (payload === undefined) {
      return undefined;
    }

    let serialized: string;
    try {
      serialized = JSON.stringify(payload);
    } catch {
      throw new AppError(400, "Device event payload must be JSON serializable", { code: "connected_device_event_payload_invalid" });
    }

    const maxPayloadBytes = this.maxEventPayloadBytes();

    if (Buffer.byteLength(serialized, "utf8") > maxPayloadBytes) {
      throw new AppError(400, "Device event payload is too large", { code: "connected_device_event_payload_too_large" });
    }

    return JSON.parse(serialized);
  }

  private normalizeDescriptorText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed.slice(0, maxLength);
  }
}
