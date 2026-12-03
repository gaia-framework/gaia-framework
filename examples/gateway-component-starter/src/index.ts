import {
  createDeviceRuntimeCli,
  type DeviceRuntimeDevelopmentStartOptions,
  type DeviceRuntimeStartOptions,
} from "@gaia-framework/local-agent/device-runtime-cli";
import {
  readGatewayRuntimeConfig,
  readGatewaySerialConfig,
} from "./config.js";
import {
  GATEWAY_DEVICE_KIND,
  GATEWAY_DEVICE_NAME,
  GATEWAY_LABEL,
  GATEWAY_RUNTIME,
  startDemoGatewayRuntime,
} from "./gatewayRuntime.js";

await createDeviceRuntimeCli({
  commandName: "gateway-component-starter",
  runtimes: {
    [GATEWAY_RUNTIME]: {
      displayName: "Gateway",
      defaultDeviceKind: GATEWAY_DEVICE_KIND,
      defaultDeviceName: GATEWAY_DEVICE_NAME,
      defaultLabel: GATEWAY_LABEL,
      start: async (options: DeviceRuntimeStartOptions) => {
        const serial = readGatewaySerialConfig();
        return startDemoGatewayRuntime({
          backendApiUrl: options.backendApiUrl,
          backendWsUrl: options.backendWsUrl,
          deviceKey: options.deviceKey,
          deviceId: options.deviceId,
          rootDir: options.rootDir,
          onDeviceRegistered: options.onDeviceRegistered,
          ...serial,
        });
      },
      startWithDevelopmentAuth: async (options: DeviceRuntimeDevelopmentStartOptions) => {
        const config = readGatewayRuntimeConfig({
          ...process.env,
          GAIA_BACKEND_API_URL: options.backendApiUrl,
          GAIA_BACKEND_WS_URL: options.backendWsUrl,
          GAIA_API_ACCESS_KEY: options.apiAccessKey,
          GAIA_RUNTIME_ROOT: options.rootDir,
        });
        return startDemoGatewayRuntime(config);
      },
    },
  },
});
