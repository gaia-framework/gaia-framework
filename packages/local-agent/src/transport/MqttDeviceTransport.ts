import { randomInt, randomUUID } from "node:crypto";
import mqtt, { IClientOptions, MqttClient, Packet } from "mqtt";
import type { ActionResponse } from "@gaia-framework/action-executor-core";
import {
  buildConnectedDeviceMqttTopics,
  ConnectedDeviceControlMessage,
  decodeControlMessage,
  DeviceArtifactControlMessage,
  encodeControlMessage,
  JsonObject,
  JsonValue,
  RealtimeMediaLeaseControlMessage,
  RealtimeMediaStartControlMessage,
  RealtimeMediaStopControlMessage,
} from "@gaia-framework/connected-device-protocol";
import type { DeviceEventAcknowledgment, LocalAgentHelloPayload, LocalAgentLogger } from "../runtime/types.js";
import type {
  ConnectedDeviceRuntimeTransport,
  ConnectedDeviceTransportSession,
  RuntimeDeviceCommand,
  RuntimeTransportCloseHandler,
} from "./ConnectedDeviceRuntimeTransport.js";
import { resolveAuthorizationGraceDeadline } from "./mqttAuthorizationGrace.js";

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_KEEPALIVE_SECONDS = 30;
const DEFAULT_SESSION_EXPIRY_SECONDS = 3_600;
const DEFAULT_MAXIMUM_PACKET_BYTES = 262_144;
const DEFAULT_HELLO_RETRY_MS = 2_000;
const MINIMUM_RECONNECT_DELAY_MS = 1_000;
const MAXIMUM_RECONNECT_DELAY_MS = 30_000;
const RECONNECT_SUMMARY_INTERVAL_MS = 30_000;
const MAXIMUM_PENDING_DOWNLINK_MESSAGES = 256;

export interface MqttDeviceTransportOptions {
  brokerUrl: string;
  deviceId: string;
  sessionId: string;
  clientId: string;
  username?: string;
  password?: string;
  authentication?:
    | { type: "username_password"; username?: string; password?: string }
    | {
      type: "x509_thumbprint";
      authenticationName: string;
      certificatePem: string;
      privateKeyPem: string;
      provisionedAt?: string;
    };
  topicRoot?: string;
  keepAliveSeconds?: number;
  sessionExpirySeconds?: number;
  maximumPacketBytes?: number;
  caCertificate?: string;
  rejectUnauthorized?: boolean;
  reconnectPeriodMs?: number;
  connectTimeoutMs?: number;
  helloRetryMs?: number;
  logger?: LocalAgentLogger;
  clientFactory?: (url: string, options: IClientOptions) => MqttClient;
}

export function createMqttDeviceTransport(options: MqttDeviceTransportOptions): ConnectedDeviceRuntimeTransport {
  validateMqttOptions(options);
  return new MqttDeviceTransport(options);
}

class MqttDeviceTransport implements ConnectedDeviceRuntimeTransport {
  readonly kind = "mqtt" as const;

  constructor(private readonly options: MqttDeviceTransportOptions) {}

  async connect(signal?: AbortSignal): Promise<ConnectedDeviceTransportSession> {
    const clientFactory = this.options.clientFactory ?? mqtt.connect.bind(mqtt);
    const authentication = resolveMqttAuthentication(this.options);
    const client = clientFactory(this.options.brokerUrl, {
      protocolVersion: 5,
      clean: false,
      clientId: this.options.clientId,
      username: authentication.username,
      password: authentication.password,
      cert: authentication.certificatePem,
      key: authentication.privateKeyPem,
      keepalive: this.options.keepAliveSeconds ?? DEFAULT_KEEPALIVE_SECONDS,
      reconnectPeriod: boundedReconnectDelay(this.options.reconnectPeriodMs ?? MINIMUM_RECONNECT_DELAY_MS),
      connectTimeout: this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      rejectUnauthorized: this.options.rejectUnauthorized ?? true,
      ca: this.options.caCertificate,
      properties: {
        sessionExpiryInterval: this.options.sessionExpirySeconds ?? DEFAULT_SESSION_EXPIRY_SECONDS,
        receiveMaximum: 20,
        maximumPacketSize: this.options.maximumPacketBytes ?? DEFAULT_MAXIMUM_PACKET_BYTES,
      },
      will: {
        topic: buildConnectedDeviceMqttTopics(this.options.topicRoot ?? "gaia/v1", this.options.deviceId).upLifecycle,
        payload: Buffer.from(encodeControlMessage(offlinePresenceMessage(this.options.sessionId))),
        qos: 1,
        retain: false,
        properties: { messageExpiryInterval: 120 },
      },
    });

    if (signal?.aborted) {
      client.end(true);
      throw signal.reason ?? new Error("MQTT connection canceled");
    }
    const abort = () => client.end(true);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await waitForConnect(
        client,
        this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
        resolveAuthorizationGraceDeadline(authentication.provisionedAt),
      );
      return await createMqttSession(client, this.options);
    } catch (error) {
      client.end(true);
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
}

async function createMqttSession(client: MqttClient, options: MqttDeviceTransportOptions): Promise<ConnectedDeviceTransportSession> {
  const topics = buildConnectedDeviceMqttTopics(options.topicRoot ?? "gaia/v1", options.deviceId);
  const logger = options.logger;
  const registeredHandlers: Array<(payload: JsonObject) => void | Promise<void>> = [];
  const capabilityHandlers: Array<(payload: JsonObject) => void> = [];
  const protocolErrorHandlers: Array<(message: string) => void> = [];
  const connectivityHandlers: Array<(connected: boolean) => void> = [];
  const eventAckHandlers: Array<(ack: DeviceEventAcknowledgment) => void> = [];
  const commandHandlers: Array<(command: RuntimeDeviceCommand) => void | Promise<void>> = [];
  const cancellationHandlers: Array<(commandId: string, commandHash: string) => void | Promise<void>> = [];
  const artifactHandlers: Array<(message: DeviceArtifactControlMessage) => void> = [];
  const realtimeMediaStartHandlers: Array<(message: RealtimeMediaStartControlMessage) => void | Promise<void>> = [];
  const realtimeMediaLeaseHandlers: Array<(message: RealtimeMediaLeaseControlMessage) => void | Promise<void>> = [];
  const realtimeMediaStopHandlers: Array<(message: RealtimeMediaStopControlMessage) => void | Promise<void>> = [];
  const closeHandlers: RuntimeTransportCloseHandler[] = [];
  const pendingMessages: Array<{ topic: string; message: ConnectedDeviceControlMessage }> = [];
  let lastHello: LocalAgentHelloPayload | undefined;
  let closing = false;
  let stopPromise: Promise<void> | undefined;
  let connected = true;
  let helloAcknowledged = false;
  let registrationReady = false;
  let registrationDispatchInFlight = false;
  let helloRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectAttempt = 0;
  const reconnectEpisode = new MqttReconnectEpisode(
    message => protocolErrorHandlers.forEach(handler => handler(message)),
    message => logger?.info(message),
  );

  const publishControl = async (topic: string, message: ConnectedDeviceControlMessage, qos: 0 | 1, expirySeconds?: number): Promise<void> => {
    if (!await publish(client, topic, encodeControlMessage(message), qos, expirySeconds)) {
      throw new Error("MQTT transport is disconnected");
    }
  };
  const clearHelloRetry = () => {
    if (!helloRetryTimer) return;
    clearTimeout(helloRetryTimer);
    helloRetryTimer = undefined;
  };
  const scheduleHelloRetry = () => {
    clearHelloRetry();
    if (closing || !connected || helloAcknowledged || !lastHello) return;
    helloRetryTimer = setTimeout(() => {
      helloRetryTimer = undefined;
      void publishHelloUntilAcknowledged();
    }, options.helloRetryMs ?? DEFAULT_HELLO_RETRY_MS);
    helloRetryTimer.unref();
  };
  const publishHelloUntilAcknowledged = async (): Promise<void> => {
    if (closing || !connected || helloAcknowledged || !lastHello) return;
    try {
      await publishControl(topics.upLifecycle, helloMessage(lastHello), 1);
    } catch (error) {
      protocolErrorHandlers.forEach(handler => handler(`MQTT hello retry failed: ${getSafeMqttErrorReason(error)}`));
    } finally {
      scheduleHelloRetry();
    }
  };
  const handlers = {
    registeredHandlers,
    capabilityHandlers,
    eventAckHandlers,
    commandHandlers,
    cancellationHandlers,
    artifactHandlers,
    realtimeMediaStartHandlers,
    realtimeMediaLeaseHandlers,
    realtimeMediaStopHandlers,
    onAsyncError: (error: unknown) => protocolErrorHandlers.forEach(handler => handler(`MQTT message handler failed: ${getSafeMqttErrorReason(error)}`)),
  } satisfies MqttMessageHandlers;
  const flushPendingMessages = (): void => {
    if (pendingMessages.length === 0 || registrationDispatchInFlight || closing) return;
    const deferred: typeof pendingMessages = [];
    for (const entry of pendingMessages.splice(0)) {
      if (!canDispatchMqttMessage(entry.topic, entry.message, topics, handlers, registrationReady, registrationDispatchInFlight)) {
        deferred.push(entry);
        continue;
      }
      dispatchMqttMessage(entry.topic, entry.message, topics, handlers);
    }
    pendingMessages.push(...deferred);
  };
  const enqueuePendingMessage = (topic: string, message: ConnectedDeviceControlMessage): void => {
    if (closing) return;
    if (pendingMessages.length >= MAXIMUM_PENDING_DOWNLINK_MESSAGES) {
      logger?.warn("MQTT startup downlink backlog exceeded; persisted delivery will retry");
      return;
    }
    pendingMessages.push({ topic, message });
  };
  const dispatchRegisteredMessage = (payload: JsonObject): void => {
    registrationReady = false;
    registrationDispatchInFlight = true;
    const completions = registeredHandlers.map(handler => Promise.resolve(handler(payload)));
    void Promise.allSettled(completions)
      .then(results => {
        registrationDispatchInFlight = false;
        for (const result of results) {
          if (result.status === "rejected") handlers.onAsyncError(result.reason);
        }
        if (closing || results.some(result => result.status === "rejected")) return;
        registrationReady = true;
        flushPendingMessages();
      });
  };
  const closeTransport = (reason: string, publishOffline: boolean): Promise<void> => {
    if (stopPromise) return stopPromise;
    closing = true;
    registrationReady = false;
    registrationDispatchInFlight = false;
    stopPromise = (async () => {
      clearHelloRetry();
      client.options.reconnectPeriod = 0;
      if (!publishOffline && connected) {
        connected = false;
        connectivityHandlers.forEach(handler => handler(false));
      }
      try {
        if (publishOffline && client.connected) {
          await publishControl(topics.upLifecycle, offlinePresenceMessage(options.sessionId), 1, 120);
        }
      } catch {
        logger?.warn("MQTT offline presence could not be published before shutdown");
      } finally {
        pendingMessages.length = 0;
        await endClient(client);
      }
      closeHandlers.forEach(handler => handler(undefined, reason));
    })();
    return stopPromise;
  };
  client.on("message", (topic, payload) => {
    try {
      const message = decodeControlMessage(payload);
      if (topic === topics.downControl && message.type === "capability_acceptance" && message.payload.kind === "registered") {
        helloAcknowledged = true;
        clearHelloRetry();
      }
      if (!canDispatchMqttMessage(topic, message, topics, handlers, registrationReady, registrationDispatchInFlight)) {
        enqueuePendingMessage(topic, message);
        return;
      }
      if (topic === topics.downControl && message.type === "capability_acceptance" && message.payload.kind === "registered") {
        dispatchRegisteredMessage(message.payload);
        return;
      }
      dispatchMqttMessage(topic, message, topics, handlers);
    } catch {
      const safeMessage = "Invalid MQTT control message";
      logger?.warn(`MQTT control message rejected: ${safeMessage}`);
      protocolErrorHandlers.forEach(handler => handler(safeMessage));
    }
  });
  client.on("close", () => {
    if (!connected) return;
    connected = false;
    registrationReady = false;
    registrationDispatchInFlight = false;
    clearHelloRetry();
    connectivityHandlers.forEach(handler => handler(false));
  });
  client.on("connect", () => {
    reconnectAttempt = 0;
    client.options.reconnectPeriod = boundedReconnectDelay(options.reconnectPeriodMs ?? MINIMUM_RECONNECT_DELAY_MS);
    reconnectEpisode.recovered();
    subscribe(client, [topics.downControl, topics.downEventAcknowledgments, topics.downCommands, topics.downArtifactsControl, topics.downRealtimeMedia])
      .then(async () => {
        if (!connected) {
          connected = true;
          connectivityHandlers.forEach(handler => handler(true));
        }
        registrationReady = false;
        registrationDispatchInFlight = false;
        if (lastHello) {
          helloAcknowledged = false;
          await publishHelloUntilAcknowledged();
        }
      })
      .catch(error => protocolErrorHandlers.forEach(handler => handler(`MQTT resubscription failed: ${getSafeMqttErrorReason(error)}`)));
  });
  client.on("reconnect", () => {
    reconnectAttempt += 1;
    client.options.reconnectPeriod = reconnectDelay(reconnectAttempt, options.reconnectPeriodMs);
  });
  client.on("error", error => {
    const failure = classifyMqttFailure(error);
    reconnectEpisode.failed(failure.category, failure.terminal);
    if (failure.terminal && !closing) {
      void closeTransport(
        `MQTT transport stopped: ${failure.category}; rotate or reenroll the device credential`,
        false,
      );
    }
  });
  await subscribe(client, [topics.downControl, topics.downEventAcknowledgments, topics.downCommands, topics.downArtifactsControl, topics.downRealtimeMedia]);
  return {
    kind: "mqtt",
    lifecycle: {
      sendHello: async payload => {
        lastHello = payload;
        helloAcknowledged = false;
        registrationReady = false;
        registrationDispatchInFlight = false;
        await publishControl(topics.upLifecycle, helloMessage(payload), 1);
        scheduleHelloRetry();
      },
      sendHeartbeat: payload => publishControl(topics.upLifecycle, {
        type: "heartbeat",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload,
      }, 0),
      sendCapabilitySnapshot: snapshot => publishControl(topics.upLifecycle, {
        type: "heartbeat",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: { kind: "capability_snapshot", snapshot: toJsonObject(snapshot) },
      }, 1),
      onRegistered: handler => { registeredHandlers.push(handler); flushPendingMessages(); },
      onCapabilityAcknowledgment: handler => { capabilityHandlers.push(handler); flushPendingMessages(); },
      onProtocolError: handler => { protocolErrorHandlers.push(handler); },
      onConnectivityChanged: handler => { connectivityHandlers.push(handler); },
    },
    events: {
      send: async (event, signal) => {
        const published = await publish(client, topics.upEvents, encodeControlMessage({
        type: "device_event",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: toJsonObject(event) as JsonObject & { sourceEventId: string },
        }), event.deliveryMode === "best_effort" ? 0 : 1, event.deliveryMode === "best_effort" ? undefined : 86_400, signal);
        return published;
      },
      onAcknowledgment: handler => { eventAckHandlers.push(handler); flushPendingMessages(); },
    },
    commands: {
      onCommand: handler => { commandHandlers.push(handler); flushPendingMessages(); },
      onCancellation: handler => { cancellationHandlers.push(handler); flushPendingMessages(); },
      sendReceipt: commandId => publishControl(topics.upCommandResults, {
        type: "command_receipt",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: { commandId },
      }, 1),
      sendCancellationAcknowledgment: (commandId, commandHash, status) => publishControl(topics.upCommandResults, {
        type: "command_cancellation_ack",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: { commandId, commandHash, status },
      }, 1),
      sendResult: (response: ActionResponse, commandHash = "0".repeat(64), certainty = "known") => publishControl(topics.upCommandResults, {
        type: "command_result",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: {
          commandId: response.id,
          commandHash,
          certainty,
          success: response.success,
          action: response.action,
          ...(response.payload === undefined ? {} : { result: toJsonValue(response.payload) }),
          ...(response.error === undefined ? {} : { error: response.error.slice(0, 2_048) }),
        },
      }, 1),
    },
    artifacts: {
      sendControl: message => publishControl(topics.upArtifactsControl, message, 1),
      sendChunk: async (frame, transferId, sequence) => {
        if (!await publish(client, topics.upArtifactChunk(transferId, sequence), frame, 1)) {
          throw new Error("MQTT transport is disconnected");
        }
      },
      onControl: handler => { artifactHandlers.push(handler); flushPendingMessages(); },
    },
    realtimeMedia: {
      onStart: handler => { realtimeMediaStartHandlers.push(handler); flushPendingMessages(); },
      onLease: handler => { realtimeMediaLeaseHandlers.push(handler); flushPendingMessages(); },
      onStop: handler => { realtimeMediaStopHandlers.push(handler); flushPendingMessages(); },
      sendStartAcknowledgment: (sessionId, revision, controlHash, status) => publishControl(topics.upRealtimeMedia, {
        type: "realtime_media_start_ack",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: { sessionId, revision, controlHash, status },
      }, 1, 120),
      sendState: (sessionId, revision, state, reason) => publishControl(topics.upRealtimeMedia, {
        type: "realtime_media_state",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: {
          sessionId,
          revision,
          state,
          observedAt: new Date().toISOString(),
          ...(reason ? { reason: reason.slice(0, 256) } : {}),
        },
      }, 1, 120),
      sendStopAcknowledgment: (sessionId, revision, status) => publishControl(topics.upRealtimeMedia, {
        type: "realtime_media_stop_ack",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: { sessionId, revision, status },
      }, 1, 120),
    },
    onClose: handler => { closeHandlers.push(handler); },
    close: async () => closeTransport("MQTT transport stopped", true),
  };
}

interface MqttMessageHandlers {
  registeredHandlers: Array<(payload: JsonObject) => void | Promise<void>>;
  capabilityHandlers: Array<(payload: JsonObject) => void>;
  eventAckHandlers: Array<(ack: DeviceEventAcknowledgment) => void>;
  commandHandlers: Array<(command: RuntimeDeviceCommand) => void | Promise<void>>;
  cancellationHandlers: Array<(commandId: string, commandHash: string) => void | Promise<void>>;
  artifactHandlers: Array<(message: DeviceArtifactControlMessage) => void>;
  realtimeMediaStartHandlers: Array<(message: RealtimeMediaStartControlMessage) => void | Promise<void>>;
  realtimeMediaLeaseHandlers: Array<(message: RealtimeMediaLeaseControlMessage) => void | Promise<void>>;
  realtimeMediaStopHandlers: Array<(message: RealtimeMediaStopControlMessage) => void | Promise<void>>;
  onAsyncError(error: unknown): void;
}

function dispatchMqttMessage(
  topic: string,
  message: ConnectedDeviceControlMessage,
  topics: ReturnType<typeof buildConnectedDeviceMqttTopics>,
  handlers: MqttMessageHandlers,
): void {
  if (topic === topics.downEventAcknowledgments) dispatchEventAcknowledgment(message, handlers);
  else if (topic === topics.downCommands) dispatchCommandControl(message, handlers);
  else if (topic === topics.downArtifactsControl) dispatchArtifactControl(message, handlers);
  else if (topic === topics.downRealtimeMedia) dispatchRealtimeMediaControl(message, handlers);
  else if (topic === topics.downControl) dispatchLifecycleControl(message, handlers);
}

function canDispatchMqttMessage(
  topic: string,
  message: ConnectedDeviceControlMessage,
  topics: ReturnType<typeof buildConnectedDeviceMqttTopics>,
  handlers: MqttMessageHandlers,
  registrationReady: boolean,
  registrationDispatchInFlight: boolean,
): boolean {
  if (topic === topics.downEventAcknowledgments) return message.type !== "device_event_ack" || handlers.eventAckHandlers.length > 0;
  if (topic === topics.downCommands) return canDispatchCommandControl(message, handlers, registrationReady);
  if (topic === topics.downArtifactsControl) return message.type !== "artifact_control" || (registrationReady && handlers.artifactHandlers.length > 0);
  if (topic === topics.downRealtimeMedia) return canDispatchRealtimeMediaControl(message, handlers, registrationReady);
  if (topic === topics.downControl) return canDispatchLifecycleControl(message, handlers, registrationDispatchInFlight);
  return true;
}

function dispatchEventAcknowledgment(message: ConnectedDeviceControlMessage, handlers: MqttMessageHandlers): void {
  if (message.type === "device_event_ack") handlers.eventAckHandlers.forEach(handler => handler(message.payload));
}

function dispatchCommandControl(message: ConnectedDeviceControlMessage, handlers: MqttMessageHandlers): void {
  if (message.type === "command") {
    dispatchCommand(message, handlers);
    return;
  }
  if (message.type === "command_cancellation") {
    runAsyncCancellationHandlers(
      handlers.cancellationHandlers,
      [message.payload.commandId, message.payload.commandHash] as const,
      handlers.onAsyncError,
    );
  }
}

function dispatchArtifactControl(message: ConnectedDeviceControlMessage, handlers: MqttMessageHandlers): void {
  if (message.type === "artifact_control") handlers.artifactHandlers.forEach(handler => handler(message));
}

function dispatchRealtimeMediaControl(message: ConnectedDeviceControlMessage, handlers: MqttMessageHandlers): void {
  if (message.type === "realtime_media_start") runAsyncHandlers(handlers.realtimeMediaStartHandlers, message, handlers.onAsyncError);
  else if (message.type === "realtime_media_lease") runAsyncHandlers(handlers.realtimeMediaLeaseHandlers, message, handlers.onAsyncError);
  else if (message.type === "realtime_media_stop") runAsyncHandlers(handlers.realtimeMediaStopHandlers, message, handlers.onAsyncError);
}

function dispatchLifecycleControl(message: ConnectedDeviceControlMessage, handlers: MqttMessageHandlers): void {
  if (message.type === "capability_acceptance") dispatchCapabilityAcceptance(message.payload, handlers);
}

function canDispatchCommandControl(message: ConnectedDeviceControlMessage, handlers: MqttMessageHandlers, registrationReady: boolean): boolean {
  if (message.type === "command") return registrationReady && handlers.commandHandlers.length > 0;
  if (message.type === "command_cancellation") return registrationReady && handlers.cancellationHandlers.length > 0;
  return true;
}

function canDispatchRealtimeMediaControl(message: ConnectedDeviceControlMessage, handlers: MqttMessageHandlers, registrationReady: boolean): boolean {
  if (!registrationReady) return false;
  if (message.type === "realtime_media_start") return handlers.realtimeMediaStartHandlers.length > 0;
  if (message.type === "realtime_media_lease") return handlers.realtimeMediaLeaseHandlers.length > 0;
  if (message.type === "realtime_media_stop") return handlers.realtimeMediaStopHandlers.length > 0;
  return true;
}

function canDispatchLifecycleControl(message: ConnectedDeviceControlMessage, handlers: MqttMessageHandlers, registrationDispatchInFlight: boolean): boolean {
  if (message.type !== "capability_acceptance") return true;
  if (message.payload.kind === "registered") return handlers.registeredHandlers.length > 0 && !registrationDispatchInFlight;
  return handlers.capabilityHandlers.length > 0;
}

function dispatchCommand(
  message: Extract<ConnectedDeviceControlMessage, { type: "command" }>,
  handlers: MqttMessageHandlers,
): void {
  const command: RuntimeDeviceCommand = {
    id: message.payload.commandId,
    action: message.payload.action,
    payload: isRecord(message.payload.arguments) ? message.payload.arguments : undefined,
    commandHash: message.payload.commandHash,
    expiresAt: message.expiresAt,
  };
  runAsyncHandlers(handlers.commandHandlers, command, handlers.onAsyncError);
}

function dispatchCapabilityAcceptance(payload: JsonObject, handlers: MqttMessageHandlers): void {
  if (payload.kind === "registered") {
    runAsyncHandlers(handlers.registeredHandlers, payload, handlers.onAsyncError);
  } else {
    handlers.capabilityHandlers.forEach(handler => handler(payload));
  }
}

function runAsyncHandlers<T>(
  handlers: Array<(value: T) => void | Promise<void>>,
  value: T,
  onError: (error: unknown) => void,
): void {
  handlers.forEach(handler => Promise.resolve(handler(value)).catch(onError));
}

function runAsyncCancellationHandlers(
  handlers: Array<(commandId: string, commandHash: string) => void | Promise<void>>,
  value: readonly [string, string],
  onError: (error: unknown) => void,
): void {
  handlers.forEach(handler => Promise.resolve(handler(value[0], value[1])).catch(onError));
}

function getSafeMqttErrorReason(error: unknown): string {
  if (!error || typeof error !== "object") return "unknown";
  if ("code" in error && typeof error.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code)) {
    return error.code;
  }
  if (error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name)) return error.name;
  return "unknown";
}

interface ClassifiedMqttFailure {
  category: string;
  terminal: boolean;
}

function classifyMqttFailure(error: unknown): ClassifiedMqttFailure {
  const reasonCode = getNumericProperty(error, "reasonCode") ?? getNumericProperty(error, "code");
  if (reasonCode !== undefined) {
    const terminal = new Map<number, string>([
      [0x85, "invalid_client_id"],
      [0x86, "bad_credentials"],
      [0x87, "not_authorized"],
      [0x8a, "banned"],
      [0x8c, "authentication_incompatible"],
    ]).get(reasonCode);
    if (terminal) return { category: terminal, terminal: true };
    return { category: `mqtt_reason_${reasonCode}`, terminal: false };
  }
  const code = getSafeMqttErrorReason(error);
  const categories: Record<string, string> = {
    ENETUNREACH: "network_unreachable",
    EHOSTUNREACH: "host_unreachable",
    ECONNREFUSED: "connection_refused",
    ECONNRESET: "connection_reset",
    ETIMEDOUT: "connection_timeout",
    ENOTFOUND: "dns_failure",
    EAI_AGAIN: "dns_temporary_failure",
  };
  return { category: categories[code] ?? "transport_failure", terminal: false };
}

function getNumericProperty(value: unknown, property: string): number | undefined {
  if (!value || typeof value !== "object" || !(property in value)) return undefined;
  const candidate = (value as Record<string, unknown>)[property];
  return typeof candidate === "number" && Number.isInteger(candidate) ? candidate : undefined;
}

class MqttReconnectEpisode {
  private category?: string;
  private startedAt = 0;
  private lastReportedAt = 0;
  private suppressed = 0;

  constructor(
    private readonly reportFailure: (message: string) => void,
    private readonly reportRecovery: (message: string) => void,
  ) {}

  failed(category: string, terminal = false, now = Date.now()): void {
    if (this.category !== category) {
      this.category = category;
      this.startedAt = now;
      this.lastReportedAt = now;
      this.suppressed = 0;
      this.reportFailure(terminal
        ? `MQTT transport stopped: ${category}; rotate or reenroll the device credential`
        : `MQTT transport unavailable: ${category}`);
      return;
    }
    if (now - this.lastReportedAt < RECONNECT_SUMMARY_INTERVAL_MS) {
      this.suppressed += 1;
      return;
    }
    this.reportFailure(`MQTT transport remains unavailable: ${category}; ${this.suppressed} repeated failures suppressed`);
    this.lastReportedAt = now;
    this.suppressed = 0;
  }

  recovered(now = Date.now()): void {
    if (!this.category) return;
    const durationSeconds = Math.max(0, Math.round((now - this.startedAt) / 1_000));
    this.reportRecovery(`MQTT transport recovered after ${durationSeconds}s; ${this.suppressed} repeated failures suppressed`);
    this.category = undefined;
    this.startedAt = 0;
    this.lastReportedAt = 0;
    this.suppressed = 0;
  }
}

function reconnectDelay(attempt: number, configuredInitial?: number): number {
  const initial = boundedReconnectDelay(configuredInitial ?? MINIMUM_RECONNECT_DELAY_MS);
  const exponential = Math.min(MAXIMUM_RECONNECT_DELAY_MS, initial * 2 ** Math.max(0, attempt - 1));
  const jitterRange = Math.floor(exponential * 0.2);
  const jitter = randomInt(-jitterRange, jitterRange + 1);
  return boundedReconnectDelay(exponential + jitter);
}

function boundedReconnectDelay(value: number): number {
  return Math.max(MINIMUM_RECONNECT_DELAY_MS, Math.min(MAXIMUM_RECONNECT_DELAY_MS, Math.round(value)));
}

function helloMessage(payload: LocalAgentHelloPayload): ConnectedDeviceControlMessage {
  const { protocol: _protocol, ...hello } = payload;
  return {
    type: "hello",
    messageId: randomUUID(),
    sentAt: new Date().toISOString(),
    protocol: {
      version: 1,
      features: payload.protocol.features.filter((feature): feature is import("@gaia-framework/connected-device-protocol").ConnectedDeviceProtocolFeature =>
        feature === "device_event_ack"
          || feature === "command_deduplication"
          || feature === "command_cancellation_ack"
          || feature === "artifact_transfer_v1"
          || feature === "realtime_media_v1"),
    },
    payload: toJsonObject(hello),
  };
}

function offlinePresenceMessage(sessionId: string): ConnectedDeviceControlMessage {
  return {
    type: "presence",
    messageId: randomUUID(),
    sentAt: new Date().toISOString(),
    payload: { state: "offline", sessionId },
  };
}

function waitForConnect(client: MqttClient, timeoutMs: number, authorizationGraceDeadline?: number): Promise<void> {
  if (client.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const effectiveTimeoutMs = authorizationGraceDeadline
      ? Math.max(timeoutMs, authorizationGraceDeadline - Date.now() + timeoutMs)
      : timeoutMs;
    const timeout = setTimeout(() => finish(new Error("MQTT connection timed out")), effectiveTimeoutMs);
    const onConnect = () => finish();
    const onError = (error: Error) => {
      const failure = classifyMqttFailure(error);
      if (failure.category === "not_authorized"
        && authorizationGraceDeadline
        && Date.now() < authorizationGraceDeadline) {
        return;
      }
      finish(error);
    };
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      client.off("connect", onConnect);
      client.off("error", onError);
      if (error) reject(error); else resolve();
    };
    client.once("connect", onConnect);
    // Event Grid client resources are eventually consistent. Keep observing
    // failures throughout the bounded provisioning window so a later terminal
    // failure is not hidden after the first transient authorization response.
    client.on("error", onError);
  });
}

function subscribe(client: MqttClient, topics: string[]): Promise<void> {
  const subscriptions = Object.fromEntries(topics.map(topic => [topic, { qos: 1 as const }]));
  return new Promise((resolve, reject) => client.subscribe(subscriptions, error => error ? reject(error) : resolve()));
}

function publish(
  client: MqttClient,
  topic: string,
  payload: Uint8Array,
  qos: 0 | 1,
  expirySeconds?: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!client.connected) return Promise.resolve(false);
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("MQTT publication canceled"));
  const bytes = Buffer.from(payload);
  return new Promise((resolve, reject) => {
    let settled = false;
    let messageId: number | undefined;
    const finish = (error?: unknown, value = false) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      client.off("packetsend", onPacketSend);
      if (error) reject(asError(error)); else resolve(value);
    };
    const onPacketSend = (packet: Packet) => {
      if (packet.cmd !== "publish" || packet.topic !== topic || packet.messageId === undefined) return;
      if (Buffer.compare(Buffer.from(packet.payload), bytes) === 0) messageId = packet.messageId;
    };
    const onAbort = () => {
      if (messageId !== undefined && typeof client.removeOutgoingMessage === "function") {
        try {
          client.removeOutgoingMessage(messageId);
        } catch {
          // The publication is already terminal from GAIA's perspective.
        }
      }
      finish(signal?.reason ?? new Error("MQTT publication canceled"));
    };
    client.on("packetsend", onPacketSend);
    signal?.addEventListener("abort", onAbort, { once: true });
    client.publish(topic, bytes, {
      qos,
      retain: false,
      properties: expirySeconds ? { messageExpiryInterval: expirySeconds } : undefined,
    }, error => finish(error, !error));
  });
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error("MQTT publication failed");
}

function endClient(client: MqttClient): Promise<void> {
  return new Promise(resolve => client.end(false, {}, () => resolve()));
}

function validateMqttOptions(options: MqttDeviceTransportOptions): void {
  const url = new URL(options.brokerUrl);
  if (!new Set(["mqtt:", "mqtts:", "ws:", "wss:"]).has(url.protocol)) throw new Error("MQTT broker URL uses an unsupported protocol");
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("MQTT broker URL must not contain credentials, query parameters, or a fragment");
  }
  if (!options.clientId || !options.sessionId) throw new Error("MQTT client ID and session ID are required");
  resolveMqttAuthentication(options);
  if (options.rejectUnauthorized === false) throw new Error("Disabling MQTT certificate verification is not supported");
  if ((options.maximumPacketBytes ?? DEFAULT_MAXIMUM_PACKET_BYTES) < 4_096) throw new Error("MQTT maximum packet size is too small");
  if (options.helloRetryMs !== undefined && (!Number.isSafeInteger(options.helloRetryMs) || options.helloRetryMs < 50 || options.helloRetryMs > 30_000)) {
    throw new Error("MQTT hello retry interval must be from 50 to 30000 milliseconds");
  }
}

function resolveMqttAuthentication(options: MqttDeviceTransportOptions): {
  username: string;
  password?: string;
  certificatePem?: string;
  privateKeyPem?: string;
  provisionedAt?: string;
} {
  const authentication = options.authentication;
  if (!authentication) {
    if (!options.username || !options.password) throw new Error("MQTT username and password are required");
    return { username: options.username, password: options.password };
  }
  if (authentication.type === "username_password") {
    const username = authentication.username ?? options.username;
    const password = authentication.password ?? options.password;
    if (!username || !password) throw new Error("MQTT username and password are required");
    return { username, password };
  }
  if (!authentication.authenticationName
    || !authentication.certificatePem.includes("BEGIN CERTIFICATE")
    || !authentication.privateKeyPem.includes("BEGIN PRIVATE KEY")) {
    throw new Error("MQTT X.509 authentication is invalid");
  }
  const protocol = new URL(options.brokerUrl).protocol;
  if (protocol !== "mqtts:" && protocol !== "wss:") {
    throw new Error("MQTT X.509 authentication requires TLS");
  }
  return {
    username: authentication.authenticationName,
    certificatePem: authentication.certificatePem,
    privateKeyPem: authentication.privateKeyPem,
    provisionedAt: authentication.provisionedAt,
  };
}

function toJsonObject(value: unknown): JsonObject {
  const converted = toJsonValue(value);
  if (!isRecord(converted)) throw new Error("MQTT payload must be a JSON object");
  return converted as JsonObject;
}

function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("MQTT payload contains a nonfinite number");
    return value;
  }
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (value instanceof Date) return value.toISOString();
  if (isRecord(value)) {
    const result: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) result[key] = toJsonValue(item);
    }
    return result as JsonObject;
  }
  throw new Error("MQTT payload contains a non-JSON value");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
