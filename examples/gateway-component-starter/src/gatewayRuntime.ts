import { ActionExecutorCore, type DeviceActionDescriptor } from "@gaia-framework/action-executor-core";
import {
  ArduinoSerialClient,
  GatewayComponentManager,
  type GatewayComponentActionMapping,
  type GatewayComponentClient,
} from "@gaia-framework/device-runtime-core";
import { NodeSerialTransport } from "@gaia-framework/device-runtime-core/node-serial";
import {
  createLocalAgentSession,
  startLocalAgentService,
  type LocalAgentService,
} from "@gaia-framework/local-agent";
import type { GatewayRuntimeConfig } from "./config.js";

export const GATEWAY_RUNTIME = "gateway";
export const GATEWAY_DEVICE_KIND = "demo_gateway_controller";
export const GATEWAY_DEVICE_NAME = "Demo Gateway Controller";
export const GATEWAY_LABEL = "Demo Gateway Controller device runtime";

export interface StartDemoGatewayRuntimeOptions extends GatewayRuntimeConfig {
  onDeviceRegistered?: (deviceId: string) => void | Promise<void>;
}

export async function startDemoGatewayRuntime(
  options: StartDemoGatewayRuntimeOptions,
): Promise<LocalAgentService> {
  console.info(`Starting ${GATEWAY_LABEL}.`);
  console.info(`Backend API: ${options.backendApiUrl}`);
  console.info(`Arduino component port: ${options.serialPort} @ ${options.baudRate}`);

  const manager = createArduinoGatewayComponentManager(options);
  await manager.initialize();

  const core = new ActionExecutorCore();
  registerGatewayActions(core, manager);

  let service: LocalAgentService | undefined;
  manager.onDeviceEvent(event => {
    if (!service?.emitDeviceEvent(event)) {
      console.warn(`Demo gateway dropped component event while disconnected: ${event.event}`);
    }
  });
  manager.onComponentStatusEvent(event => {
    if (!service?.emitDeviceEvent(event)) {
      console.warn(`Demo gateway dropped component status event while disconnected.`);
    }
  });
  manager.onCapabilitySnapshot(snapshot => {
    service?.refreshCapabilities(snapshot);
  });

  service = await startLocalAgentService({
    backendApiUrl: options.backendApiUrl,
    backendWsUrl: options.backendWsUrl,
    apiAccessKey: options.apiAccessKey,
    deviceKey: options.deviceKey,
    deviceId: options.deviceId,
    rootDir: options.rootDir ?? process.cwd(),
    deviceName: GATEWAY_DEVICE_NAME,
    deviceKind: GATEWAY_DEVICE_KIND,
    identityMode: "standalone",
    transport: "local_agent_websocket",
    physicalLink: "websocket",
    core,
    supportedActions: manager.getSupportedActions(),
    actionDescriptors: manager.getActionDescriptors(),
    actionAvailability: manager.getActionAvailability(),
    supportedEvents: manager.getSupportedEvents(),
    eventDescriptors: manager.getEventDescriptors(),
    components: manager.getComponents(),
    reconnect: { enabled: true },
    onDeviceRegistered: options.onDeviceRegistered,
    createSession: async () => {
      const session = await createLocalAgentSession({
        backendApiUrl: options.backendApiUrl,
        apiAccessKey: options.apiAccessKey,
        deviceKey: options.deviceKey,
        label: GATEWAY_LABEL,
      });
      return { sessionId: session.sessionId };
    },
    onLifecycleEvent: event => {
      if (event.severity === "warn" || event.severity === "error" || event.state === "registered") {
        console.info(`Demo gateway lifecycle: ${event.state}/${event.reason} ${event.message}`);
      }
    },
  });

  manager.startHealthMonitor();

  const runningService = service;
  return {
    emitDeviceEvent: event => runningService.emitDeviceEvent(event),
    emitDeviceEventTracked: event => runningService.emitDeviceEventTracked(event),
    artifacts: runningService.artifacts,
    refreshCapabilities: snapshot => runningService.refreshCapabilities(snapshot),
    stop() {
      runningService.stop();
      manager.dispose().catch(error => {
        console.warn("Demo gateway component cleanup failed.", error instanceof Error ? error.name : "UnknownError");
      });
    },
  };
}

function createArduinoGatewayComponentManager(options: GatewayRuntimeConfig): GatewayComponentManager {
  return new GatewayComponentManager({
    component: {
      id: "demo-arduino-usb-0",
      type: "arduino",
      label: "Demo Arduino USB",
      role: "io-coprocessor",
      connection: "usb-serial",
    },
    createClient: () => createArduinoComponentClient(options),
    mapAction: mapArduinoAction,
    healthAction: "arduino_ping",
    healthPayload: {},
    healthCheckIntervalMs: options.healthCheckIntervalMs,
    reconnectEnabled: options.reconnectEnabled,
    reconnectIntervalMs: options.reconnectIntervalMs,
    required: options.required,
    logPrefix: "Demo Arduino component",
  });
}

function createArduinoComponentClient(options: GatewayRuntimeConfig): GatewayComponentClient {
  const serialClient = new ArduinoSerialClient({
    transport: new NodeSerialTransport({ path: options.serialPort, baudRate: options.baudRate }),
    commandTimeoutMs: options.commandTimeoutMs,
    connectTimeoutMs: options.connectTimeoutMs,
  });
  return {
    connect: () => serialClient.connect(),
    sendCommand: (action, payload) => serialClient.sendCommand(action, payload),
    onDeviceEvent: listener => serialClient.onDeviceEvent(listener),
    dispose: () => serialClient.dispose(),
  };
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
        label: "Ping Arduino component",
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
      },
    };
  }
  return undefined;
}

function registerGatewayActions(core: ActionExecutorCore, manager: GatewayComponentManager): void {
  core.registerAction("arduino_ping", async (payload, context) => {
    const result = await manager.invokeAction("arduino_ping", payload);
    context.sendResp({
      id: context.messageId,
      action: context.action,
      success: true,
      payload: result,
    });
  }, {
    capability: "arduino",
    capabilityLabel: "Arduino",
    label: "Ping Arduino component",
    kind: "sensor",
  });

  core.registerAction("arduino_led_set_state", async (payload, context) => {
    const result = await manager.invokeAction("arduino_led_set_state", payload);
    context.sendResp({
      id: context.messageId,
      action: context.action,
      success: true,
      payload: result,
    });
  }, {
    capability: "arduino",
    capabilityLabel: "Arduino",
    label: "Set Arduino built-in LED",
    kind: "actuator",
    parameters: [{
      name: "on",
      label: "On",
      type: "boolean",
      required: true,
      description: "Turn the Arduino built-in LED on or off.",
    }],
  });
}
