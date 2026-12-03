import type { DeviceActionDescriptor } from "@gaia-framework/action-executor-core";
import type {
  ConnectedDeviceActionAvailability,
  ConnectedDeviceComponent,
  DeviceEventDescriptor,
  DeviceEventInput,
  LocalAgentCapabilitySnapshot,
} from "@gaia-framework/local-agent";

export interface GatewayComponentClientHello {
  actions?: DeviceActionDescriptor[];
  events?: DeviceEventDescriptor[];
}

export interface GatewayComponentClient {
  connect(): Promise<GatewayComponentClientHello>;
  sendCommand(action: string, payload: unknown): Promise<unknown>;
  onDeviceEvent(listener: (event: DeviceEventInput) => void): void;
  dispose(): Promise<void>;
}

export interface GatewayComponentActionMapping {
  firmwareAction: string;
  descriptor: DeviceActionDescriptor;
}

export interface GatewayComponentDefinition {
  id: string;
  type: string;
  label: string;
  role: string;
  connection: string;
}

export interface GatewayComponentManagerOptions {
  component: GatewayComponentDefinition;
  createClient: () => GatewayComponentClient;
  mapAction: (action: DeviceActionDescriptor) => GatewayComponentActionMapping | undefined;
  healthAction?: string;
  healthPayload?: unknown;
  healthCheckIntervalMs?: number;
  reconnectEnabled?: boolean;
  reconnectIntervalMs?: number;
  required?: boolean;
  logPrefix?: string;
}

export class GatewayComponentManager {
  private readonly component: GatewayComponentDefinition;
  private readonly createClient: () => GatewayComponentClient;
  private readonly mapAction: (action: DeviceActionDescriptor) => GatewayComponentActionMapping | undefined;
  private readonly healthAction?: string;
  private readonly healthPayload: unknown;
  private readonly healthCheckIntervalMs: number;
  private readonly reconnectEnabled: boolean;
  private readonly reconnectIntervalMs: number;
  private readonly required: boolean;
  private readonly logPrefix: string;
  private client?: GatewayComponentClient;
  private actionMappings: GatewayComponentActionMapping[] = [];
  private eventDescriptors: DeviceEventDescriptor[] = [];
  private componentStatus: "online" | "degraded" | "offline" | "unknown" = "offline";
  private componentStatusReason?: string;
  private lastComponentSeenAt = new Date().toISOString();
  private readonly componentListeners: Array<(event: DeviceEventInput) => void> = [];
  private readonly deviceEventListeners: Array<(event: DeviceEventInput) => void> = [];
  private readonly capabilityListeners: Array<(snapshot: LocalAgentCapabilitySnapshot) => void> = [];
  private healthCheckTimer?: ReturnType<typeof setInterval>;
  private healthCheckInFlight = false;
  private connectInFlight = false;
  private disposed = false;

  constructor(options: GatewayComponentManagerOptions) {
    this.component = options.component;
    this.createClient = options.createClient;
    this.mapAction = options.mapAction;
    this.healthAction = options.healthAction;
    this.healthPayload = options.healthPayload ?? {};
    this.healthCheckIntervalMs = options.healthCheckIntervalMs ?? 5_000;
    this.reconnectEnabled = options.reconnectEnabled ?? true;
    this.reconnectIntervalMs = options.reconnectIntervalMs ?? this.healthCheckIntervalMs;
    this.required = options.required ?? false;
    this.logPrefix = options.logPrefix ?? `${options.component.label} component`;
  }

  async initialize(): Promise<void> {
    try {
      await this.connectOnce("startup");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.markUnavailable(message);
      if (this.required) {
        throw error;
      }
      console.warn(`${this.logPrefix} unavailable at startup: ${message}`);
    }
  }

  isRequired(): boolean {
    return this.required;
  }

  markUnavailable(reason?: string): void {
    void this.closeCurrentClient();
    if (this.emitComponentStatus("offline", reason)) {
      this.emitCapabilitySnapshot();
    }
  }

  getActionDescriptors(): DeviceActionDescriptor[] {
    return this.actionMappings.map(mapping => mapping.descriptor);
  }

  getSupportedActions(): string[] {
    return this.actionMappings.map(mapping => mapping.descriptor.action);
  }

  getActionAvailability(): ConnectedDeviceActionAvailability[] {
    const updatedAt = new Date().toISOString();
    return this.actionMappings.map(mapping => ({
      action: mapping.descriptor.action,
      status: this.componentStatus === "online" ? "available" : this.componentStatus === "degraded" ? "degraded" : "unavailable",
      componentId: this.component.id,
      ...(this.componentStatusReason ? { reason: this.componentStatusReason } : {}),
      updatedAt,
    }));
  }

  getEventDescriptors(): DeviceEventDescriptor[] {
    return this.eventDescriptors;
  }

  getSupportedEvents(): string[] {
    return this.eventDescriptors.map(descriptor => descriptor.event);
  }

  getComponents(): ConnectedDeviceComponent[] {
    return [{
      ...this.component,
      status: this.componentStatus,
      lastSeenAt: this.lastComponentSeenAt,
      ...(this.componentStatusReason ? { details: { reason: this.componentStatusReason } } : {}),
    }];
  }

  getCapabilitySnapshot(): LocalAgentCapabilitySnapshot {
    return {
      supportedActions: this.getSupportedActions(),
      actionDescriptors: this.getActionDescriptors(),
      actionAvailability: this.getActionAvailability(),
      supportedEvents: this.getSupportedEvents(),
      eventDescriptors: this.getEventDescriptors(),
      components: this.getComponents(),
    };
  }

  onDeviceEvent(listener: (event: DeviceEventInput) => void): void {
    this.deviceEventListeners.push(listener);
  }

  onComponentStatusEvent(listener: (event: DeviceEventInput) => void): void {
    this.componentListeners.push(listener);
  }

  onCapabilitySnapshot(listener: (snapshot: LocalAgentCapabilitySnapshot) => void): void {
    this.capabilityListeners.push(listener);
  }

  startHealthMonitor(): void {
    if (this.healthCheckTimer || this.healthCheckIntervalMs <= 0) {
      return;
    }
    const intervalMs = this.reconnectEnabled
      ? Math.min(this.healthCheckIntervalMs, this.reconnectIntervalMs)
      : this.healthCheckIntervalMs;
    console.info(`${this.logPrefix} monitor started: intervalMs=${intervalMs}, reconnect=${this.reconnectEnabled}`);
    this.healthCheckTimer = setInterval(() => {
      void this.checkHealth().catch(error => {
        this.handleDisconnected(error instanceof Error ? error.message : String(error));
      });
    }, intervalMs);
  }

  async invokeAction(action: string, payload: unknown): Promise<unknown> {
    const mapping = this.actionMappings.find(candidate => candidate.descriptor.action === action);
    if (!mapping) {
      throw new Error(`Unsupported component action: ${action}`);
    }
    if (!this.client || this.componentStatus !== "online") {
      throw new Error(`${this.component.label} is offline: ${this.componentStatusReason ?? "not connected"}`);
    }
    try {
      return await this.client.sendCommand(mapping.firmwareAction, payload);
    } catch (error) {
      this.handleDisconnected(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = undefined;
    }
    if (this.componentStatus === "online" || this.componentStatus === "degraded") {
      if (this.emitComponentStatus("offline", "runtime stopped")) {
        this.emitCapabilitySnapshot();
      }
    }
    await this.closeCurrentClient();
    console.info(`${this.logPrefix} monitor stopped.`);
  }

  private async checkHealth(): Promise<void> {
    if (this.healthCheckInFlight || this.disposed) {
      return;
    }

    if (!this.client || this.componentStatus === "offline") {
      if (this.reconnectEnabled) {
        await this.connectOnce("monitor");
      }
      return;
    }

    if (!this.healthAction) {
      return;
    }

    this.healthCheckInFlight = true;
    try {
      await this.client.sendCommand(this.healthAction, this.healthPayload);
      if (this.componentStatus !== "online") {
        if (this.emitComponentStatus("online")) {
          this.emitCapabilitySnapshot();
        }
      }
    } catch (error) {
      this.handleDisconnected(error instanceof Error ? error.message : String(error));
    } finally {
      this.healthCheckInFlight = false;
    }
  }

  private async connectOnce(source: string): Promise<void> {
    if (this.connectInFlight || this.disposed || this.componentStatus === "online") {
      return;
    }

    this.connectInFlight = true;
    const client = this.createClient();
    console.info(`${this.logPrefix} connect attempt: source=${source}`);
    try {
      client.onDeviceEvent(event => this.emitDeviceEvent(event));
      const hello = await client.connect();
      const mappings = buildComponentActionMappings(hello.actions ?? [], this.mapAction);
      if (mappings.length === 0) {
        throw new Error(`${this.component.label} did not advertise any supported actions`);
      }
      await this.closeCurrentClient();
      this.client = client;
      this.actionMappings = mappings;
      this.eventDescriptors = hello.events ?? [];
      this.emitComponentStatus("online");
      this.emitCapabilitySnapshot();
      console.info(`${this.logPrefix} handshake accepted: actions=${mappings.length}, events=${this.eventDescriptors.length}`);
    } catch (error) {
      await client.dispose().catch(() => undefined);
      throw error;
    } finally {
      this.connectInFlight = false;
    }
  }

  private handleDisconnected(reason: string): void {
    const sanitized = reason.slice(0, 200);
    void this.closeCurrentClient();
    if (this.emitComponentStatus("offline", sanitized)) {
      this.emitCapabilitySnapshot();
    }
  }

  private async closeCurrentClient(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    if (client) {
      await client.dispose().catch(error => {
        console.warn(`${this.logPrefix} client cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  }

  private emitComponentStatus(status: "online" | "degraded" | "offline", reason?: string): boolean {
    const sanitizedReason = reason ? reason.slice(0, 200) : undefined;
    if (this.componentStatus === status && this.componentStatusReason === sanitizedReason) {
      return false;
    }

    const previousStatus = this.componentStatus;
    this.componentStatus = status;
    this.componentStatusReason = sanitizedReason;
    this.lastComponentSeenAt = new Date().toISOString();
    const message = previousStatus === status
      ? `${this.logPrefix} status reason updated: ${status}${sanitizedReason ? ` (${sanitizedReason})` : ""}`
      : `${this.logPrefix} status changed: ${previousStatus} -> ${status}${sanitizedReason ? ` (${sanitizedReason})` : ""}`;
    if (status === "online") {
      console.info(message);
    } else {
      console.warn(message);
    }
    const event: DeviceEventInput = {
      event: "device.component.status",
      payload: {
        componentId: this.component.id,
        status,
        label: this.component.label,
        details: sanitizedReason ? { reason: sanitizedReason } : undefined,
      },
      severity: status === "online" ? "info" : status === "degraded" ? "warn" : "info",
    };
    for (const listener of this.componentListeners) {
      try {
        listener(event);
      } catch (error) {
        console.warn(`${this.logPrefix} component status listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return true;
  }

  private emitDeviceEvent(event: DeviceEventInput): void {
    for (const listener of this.deviceEventListeners) {
      try {
        listener(event);
      } catch (error) {
        console.warn(`${this.logPrefix} event listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private emitCapabilitySnapshot(): void {
    const snapshot = this.getCapabilitySnapshot();
    for (const listener of this.capabilityListeners) {
      try {
        listener(snapshot);
      } catch (error) {
        console.warn(`${this.logPrefix} capability listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

function buildComponentActionMappings(
  actions: DeviceActionDescriptor[],
  mapAction: (action: DeviceActionDescriptor) => GatewayComponentActionMapping | undefined,
): GatewayComponentActionMapping[] {
  return actions
    .map(action => mapAction(action))
    .filter((mapping): mapping is GatewayComponentActionMapping => Boolean(mapping));
}
