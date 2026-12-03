import type { AccessToken, TokenCredential } from "@azure/core-auth";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import type { ConnectedDeviceMqttGateway } from "../../application/ports/services/ConnectedDeviceMqttGateway.js";
import type { ConnectedDeviceMqttGatewayService } from "../../application/services/ConnectedDeviceMqttGatewayService.js";
import { MqttConnectedDeviceGatewayHost } from "./MqttConnectedDeviceGatewayHost.js";

const EVENT_GRID_SCOPE = "https://eventgrid.azure.net/.default";
const TOKEN_REFRESH_SKEW_MS = 5 * 60_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

export interface AzureEventGridMqttGatewayOptions {
  brokerUrl: string;
  topicRoot: string;
  subscriptionGroup: string;
  clientId: string;
  keepAliveSeconds: number;
  sessionExpirySeconds: number;
  maximumPacketBytes: number;
  artifactChunkBytes: number;
  credential: TokenCredential;
  services: ConnectedDeviceMqttGatewayService;
  logger: LoggerService;
  metrics?: MetricsService;
  hostFactory?: (options: ConstructorParameters<typeof MqttConnectedDeviceGatewayHost>[0]) => ConnectedDeviceMqttGateway;
  now?: () => number;
}

export class AzureEventGridMqttGateway implements ConnectedDeviceMqttGateway {
  private host?: ConnectedDeviceMqttGateway;
  private reconnectTimer?: NodeJS.Timeout;
  private healthTimer?: NodeJS.Timeout;
  private connecting?: Promise<void>;
  private stopped = true;
  private reconnectDelayMs = RECONNECT_MIN_MS;
  private readinessState: Readonly<{ ready: boolean; reason?: string }> = {
    ready: false,
    reason: "stopped",
  };

  constructor(private readonly options: AzureEventGridMqttGatewayOptions) {}

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    await this.ensureConnected();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.readinessState = { ready: false, reason: "stopped" };
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.reconnectTimer = undefined;
    this.healthTimer = undefined;
    const host = this.takeHost();
    await host?.stop();
    await this.connecting;
    const lateHost = this.takeHost();
    if (lateHost && lateHost !== host) await lateHost.stop();
  }

  readiness(): Readonly<{ ready: boolean; reason?: string }> {
    return this.host?.readiness() ?? this.readinessState;
  }

  private ensureConnected(): Promise<void> {
    if (this.connecting) return this.connecting;
    this.connecting = this.connect().finally(() => { this.connecting = undefined; });
    return this.connecting;
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    let candidate: ConnectedDeviceMqttGateway | undefined;
    try {
      const token = await this.getToken();
      if (this.stopped) return;
      candidate = (this.options.hostFactory ?? (options => new MqttConnectedDeviceGatewayHost(options)))({
        brokerUrl: this.options.brokerUrl,
        topicRoot: this.options.topicRoot,
        subscriptionGroup: this.options.subscriptionGroup,
        clientId: this.options.clientId,
        keepAliveSeconds: this.options.keepAliveSeconds,
        sessionExpirySeconds: 0,
        maximumPacketBytes: Math.min(this.options.maximumPacketBytes, 524_288),
        artifactChunkBytes: this.options.artifactChunkBytes,
        reconnectPeriodMs: 0,
        // GAIA's command journal and acknowledged event/artifact protocols own
        // recovery. An offline broker session would remain in the shared group
        // and could consume uplinks that no live gateway can commit. Both clean
        // start and zero session expiry are required because gateway client IDs
        // are process-scoped.
        cleanStart: true,
        connectProperties: {
          authenticationMethod: "OAUTH2-JWT",
          authenticationData: Buffer.from(token.token, "utf8"),
        },
        services: this.options.services,
        logger: this.options.logger,
        metrics: this.options.metrics,
      });
      await candidate.start();
      if (this.stopped) {
        const stoppedCandidate = candidate;
        candidate = undefined;
        await stoppedCandidate.stop().catch(() => undefined);
        return;
      }
      const previous = this.host;
      await previous?.stop();
      if (this.stopped) {
        const stoppedCandidate = candidate;
        candidate = undefined;
        await stoppedCandidate.stop().catch(() => undefined);
        return;
      }
      this.host = candidate;
      candidate = undefined;
      this.readinessState = { ready: true };
      this.reconnectDelayMs = RECONNECT_MIN_MS;
      this.schedule(Math.max(1_000, token.expiresOnTimestamp - this.now() - TOKEN_REFRESH_SKEW_MS));
      this.startHealthMonitor();
      this.options.metrics?.incrementCounter("connected_device_mqtt_gateway_token_refresh_total", 1, { status: "connected" });
    } catch (error) {
      await candidate?.stop().catch(() => undefined);
      this.readinessState = { ready: false, reason: "event_grid_authentication_unavailable" };
      this.options.metrics?.incrementCounter("connected_device_mqtt_gateway_token_refresh_total", 1, { status: "failed" });
      this.options.logger.warn("[ConnectedDevices] Azure Event Grid MQTT gateway authentication failed", {
        category: "event_grid_gateway_authentication_failed",
        reason: classifyGatewayConnectionFailure(error),
      });
      this.schedule(this.reconnectDelayMs);
      this.reconnectDelayMs = Math.min(RECONNECT_MAX_MS, this.reconnectDelayMs * 2);
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.ensureConnected().catch(() => undefined);
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private startHealthMonitor(): void {
    if (this.healthTimer) return;
    this.healthTimer = setInterval(() => {
      if (this.stopped || this.connecting || this.host?.readiness().ready !== false) return;
      const disconnected = this.host;
      this.host = undefined;
      disconnected?.stop().catch(() => undefined);
      this.ensureConnected().catch(() => undefined);
    }, 2_000);
    this.healthTimer.unref?.();
  }

  private async getToken(): Promise<AccessToken> {
    const token = await this.options.credential.getToken(EVENT_GRID_SCOPE);
    if (!token?.token || !token.expiresOnTimestamp) {
      throw new Error("Azure Event Grid MQTT token is unavailable");
    }
    return token;
  }

  private takeHost(): ConnectedDeviceMqttGateway | undefined {
    const host = this.host;
    this.host = undefined;
    return host;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

function classifyGatewayConnectionFailure(error: unknown): string {
  const granted = readSubackReasonCodes(error);
  const reasonCode = granted?.find(code => code >= 0x80);
  if (reasonCode === undefined) {
    const name = error instanceof Error ? error.name : "UnknownError";
    return /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) ? name : "UnknownError";
  }

  switch (reasonCode) {
    case 0x87:
      return "mqtt_suback_not_authorized";
    case 0x8f:
      return "mqtt_suback_topic_filter_invalid";
    case 0x97:
      return "mqtt_suback_quota_exceeded";
    case 0x9e:
      return "mqtt_suback_shared_subscriptions_unsupported";
    default:
      return `mqtt_suback_0x${reasonCode.toString(16).padStart(2, "0")}`;
  }
}

function readSubackReasonCodes(error: unknown): readonly number[] | undefined {
  if (typeof error !== "object" || error === null || !("packet" in error)) return undefined;
  const packet = (error as { packet?: unknown }).packet;
  if (typeof packet !== "object" || packet === null || !("granted" in packet)) return undefined;
  const granted = (packet as { granted?: unknown }).granted;
  if (!Array.isArray(granted) || !granted.every(value => Number.isInteger(value))) return undefined;
  return granted as number[];
}
