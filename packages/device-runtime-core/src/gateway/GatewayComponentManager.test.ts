import assert from "node:assert/strict";
import test from "node:test";
import type { DeviceActionDescriptor } from "@gaia-framework/action-executor-core";
import type { DeviceEventInput, LocalAgentCapabilitySnapshot } from "@gaia-framework/local-agent";
import { GatewayComponentManager } from "./GatewayComponentManager.js";
import type { GatewayComponentActionMapping, GatewayComponentClient, GatewayComponentClientHello } from "./GatewayComponentManager.js";

test("GatewayComponentManager connects, maps actions, and emits availability snapshots", async () => {
  const snapshots: LocalAgentCapabilitySnapshot[] = [];
  const client = new FakeGatewayClient({
    actions: [
      { action: "arduino_ping", capability: "arduino", capabilityLabel: "Arduino", label: "Ping", kind: "sensor" },
      { action: "led_set_state", capability: "led", capabilityLabel: "LED", label: "Set LED", kind: "actuator" },
    ],
    events: [],
  });
  const manager = createManager(() => client);
  manager.onCapabilitySnapshot(snapshot => snapshots.push(snapshot));

  await manager.initialize();

  assert.equal(manager.getComponents()[0]?.status, "online");
  assert.deepEqual(manager.getSupportedActions(), ["arduino_ping", "arduino_led_set_state"]);
  assert.deepEqual(manager.getActionAvailability().map(item => item.status), ["available", "available"]);
  assert.equal(snapshots.length, 1);

  const result = await manager.invokeAction("arduino_led_set_state", { on: true });
  assert.deepEqual(result, { on: true });
  assert.deepEqual(client.commands.at(-1), { action: "led_set_state", payload: { on: true } });
});

test("GatewayComponentManager keeps runtime alive when optional component is absent", async () => {
  const snapshots: LocalAgentCapabilitySnapshot[] = [];
  const events: DeviceEventInput[] = [];
  const manager = createManager(() => new FailingGatewayClient("No such file or directory"));
  manager.onCapabilitySnapshot(snapshot => snapshots.push(snapshot));
  manager.onComponentStatusEvent(event => events.push(event));

  await manager.initialize();

  assert.equal(manager.getComponents()[0]?.status, "offline");
  assert.match(String(manager.getComponents()[0]?.details?.reason), /No such file or directory/);
  assert.equal(snapshots.length, 1);
  assert.equal(events.length, 1);
});

test("GatewayComponentManager suppresses unchanged offline refreshes", async () => {
  const snapshots: LocalAgentCapabilitySnapshot[] = [];
  const events: DeviceEventInput[] = [];
  const manager = createManager(() => new FailingGatewayClient("missing"));
  manager.onCapabilitySnapshot(snapshot => snapshots.push(snapshot));
  manager.onComponentStatusEvent(event => events.push(event));

  manager.markUnavailable("missing");
  manager.markUnavailable("missing");

  assert.equal(snapshots.length, 1);
  assert.equal(events.length, 1);
});

test("GatewayComponentManager marks component offline when action dispatch fails", async () => {
  const snapshots: LocalAgentCapabilitySnapshot[] = [];
  const client = new FakeGatewayClient({
    actions: [{ action: "led_set_state", capability: "led", capabilityLabel: "LED", label: "Set LED", kind: "actuator" }],
  }, new Error("serial disconnected"));
  const manager = createManager(() => client);
  manager.onCapabilitySnapshot(snapshot => snapshots.push(snapshot));
  await manager.initialize();

  await assert.rejects(() => manager.invokeAction("arduino_led_set_state", { on: true }), /serial disconnected/);

  assert.equal(manager.getComponents()[0]?.status, "offline");
  assert.equal(manager.getActionAvailability()[0]?.status, "unavailable");
  assert.equal(snapshots.length, 2);
});

function createManager(createClient: () => GatewayComponentClient): GatewayComponentManager {
  return new GatewayComponentManager({
    component: {
      id: "arduino-uno-usb-0",
      type: "arduino",
      label: "Arduino UNO USB",
      role: "io-coprocessor",
      connection: "usb-serial",
    },
    createClient,
    healthAction: "arduino_ping",
    healthCheckIntervalMs: 0,
    mapAction: mapArduinoAction,
  });
}

function mapArduinoAction(action: DeviceActionDescriptor): GatewayComponentActionMapping | undefined {
  if (action.action === "arduino_ping") {
    return {
      firmwareAction: action.action,
      descriptor: {
        ...action,
        action: "arduino_ping",
        capability: "arduino",
        capabilityLabel: "Arduino",
        label: action.label || "Ping Arduino",
        kind: "sensor",
      },
    };
  }
  if (action.action === "led_set_state") {
    return {
      firmwareAction: action.action,
      descriptor: {
        ...action,
        action: "arduino_led_set_state",
        capability: "arduino",
        capabilityLabel: "Arduino",
        label: "Set Arduino built-in LED",
        kind: "actuator",
      },
    };
  }
  return undefined;
}

class FakeGatewayClient implements GatewayComponentClient {
  readonly commands: Array<{ action: string; payload: unknown }> = [];
  private listener?: (event: DeviceEventInput) => void;

  constructor(
    private readonly hello: GatewayComponentClientHello,
    private readonly commandError?: Error,
  ) {}

  async connect(): Promise<GatewayComponentClientHello> {
    return this.hello;
  }

  async sendCommand(action: string, payload: unknown): Promise<unknown> {
    this.commands.push({ action, payload });
    if (this.commandError) {
      throw this.commandError;
    }
    return payload;
  }

  onDeviceEvent(listener: (event: DeviceEventInput) => void): void {
    this.listener = listener;
  }

  emitEvent(event: DeviceEventInput): void {
    this.listener?.(event);
  }

  async dispose(): Promise<void> {
    return undefined;
  }
}

class FailingGatewayClient implements GatewayComponentClient {
  constructor(private readonly message: string) {}

  async connect(): Promise<GatewayComponentClientHello> {
    throw new Error(this.message);
  }

  async sendCommand(): Promise<unknown> {
    throw new Error(this.message);
  }

  onDeviceEvent(): void {
    return undefined;
  }

  async dispose(): Promise<void> {
    return undefined;
  }
}
