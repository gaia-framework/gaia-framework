import { ActionExecutorCore } from "@gaia-framework/action-executor-core";
import type { DeviceActionDescriptor } from "@gaia-framework/action-executor-core";
import {
  createLocalAgentSession,
  startLocalAgentService,
} from "@gaia-framework/local-agent";
import type {
  DeviceEventDescriptor,
  LocalAgentLifecycleEvent,
  LocalAgentService,
} from "@gaia-framework/local-agent";
import { ArduinoSerialClient } from "../arduino-serial/ArduinoSerialClient.js";
import type { ArduinoSerialTransport } from "../arduino-serial/ArduinoSerialTransport.js";

export interface StartSerialHostBridgeRuntimeOptions {
  backendApiUrl: string;
  backendWsUrl?: string;
  apiAccessKey?: string;
  deviceKey?: string;
  deviceId?: string;
  deviceName?: string;
  deviceKind: string;
  label?: string;
  rootDir?: string;
  serialPort?: string;
  baudRate?: number;
  commandTimeoutMs?: number;
  connectTimeoutMs?: number;
  transport?: ArduinoSerialTransport;
  createSerialClient?: () => ArduinoSerialClient;
  createTransport?: (serialPort: string, baudRate: number) => ArduinoSerialTransport;
  core?: ActionExecutorCore;
  onDeviceRegistered?: (deviceId: string) => void | Promise<void>;
  logPrefix?: string;
  startService?: typeof startLocalAgentService;
  createSession?: typeof createLocalAgentSession;
}

export async function startSerialHostBridgeRuntime(
  options: StartSerialHostBridgeRuntimeOptions,
): Promise<LocalAgentService> {
  const logPrefix = options.logPrefix ?? "Serial host bridge runtime";
  const serialClient = createSerialClientFromOptions(options);
  let service: LocalAgentService | undefined;
  let startupCompleted = false;
  let stoppedByPermanentFailure = false;

  try {
    const hello = await serialClient.connect();
    const core = options.core ?? new ActionExecutorCore();
    registerSerialBridgeActions(core, serialClient, hello.actions);

    serialClient.onDeviceEvent(event => {
      const emitted = service?.emitDeviceEvent(event) ?? false;
      if (!emitted) {
        console.warn(`${logPrefix} dropped event while disconnected: ${event.event}`);
      }
    });

    const startService = options.startService ?? startLocalAgentService;
    service = await startService({
      backendApiUrl: options.backendApiUrl,
      backendWsUrl: options.backendWsUrl,
      apiAccessKey: options.apiAccessKey,
      deviceKey: options.deviceKey,
      deviceId: options.deviceId,
      rootDir: options.rootDir ?? process.cwd(),
      deviceName: options.deviceName ?? hello.name ?? options.deviceKind,
      deviceKind: options.deviceKind,
      identityMode: "bridged",
      transport: "usb_serial_bridge",
      physicalLink: "usb-serial",
      gatewayDeviceId: null,
      core,
      supportedActions: hello.actions.map(action => action.action),
      actionDescriptors: hello.actions,
      supportedEvents: hello.events?.map(event => event.event),
      eventDescriptors: hello.events as DeviceEventDescriptor[] | undefined,
      reconnect: { enabled: true },
      onDeviceRegistered: options.onDeviceRegistered,
      createSession: async () => {
        const createSession = options.createSession ?? createLocalAgentSession;
        const session = await createSession({
          backendApiUrl: options.backendApiUrl,
          apiAccessKey: options.apiAccessKey,
          deviceKey: options.deviceKey,
          label: options.label ?? `${options.deviceName ?? options.deviceKind} device runtime`,
        });
        return { sessionId: session.sessionId };
      },
      onLifecycleEvent: (event) => {
        if (event.severity === "warn" || event.severity === "error" || event.state === "registered") {
          console.info(`${logPrefix} lifecycle: ${event.state}/${event.reason} ${event.message}`);
        }
        if (isPermanentRuntimeFailure(event)) {
          stoppedByPermanentFailure = true;
          console.warn(`${logPrefix} stopped: ${event.message}`);
          service?.stop();
          void serialClient.dispose();
        }
      },
    });

    startupCompleted = true;
    console.info(`${logPrefix} connected to ${hello.device}${hello.firmwareVersion ? ` firmware ${hello.firmwareVersion}` : ""}.`);
    return {
      emitDeviceEvent: event => service?.emitDeviceEvent(event) ?? false,
      emitDeviceEventTracked: event => {
        if (!service) throw new Error("Local-agent service is unavailable");
        return service.emitDeviceEventTracked(event);
      },
      artifacts: service.artifacts,
      refreshCapabilities: snapshot => service?.refreshCapabilities(snapshot) ?? false,
      stop() {
        service?.stop();
        void serialClient.dispose();
      },
    };
  } finally {
    if (!startupCompleted && !stoppedByPermanentFailure) {
      await serialClient.dispose().catch(error => {
        console.warn(`${logPrefix} serial cleanup failed after startup error: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  }
}

export function registerSerialBridgeActions(
  core: ActionExecutorCore,
  serialClient: ArduinoSerialClient,
  descriptors: DeviceActionDescriptor[],
): void {
  for (const descriptor of descriptors) {
    core.registerAction(descriptor.action, async (payload, context) => {
      const result = await serialClient.sendCommand(descriptor.action, payload);
      context.sendResp({
        id: context.messageId,
        action: context.action,
        success: true,
        payload: result,
      });
    }, {
      capability: descriptor.capability,
      capabilityLabel: descriptor.capabilityLabel,
      label: descriptor.label,
      kind: descriptor.kind,
      parameters: descriptor.parameters,
    });
  }
}

function createSerialClientFromOptions(options: StartSerialHostBridgeRuntimeOptions): ArduinoSerialClient {
  if (options.createSerialClient) {
    return options.createSerialClient();
  }
  if (options.transport) {
    return new ArduinoSerialClient({
      transport: options.transport,
      commandTimeoutMs: options.commandTimeoutMs,
      connectTimeoutMs: options.connectTimeoutMs,
    });
  }

  const serialPort = options.serialPort?.trim();
  if (!serialPort || !options.createTransport) {
    throw new Error("Serial host bridge runtime requires a serial transport, a serial client factory, or serialPort with createTransport.");
  }

  return new ArduinoSerialClient({
    transport: options.createTransport(serialPort, options.baudRate ?? 115_200),
    commandTimeoutMs: options.commandTimeoutMs,
    connectTimeoutMs: options.connectTimeoutMs,
  });
}

function isPermanentRuntimeFailure(event: LocalAgentLifecycleEvent): boolean {
  if (event.state !== "error") {
    return false;
  }

  return event.reason === "auth_failed"
    || event.reason === "device_revoked"
    || event.reason === "permission_denied"
    || event.reason === "session_expired"
    || event.reason === "session_verification_failed";
}
