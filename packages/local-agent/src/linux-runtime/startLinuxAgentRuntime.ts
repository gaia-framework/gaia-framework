import path from "node:path";
import { createLocalAgentSession } from "../sessions/createLocalAgentSession.js";
import { startLocalAgentService } from "../service/LocalAgentService.js";
import {
  getDeviceRuntimeConfigDir,
  type DeviceRuntimeCredential,
} from "../device-runtime-cli/credentialStore.js";
import type {
  DeviceRuntimeDefinition,
  DeviceRuntimeServiceHandle,
} from "../device-runtime-cli/createDeviceRuntimeCli.js";
import { validateLinuxExecutionIdentity } from "./identity.js";
import { acquireLinuxAgentProcessLease } from "./lease.js";
import { loadLinuxAgentPolicy, validateLinuxAgentInstance } from "./policy.js";
import type { LinuxAgentPolicy } from "./types.js";

export interface StartLinuxAgentRuntimeOptions {
  backendApiUrl: string;
  backendWsUrl?: string;
  apiAccessKey?: string;
  deviceKey?: string;
  deviceId?: string;
  deviceName?: string;
  label?: string;
  instance?: string;
  configPath?: string;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  credential?: DeviceRuntimeCredential;
  transport?: DeviceRuntimeCredential["transport"];
  onDeviceRegistered?: (deviceId: string) => void | Promise<void>;
}

export async function startLinuxAgentRuntime(
  options: StartLinuxAgentRuntimeOptions,
): Promise<DeviceRuntimeServiceHandle> {
  const instance = validateLinuxAgentInstance(options.instance ?? "default");
  const { policy } = loadLinuxAgentPolicy({
    instance,
    configPath: options.configPath,
    env: options.env,
  });
  const identity = validateLinuxExecutionIdentity(policy);
  assertCredentialBinding(options.credential, instance, policy);
  const transport = options.transport ?? options.credential?.transport ?? "local_agent_websocket";
  const runtimeStateDirectory = getLinuxRuntimeStateDirectory(
    options.configDir ?? options.env?.GAIA_DEVICE_RUNTIME_CONFIG_DIR ?? getDeviceRuntimeConfigDir(),
    instance,
  );

  const lease = acquireLinuxAgentProcessLease({
    instance,
    configDir: options.configDir ?? options.env?.GAIA_DEVICE_RUNTIME_CONFIG_DIR ?? getDeviceRuntimeConfigDir(),
  });

  try {
    const service = await startLocalAgentService({
      backendApiUrl: options.backendApiUrl,
      backendWsUrl: options.backendWsUrl,
      apiAccessKey: options.apiAccessKey,
      deviceKey: options.deviceKey,
      deviceId: options.deviceId,
      deviceName: options.deviceName ?? `Linux computer agent (${instance})`,
      deviceKind: "linux_agent",
      identityMode: "standalone",
      transport,
      physicalLink: transport === "mqtt" ? "mqtt" : "websocket",
      mqtt: transport === "mqtt" && options.credential?.mqtt
        ? { ...options.credential.mqtt, deviceId: options.deviceId ?? options.credential.deviceId }
        : undefined,
      commandJournal: transport === "mqtt"
        ? { storageDirectory: path.join(runtimeStateDirectory, "commands") }
        : undefined,
      artifactDelivery: {
        storageDirectory: path.join(runtimeStateDirectory, "artifacts"),
      },
      rootDir: policy.workingDirectory,
      allowedRoots: [...policy.allowedRoots],
      workingDirectory: policy.workingDirectory,
      permissions: policy.permissions,
      shell: policy.shell,
      displayBackend: policy.display?.backend ?? "auto",
      runtimeMetadata: {
        name: "linux",
        instance,
        ...(policy.profile ? { profile: policy.profile } : {}),
        executionIdentity: policy.executionIdentity,
        effectiveUserClass: identity.effectiveUserClass,
      },
      reconnect: { enabled: true },
      onDeviceRegistered: options.onDeviceRegistered,
      createSession: async () => {
        const session = await createLocalAgentSession({
          backendApiUrl: options.backendApiUrl,
          apiAccessKey: options.apiAccessKey,
          deviceKey: options.deviceKey,
          label: options.label ?? `Linux computer agent ${instance}`,
        });
        return { sessionId: session.sessionId };
      },
    });

    return {
      stop() {
        service.stop();
        lease.release();
      },
    };
  } catch (error) {
    lease.release();
    throw error;
  }
}

export const linuxRuntimeDefinition: DeviceRuntimeDefinition = {
  displayName: "Linux computer agent",
  defaultDeviceKind: "linux_agent",
  defaultDeviceName: "Linux computer agent",
  defaultLabel: "Linux computer agent device runtime",
  supportedTransports: ["local_agent_websocket", "mqtt"],
  resolveCredentialBinding: async ({ instance, configPath, env }) => ({
    executionIdentity: loadLinuxAgentPolicy({ instance, configPath, env }).policy.executionIdentity,
  }),
  validate: async ({ instance, configPath, env }) => {
    const { policy } = loadLinuxAgentPolicy({ instance, configPath, env });
    validateLinuxExecutionIdentity(policy);
  },
  start: async options => startLinuxAgentRuntime({
    backendApiUrl: options.backendApiUrl,
    backendWsUrl: options.backendWsUrl,
    deviceKey: options.deviceKey,
    deviceId: options.deviceId,
    deviceName: options.deviceName,
    label: options.label,
    instance: options.instance,
    configPath: options.configPath,
    configDir: options.configDir,
    env: options.env,
    credential: options.credential,
    transport: options.transport,
    onDeviceRegistered: options.onDeviceRegistered,
  }),
  startWithDevelopmentAuth: async options => startLinuxAgentRuntime({
    backendApiUrl: options.backendApiUrl,
    backendWsUrl: options.backendWsUrl,
    apiAccessKey: options.apiAccessKey,
    deviceName: options.deviceName,
    label: options.label,
    instance: options.instance,
    configPath: options.configPath,
    configDir: options.configDir,
    env: options.env,
  }),
};

function assertCredentialBinding(
  credential: DeviceRuntimeCredential | undefined,
  instance: string,
  policy: LinuxAgentPolicy,
): void {
  if (!credential) return;
  if (credential.runtime !== "linux" || credential.instance !== instance) {
    throw new Error("Linux agent credential is bound to a different runtime instance");
  }
  if (credential.executionIdentity !== policy.executionIdentity) {
    throw new Error(`Linux agent credential is not bound to ${policy.executionIdentity}`);
  }
  if (!path.isAbsolute(policy.workingDirectory)) {
    throw new Error("Linux agent working directory must be absolute");
  }
}

function getLinuxRuntimeStateDirectory(configDir: string, instance: string): string {
  return path.join(configDir, "linux", `${instance}.state`);
}
