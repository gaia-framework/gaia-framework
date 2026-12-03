import { ActionExecutorCore } from "@gaia-framework/action-executor-core";
import {
  createLocalAgentSession,
  startLocalAgentService,
  type LocalAgentService,
} from "@gaia-framework/local-agent";

export interface CustomDeviceRuntimeConfig {
  backendApiUrl: string;
  backendWsUrl?: string;
  apiAccessKey?: string;
  deviceKey?: string;
  deviceId?: string;
  rootDir?: string;
  onDeviceRegistered?: (deviceId: string) => void | Promise<void>;
}

export const CUSTOM_DEVICE_RUNTIME = "custom-device";
export const CUSTOM_DEVICE_KIND = "demo_custom_controller";
export const CUSTOM_DEVICE_NAME = "Demo Custom Controller";
export const CUSTOM_DEVICE_LABEL = "Demo Custom Controller device runtime";

export async function startCustomDeviceRuntime(options: CustomDeviceRuntimeConfig): Promise<LocalAgentService> {
  const core = new ActionExecutorCore();
  const state = {
    relayOn: false,
    temperatureC: 22.4,
    buttonPressCount: 0,
  };

  let service: LocalAgentService | undefined;

  core.registerAction("relay_set_state", async (payload, context) => {
    const input = parseObjectPayload(payload);
    const on = input.on;
    if (typeof on !== "boolean") {
      throw new Error("relay_set_state requires boolean payload field: on");
    }
    state.relayOn = on;
    context.sendResp({
      id: context.messageId,
      action: context.action,
      success: true,
      payload: { on: state.relayOn },
    });
  }, {
    capability: "relay",
    capabilityLabel: "Relay",
    label: "Set demo relay",
    kind: "actuator",
    parameters: [{
      name: "on",
      label: "On",
      type: "boolean",
      required: true,
      description: "Set the simulated relay on or off.",
    }],
  });

  core.registerAction("sensor_read_temperature", async (_payload, context) => {
    context.sendResp({
      id: context.messageId,
      action: context.action,
      success: true,
      payload: { temperatureC: state.temperatureC, source: "simulated" },
    });
  }, {
    capability: "temperature",
    capabilityLabel: "Temperature",
    label: "Read demo temperature",
    kind: "sensor",
  });

  core.registerAction("demo_emit_button_pressed", async (payload, context) => {
    const input = parseObjectPayload(payload);
    const button = typeof input.button === "string" && input.button.trim()
      ? input.button.trim().slice(0, 32)
      : "A";
    state.buttonPressCount += 1;
    service?.emitDeviceEvent({
      event: "button.pressed",
      payload: {
        button,
        count: state.buttonPressCount,
        source: "custom-device-action-starter",
      },
    });
    context.sendResp({
      id: context.messageId,
      action: context.action,
      success: true,
      payload: { emitted: true, button, count: state.buttonPressCount },
    });
  }, {
    capability: "button",
    capabilityLabel: "Button",
    label: "Emit button pressed",
    kind: "actuator",
    parameters: [{
      name: "button",
      label: "Button",
      type: "string",
      required: false,
      description: "Optional button label for the emitted event.",
      defaultValue: "A",
    }],
  });

  service = await startLocalAgentService({
    backendApiUrl: options.backendApiUrl,
    backendWsUrl: options.backendWsUrl,
    apiAccessKey: options.apiAccessKey,
    deviceKey: options.deviceKey,
    deviceId: options.deviceId,
    rootDir: options.rootDir ?? process.cwd(),
    deviceName: CUSTOM_DEVICE_NAME,
    deviceKind: CUSTOM_DEVICE_KIND,
    identityMode: "standalone",
    transport: "local_agent_websocket",
    physicalLink: "websocket",
    core,
    supportedEvents: ["button.pressed"],
    eventDescriptors: [{
      event: "button.pressed",
      capability: "button",
      capabilityLabel: "Button",
      label: "Button pressed",
    }],
    reconnect: { enabled: true },
    onDeviceRegistered: options.onDeviceRegistered,
    createSession: async () => {
      const session = await createLocalAgentSession({
        backendApiUrl: options.backendApiUrl,
        apiAccessKey: options.apiAccessKey,
        deviceKey: options.deviceKey,
        label: CUSTOM_DEVICE_LABEL,
      });
      return { sessionId: session.sessionId };
    },
    onLifecycleEvent: event => {
      if (event.severity === "warn" || event.severity === "error" || event.state === "registered") {
        console.info(`Custom device lifecycle: ${event.state}/${event.reason} ${event.message}`);
      }
    },
  });

  return service;
}

function parseObjectPayload(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {};
  }
  return payload as Record<string, unknown>;
}
