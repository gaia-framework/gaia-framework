import {
  createDeviceRuntimeCli,
  type DeviceRuntimeDevelopmentStartOptions,
  type DeviceRuntimeStartOptions,
} from "@gaia-framework/local-agent/device-runtime-cli";
import { readCustomRuntimeConfig } from "./config.js";
import {
  CUSTOM_DEVICE_KIND,
  CUSTOM_DEVICE_LABEL,
  CUSTOM_DEVICE_NAME,
  CUSTOM_DEVICE_RUNTIME,
  startCustomDeviceRuntime,
} from "./customDeviceRuntime.js";

await createDeviceRuntimeCli({
  commandName: "custom-device-action-starter",
  runtimes: {
    [CUSTOM_DEVICE_RUNTIME]: {
      displayName: "Custom Device",
      defaultDeviceKind: CUSTOM_DEVICE_KIND,
      defaultDeviceName: CUSTOM_DEVICE_NAME,
      defaultLabel: CUSTOM_DEVICE_LABEL,
      start: async (options: DeviceRuntimeStartOptions) => startCustomDeviceRuntime({
        backendApiUrl: options.backendApiUrl,
        backendWsUrl: options.backendWsUrl,
        deviceKey: options.deviceKey,
        deviceId: options.deviceId,
        rootDir: options.rootDir,
        onDeviceRegistered: options.onDeviceRegistered,
      }),
      startWithDevelopmentAuth: async (options: DeviceRuntimeDevelopmentStartOptions) => {
        const config = readCustomRuntimeConfig({
          ...process.env,
          GAIA_BACKEND_API_URL: options.backendApiUrl,
          GAIA_BACKEND_WS_URL: options.backendWsUrl,
          GAIA_API_ACCESS_KEY: options.apiAccessKey,
          GAIA_RUNTIME_ROOT: options.rootDir,
        });
        return startCustomDeviceRuntime(config);
      },
    },
  },
});
