import {
  createDeviceRuntimeCli,
  type DeviceRuntimeDevelopmentStartOptions,
  type DeviceRuntimeStartOptions,
} from "@gaia-framework/local-agent/device-runtime-cli";
import {
  readSerialArduinoRuntimeConfig,
  readSerialPortConfig,
} from "./config.js";
import {
  SERIAL_ARDUINO_DEVICE_KIND,
  SERIAL_ARDUINO_DEVICE_NAME,
  SERIAL_ARDUINO_LABEL,
  SERIAL_ARDUINO_RUNTIME,
  startDemoSerialArduinoRuntime,
} from "./serialArduinoRuntime.js";

await createDeviceRuntimeCli({
  commandName: "connected-device-starter",
  runtimes: {
    [SERIAL_ARDUINO_RUNTIME]: {
      displayName: "Serial Arduino",
      defaultDeviceKind: SERIAL_ARDUINO_DEVICE_KIND,
      defaultDeviceName: SERIAL_ARDUINO_DEVICE_NAME,
      defaultLabel: SERIAL_ARDUINO_LABEL,
      start: async (options: DeviceRuntimeStartOptions) => {
        const { serialPort, baudRate } = readSerialPortConfig();
        return startDemoSerialArduinoRuntime({
          backendApiUrl: options.backendApiUrl,
          backendWsUrl: options.backendWsUrl,
          deviceKey: options.deviceKey,
          deviceId: options.deviceId,
          rootDir: options.rootDir,
          serialPort,
          baudRate,
          onDeviceRegistered: options.onDeviceRegistered,
        });
      },
      startWithDevelopmentAuth: async (options: DeviceRuntimeDevelopmentStartOptions) => {
        const config = readSerialArduinoRuntimeConfig({
          ...process.env,
          GAIA_BACKEND_API_URL: options.backendApiUrl,
          GAIA_BACKEND_WS_URL: options.backendWsUrl,
          GAIA_API_ACCESS_KEY: options.apiAccessKey,
          GAIA_RUNTIME_ROOT: options.rootDir,
        });
        return startDemoSerialArduinoRuntime(config);
      },
    },
  },
});
