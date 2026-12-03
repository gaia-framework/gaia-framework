import { randomUUID } from "node:crypto";
import mqtt, { type IClientOptions, type MqttClient } from "mqtt";
import {
  buildConnectedDeviceMqttTopics,
  buildGatewaySubscription,
  decodeControlMessage,
  decodeArtifactChunkFrame,
  encodeControlMessage,
  negotiateProtocolFeatures,
  parseDeviceIdFromMqttTopic,
  parseArtifactChunkMqttTopic,
  type ConnectedDeviceControlMessage,
  type JsonObject,
} from "@gaia-framework/connected-device-protocol";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import type { ConnectedDeviceMqttGateway } from "../../application/ports/services/ConnectedDeviceMqttGateway.js";
import type { ConnectedDeviceMqttGatewayService } from "../../application/services/ConnectedDeviceMqttGatewayService.js";

const COMMAND_POLL_MS = 250;

export interface MqttConnectedDeviceGatewayHostOptions {
  brokerUrl: string;
  topicRoot: string;
  subscriptionGroup: string;
  clientId: string;
  username?: string;
  password?: string | Buffer;
  connectProperties?: IClientOptions["properties"];
  reconnectPeriodMs?: number;
  cleanStart?: boolean;
  keepAliveSeconds: number;
  sessionExpirySeconds: number;
  maximumPacketBytes: number;
  artifactChunkBytes: number;
  ca?: string;
  services: ConnectedDeviceMqttGatewayService;
  logger: LoggerService;
  metrics?: MetricsService;
  clientFactory?: (url: string, options: IClientOptions) => MqttClient;
}

export class MqttConnectedDeviceGatewayHost implements ConnectedDeviceMqttGateway {
  private client?: MqttClient;
  private commandTimer?: NodeJS.Timeout;
  private ready = false;
  private readinessReason?: string;
  private commandPollActive = false;
  private unregisterRealtimeMediaPublisher?: () => void;

  constructor(private readonly options: MqttConnectedDeviceGatewayHostOptions) {}

  async start(): Promise<void> {
    if (this.client) return;
    const clientFactory = this.options.clientFactory ?? mqtt.connect.bind(mqtt);
    const client = clientFactory(this.options.brokerUrl, {
      protocolVersion: 5,
      // Mosquitto keeps the existing ephemeral shared-subscription behavior.
      // Provider strategies may retain the same broker session across a
      // credential refresh when their client identity remains stable.
      clean: this.options.cleanStart ?? true,
      clientId: this.options.clientId,
      username: this.options.username,
      password: this.options.password,
      keepalive: this.options.keepAliveSeconds,
      reconnectPeriod: this.options.reconnectPeriodMs ?? 1_000,
      connectTimeout: 15_000,
      ca: this.options.ca,
      rejectUnauthorized: true,
      properties: {
        sessionExpiryInterval: this.options.cleanStart === false
          ? this.options.sessionExpirySeconds
          : 0,
        receiveMaximum: 100,
        maximumPacketSize: this.options.maximumPacketBytes,
        ...this.options.connectProperties,
      },
    });
    this.client = client;
    this.unregisterRealtimeMediaPublisher = this.options.services.registerRealtimeMediaPublisher(
      async (deviceId, message) => await this.publish(
        buildConnectedDeviceMqttTopics(this.options.topicRoot, deviceId).downRealtimeMedia,
        message,
        1,
        message.type === "realtime_media_start" || message.type === "realtime_media_lease"
          ? Math.max(1, Math.ceil((new Date(message.expiresAt).getTime() - Date.now()) / 1_000))
          : 120,
      ),
    );
    client.on("message", (topic, payload) => {
      this.handleMessage(topic, payload).catch(error => {
        this.options.logger.warn("MQTT connected-device uplink was rejected", {
          category: "mqtt_uplink_rejected",
          channel: classifyUplinkChannel(this.options.topicRoot, topic),
          messageType: controlMessageTypeHint(payload),
          reason: safeReason(error),
        });
      });
    });
    client.on("reconnect", () => {
      this.markNotReady("broker_reconnecting");
      this.options.metrics?.incrementCounter("connected_device_mqtt_gateway_lifecycle_total", 1, { state: "reconnecting" });
    });
    client.on("close", () => {
      this.markNotReady("broker_disconnected");
      this.options.metrics?.incrementCounter("connected_device_mqtt_gateway_lifecycle_total", 1, { state: "disconnected" });
    });
    client.on("error", () => {
      this.markNotReady("broker_error");
      this.options.metrics?.incrementCounter("connected_device_mqtt_gateway_lifecycle_total", 1, { state: "error" });
    });
    client.on("connect", () => {
      if (!this.commandTimer) return;
      subscribe(client, buildGatewaySubscription(this.options.topicRoot, this.options.subscriptionGroup))
        .then(() => {
          this.ready = true;
          this.readinessReason = undefined;
          this.options.metrics?.setGauge("connected_device_mqtt_gateway_ready", 1);
        })
        .catch(() => {
          this.markNotReady("broker_subscription_failed");
          this.options.metrics?.incrementCounter("connected_device_mqtt_subscription_failures_total");
        });
    });
    try {
      await waitForConnect(client);
      await subscribe(client, buildGatewaySubscription(this.options.topicRoot, this.options.subscriptionGroup));
      this.ready = true;
      this.readinessReason = undefined;
      this.options.metrics?.setGauge("connected_device_mqtt_gateway_ready", 1);
      this.commandTimer = setInterval(() => {
        this.dispatchCommands().catch(error => {
          this.options.logger.warn("MQTT connected-device command polling failed", {
            category: "mqtt_command_poll_failed",
            reason: safeReason(error),
          });
        });
      }, COMMAND_POLL_MS);
    } catch (error) {
      if (this.client === client) this.client = undefined;
      this.unregisterRealtimeMediaPublisher?.();
      this.unregisterRealtimeMediaPublisher = undefined;
      this.markNotReady("broker_start_failed");
      await close(client).catch(() => undefined);
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.commandTimer) clearInterval(this.commandTimer);
    this.commandTimer = undefined;
    this.unregisterRealtimeMediaPublisher?.();
    this.unregisterRealtimeMediaPublisher = undefined;
    const client = this.client;
    this.client = undefined;
    this.ready = false;
    this.readinessReason = "stopped";
    this.options.metrics?.setGauge("connected_device_mqtt_gateway_ready", 0);
    if (client) await close(client);
  }

  readiness(): Readonly<{ ready: boolean; reason?: string }> {
    return { ready: this.ready, ...(this.readinessReason ? { reason: this.readinessReason } : {}) };
  }

  private async handleMessage(topic: string, payload: Buffer): Promise<void> {
    const deviceId = parseDeviceIdFromMqttTopic(this.options.topicRoot, topic);
    if (!deviceId) throw new Error("MQTT topic did not contain a valid device ID");
    if (topic.includes("/artifacts/chunks/")) {
      await this.handleArtifactChunk(deviceId, topic, payload);
      return;
    }
    const message = decodeControlMessage(payload);
    if (["hello", "presence", "heartbeat"].includes(message.type)) {
      await this.handleLifecycleMessage(deviceId, message);
    } else if (message.type === "device_event") {
      await this.handleDeviceEvent(deviceId, message);
    } else if (message.type === "command_receipt" || message.type === "command_result" || message.type === "command_cancellation_ack") {
      await this.handleCommandUplink(deviceId, message);
    } else if (["artifact_start", "artifact_cancel", "artifact_complete"].includes(message.type)) {
      await this.handleArtifactControl(deviceId, message);
    } else if (["realtime_media_start_ack", "realtime_media_state", "realtime_media_stop_ack"].includes(message.type)) {
      await this.options.services.acceptRealtimeMedia(deviceId, message as never);
    }
  }

  private async handleArtifactChunk(deviceId: string, topic: string, payload: Buffer): Promise<void> {
    const route = parseArtifactChunkMqttTopic(this.options.topicRoot, topic);
    if (route?.deviceId !== deviceId) throw new Error("MQTT artifact chunk topic is invalid");
    const frame = decodeArtifactChunkFrame(payload, this.options.maximumPacketBytes);
    if (frame.transferId !== route.transferId || frame.sequence !== route.sequence) {
      throw new Error("MQTT artifact chunk topic does not match its frame");
    }
    const result = await this.options.services.acceptArtifactChunk(deviceId, await this.requireSession(deviceId), frame);
    await this.publishArtifactControl(deviceId, frame.transferId, result);
  }

  private async handleLifecycleMessage(deviceId: string, message: ConnectedDeviceControlMessage): Promise<void> {
    if (message.type === "hello") {
      await this.options.services.acceptHello(deviceId, message.payload);
      const features = negotiateProtocolFeatures(message.protocol.features);
      await this.publish(buildConnectedDeviceMqttTopics(this.options.topicRoot, deviceId).downControl, {
        type: "capability_acceptance",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: {
          kind: "registered",
          deviceId,
          features,
          eventAcknowledgments: features.includes("device_event_ack"),
          artifactChunkBytes: this.options.artifactChunkBytes,
        },
      }, 1);
      return;
    }
    if (message.type === "presence" && message.payload.state === "offline") {
      await this.options.services.acceptDisconnect(deviceId, message.payload.sessionId);
      return;
    }
    if (message.type === "heartbeat") {
      if (message.payload.kind === "capability_snapshot") {
        const sessionId = await this.requireSession(deviceId);
        await this.options.services.acceptCapabilitySnapshot(deviceId, sessionId, message.payload);
        const snapshot = asObject(message.payload.snapshot);
        await this.publish(buildConnectedDeviceMqttTopics(this.options.topicRoot, deviceId).downControl, {
          type: "capability_acceptance",
          messageId: randomUUID(),
          sentAt: new Date().toISOString(),
          payload: {
            kind: "capability_snapshot",
            snapshotVersion: typeof snapshot?.snapshotVersion === "number" ? snapshot.snapshotVersion : 0,
            correlationId: typeof snapshot?.correlationId === "string" ? snapshot.correlationId : "invalid",
          },
        }, 1);
      } else {
        await this.options.services.acceptHeartbeat(deviceId, message.payload);
      }
    }
  }

  private async handleDeviceEvent(
    deviceId: string,
    message: Extract<ConnectedDeviceControlMessage, { type: "device_event" }>,
  ): Promise<void> {
    const acknowledgment = await this.options.services.ingestEvent(deviceId, await this.requireSession(deviceId), message.payload);
    await this.publish(buildConnectedDeviceMqttTopics(this.options.topicRoot, deviceId).downEventAcknowledgments, {
      type: "device_event_ack",
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { sourceEventId: message.payload.sourceEventId, status: acknowledgment.status },
    }, 1);
  }

  private async handleCommandUplink(deviceId: string, message: ConnectedDeviceControlMessage): Promise<void> {
    if (message.type === "command_receipt") {
      await this.options.services.acceptCommandReceipt(deviceId, message.payload.commandId);
      return;
    }
    if (message.type === "command_result") {
      await this.options.services.acceptCommandResult(deviceId, {
        commandId: message.payload.commandId,
        commandHash: message.payload.commandHash,
        certainty: message.payload.certainty,
        success: message.payload.success,
        result: message.payload.result,
        error: typeof message.payload.error === "string" ? message.payload.error : undefined,
      });
      return;
    }
    if (message.type === "command_cancellation_ack") {
      await this.options.services.acceptCommandCancellationAcknowledgment(deviceId, message.payload);
    }
  }

  private async handleArtifactControl(deviceId: string, message: ConnectedDeviceControlMessage): Promise<void> {
    if (message.type === "artifact_start") {
      const result = await this.options.services.startArtifact(deviceId, await this.requireSession(deviceId), message.payload);
      await this.publishArtifactControl(deviceId, message.payload.transferId, result);
      return;
    }
    if (message.type === "artifact_cancel") {
      await this.options.services.cancelArtifact(deviceId, await this.requireSession(deviceId), message.payload.transferId);
      return;
    }
    if (message.type === "artifact_complete") {
      const result = await this.options.services.completeArtifact(deviceId, await this.requireSession(deviceId), message.payload.transferId);
      await this.publishArtifactControl(deviceId, message.payload.transferId, result);
    }
  }

  private async dispatchCommands(): Promise<void> {
    if (this.commandPollActive || !this.ready || !this.client?.connected) return;
    this.commandPollActive = true;
    try {
      const cancellations = await this.options.services.leaseCommandCancellations();
      for (const command of cancellations) {
        // Persist the attempt before publishing. A fast device can acknowledge
        // cancellation before the broker's PUBACK callback settles.
        await this.options.services.markCommandCancellationDispatched(command.id);
        await this.publish(buildConnectedDeviceMqttTopics(this.options.topicRoot, command.deviceId).downCommands, {
          type: "command_cancellation",
          messageId: randomUUID(),
          sentAt: new Date().toISOString(),
          payload: { commandId: command.id, commandHash: command.commandHash },
        }, 1, 120);
      }
      const commands = await this.options.services.leaseCommands();
      for (const command of commands) {
        const remainingSeconds = Math.max(1, Math.ceil((command.expiresAt.getTime() - Date.now()) / 1_000));
        await this.publish(buildConnectedDeviceMqttTopics(this.options.topicRoot, command.deviceId).downCommands, {
          type: "command",
          messageId: randomUUID(),
          sentAt: new Date().toISOString(),
          expiresAt: command.expiresAt.toISOString(),
          payload: {
            commandId: command.id,
            action: command.action,
            commandHash: command.commandHash,
            ...(command.payload === undefined ? {} : { arguments: toJsonObject(command.payload) }),
          },
        }, 1, remainingSeconds);
      }
    } catch (error) {
      this.options.logger.warn("MQTT connected-device command dispatch was deferred", {
        category: "mqtt_command_dispatch_deferred",
        reason: safeReason(error),
      });
    } finally {
      this.commandPollActive = false;
    }
  }

  private async requireSession(deviceId: string): Promise<string> {
    return this.options.services.resolveActiveSession(deviceId);
  }

  private markNotReady(reason: string): void {
    this.ready = false;
    this.readinessReason = reason;
    this.options.metrics?.setGauge("connected_device_mqtt_gateway_ready", 0);
  }

  private publishArtifactControl(
    deviceId: string,
    transferId: string,
    result: Record<string, unknown>,
  ): Promise<void> {
    const status = String(result.status);
    const allowedStatus = new Set(["accept", "chunk_ack", "committed", "rejected", "resume"]);
    if (!allowedStatus.has(status)) throw new Error("Artifact service returned an invalid status");
    return this.publish(buildConnectedDeviceMqttTopics(this.options.topicRoot, deviceId).downArtifactsControl, {
      type: "artifact_control",
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      payload: {
        transferId,
        status: status as "accept" | "chunk_ack" | "committed" | "rejected" | "resume",
        ...artifactControlResultFields(result),
      },
    }, 1);
  }

  private publish(topic: string, message: ConnectedDeviceControlMessage, qos: 0 | 1, expirySeconds?: number): Promise<void> {
    const client = this.client;
    if (!client?.connected) throw new Error("MQTT gateway is disconnected");
    this.options.metrics?.addUpDownCounter("connected_device_mqtt_publishes_inflight", 1);
    return new Promise((resolve, reject) => {
      client.publish(topic, Buffer.from(encodeControlMessage(message)), {
        qos,
        retain: false,
        properties: expirySeconds ? { messageExpiryInterval: expirySeconds } : undefined,
      }, error => {
        this.options.metrics?.addUpDownCounter("connected_device_mqtt_publishes_inflight", -1);
        if (error) {
          this.options.metrics?.incrementCounter("connected_device_mqtt_publish_failures_total");
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
}

function artifactControlResultFields(result: Record<string, unknown>): JsonObject {
  return {
    ...(isNonNegativeInteger(result.nextSequence) ? { nextSequence: result.nextSequence } : {}),
    ...(isNonNegativeInteger(result.receivedBytes) ? { receivedBytes: result.receivedBytes } : {}),
    ...(isNonNegativeInteger(result.sequence) ? { sequence: result.sequence } : {}),
    ...(isNonNegativeInteger(result.size) ? { size: result.size } : {}),
    ...(typeof result.mediaId === "string" ? { mediaId: result.mediaId } : {}),
    ...(typeof result.contentType === "string" ? { contentType: result.contentType } : {}),
    ...(typeof result.expiresAt === "string" ? { expiresAt: result.expiresAt } : {}),
    ...(typeof result.reason === "string" ? { reason: result.reason } : {}),
  };
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function classifyUplinkChannel(topicRoot: string, topic: string): string {
  const normalizedRoot = trimTrailingSlashes(topicRoot);
  const suffix = topic.startsWith(`${normalizedRoot}/devices/`)
    ? topic.slice(`${normalizedRoot}/devices/`.length).split("/").slice(1).join("/")
    : "";
  if (suffix === "up/lifecycle") return "lifecycle";
  if (suffix === "up/events") return "events";
  if (suffix === "up/commands/results") return "command_results";
  if (suffix === "up/artifacts/control") return "artifact_control";
  if (suffix.startsWith("up/artifacts/chunks/")) return "artifact_chunk";
  return "unknown";
}

function controlMessageTypeHint(payload: Buffer): string {
  try {
    const parsed = JSON.parse(payload.toString("utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const type = (parsed as { type?: unknown }).type;
      if (typeof type === "string" && /^[a-z_]{1,40}$/.test(type)) return type;
    }
  } catch {
    // The protocol decoder owns the bounded user-facing rejection.
  }
  return "unknown";
}

function waitForConnect(client: MqttClient): Promise<void> {
  if (client.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("MQTT gateway connection timed out")), 15_000);
    client.once("connect", () => { clearTimeout(timeout); resolve(); });
    client.once("error", error => { clearTimeout(timeout); reject(error); });
  });
}

function subscribe(client: MqttClient, topic: string): Promise<void> {
  return new Promise((resolve, reject) => client.subscribe(topic, { qos: 1 }, error => error ? reject(error) : resolve()));
}

function close(client: MqttClient): Promise<void> {
  return new Promise((resolve, reject) => {
    client.end(false, {}, error => error ? reject(error) : resolve());
  });
}

function safeReason(error: unknown): string {
  if (!error || typeof error !== "object") return "unknown_error";
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(code)) return code;
  const name = error instanceof Error ? error.name : undefined;
  return name && /^[A-Za-z][A-Za-z0-9]{0,79}$/.test(name) ? name : "unknown_error";
}

function asObject(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function toJsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return structuredClone(value) as JsonObject;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end -= 1;
  return value.slice(0, end);
}
