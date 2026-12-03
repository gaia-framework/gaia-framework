import { startSerialHostBridgeRuntime } from "@gaia-framework/device-runtime-core";
import { NodeSerialTransport } from "@gaia-framework/device-runtime-core/node-serial";
import type { LocalAgentService } from "@gaia-framework/local-agent";
import type { SerialArduinoRuntimeConfig } from "./config.js";

export const SERIAL_ARDUINO_RUNTIME = "serial-arduino";
export const SERIAL_ARDUINO_DEVICE_KIND = "arduino_serial_controller";
export const SERIAL_ARDUINO_DEVICE_NAME = "Demo Arduino Controller";
export const SERIAL_ARDUINO_LABEL = "Demo Arduino Controller device runtime";

export interface StartDemoSerialArduinoRuntimeOptions extends SerialArduinoRuntimeConfig {
  onDeviceRegistered?: (deviceId: string) => void | Promise<void>;
}

export async function startDemoSerialArduinoRuntime(
  options: StartDemoSerialArduinoRuntimeOptions,
): Promise<LocalAgentService> {
  console.info(`Starting ${SERIAL_ARDUINO_LABEL}.`);
  console.info(`Backend API: ${options.backendApiUrl}`);
  console.info(`Serial port: ${options.serialPort} @ ${options.baudRate}`);

  return startSerialHostBridgeRuntime({
    backendApiUrl: options.backendApiUrl,
    backendWsUrl: options.backendWsUrl,
    apiAccessKey: options.apiAccessKey,
    deviceKey: options.deviceKey,
    deviceId: options.deviceId,
    rootDir: options.rootDir,
    serialPort: options.serialPort,
    baudRate: options.baudRate,
    deviceKind: SERIAL_ARDUINO_DEVICE_KIND,
    deviceName: SERIAL_ARDUINO_DEVICE_NAME,
    label: SERIAL_ARDUINO_LABEL,
    createTransport: (serialPort: string, baudRate: number) => new NodeSerialTransport({ path: serialPort, baudRate }),
    onDeviceRegistered: options.onDeviceRegistered,
    logPrefix: "Connected device starter",
  });
}
