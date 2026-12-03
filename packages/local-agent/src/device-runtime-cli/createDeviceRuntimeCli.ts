import { redeemConnectedDeviceEnrollment, rotateConnectedDeviceCredential } from "../sessions/connectedDeviceEnrollment.js";
import { createMqttCertificateIdentity, createMqttCertificateProof } from "../transport/mqttCertificateIdentity.js";
import { readDeviceRuntimeCredential, writeDeviceRuntimeCredential, type DeviceRuntimeCredential } from "./credentialStore.js";

export interface DeviceRuntimeServiceHandle {
  stop(): void;
}

export interface DeviceRuntimeStartOptions {
  runtime: string;
  instance: string;
  configPath?: string;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  backendApiUrl: string;
  backendWsUrl?: string;
  deviceKey: string;
  deviceId: string;
  deviceName: string;
  label: string;
  rootDir?: string;
  credential: DeviceRuntimeCredential;
  transport: DeviceRuntimeCredential["transport"];
  onDeviceRegistered: (deviceId: string) => void | Promise<void>;
}

export interface DeviceRuntimeDevelopmentStartOptions {
  runtime: string;
  instance: string;
  configPath?: string;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  backendApiUrl: string;
  backendWsUrl?: string;
  apiAccessKey: string;
  deviceName: string;
  label: string;
  rootDir?: string;
}

export interface DeviceRuntimeValidationOptions {
  runtime: string;
  instance: string;
  configPath?: string;
  env: NodeJS.ProcessEnv;
}

export interface DeviceRuntimeDefinition {
  displayName: string;
  defaultDeviceKind?: string;
  defaultDeviceName?: string;
  defaultLabel?: string;
  supportedTransports?: readonly DeviceRuntimeCredential["transport"][];
  resolveCredentialBinding?: (options: {
    runtime: string;
    instance: string;
    configPath?: string;
    env: NodeJS.ProcessEnv;
  }) => Promise<{ executionIdentity?: NonNullable<DeviceRuntimeCredential["executionIdentity"]> }>;
  validate?: (options: DeviceRuntimeValidationOptions) => Promise<void>;
  start(options: DeviceRuntimeStartOptions): Promise<DeviceRuntimeServiceHandle>;
  startWithDevelopmentAuth?: (
    options: DeviceRuntimeDevelopmentStartOptions,
    credentialError: unknown,
  ) => Promise<DeviceRuntimeServiceHandle>;
}

export interface CreateDeviceRuntimeCliOptions {
  commandName?: string;
  runtimes: Record<string, DeviceRuntimeDefinition>;
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  stdout?: Pick<NodeJS.WriteStream, "write">;
  stderr?: Pick<NodeJS.WriteStream, "write">;
}

type CommandName = "credentials" | "enroll" | "rotate" | "start" | "validate";

export async function createDeviceRuntimeCli(options: CreateDeviceRuntimeCliOptions): Promise<void> {
  const context = createCliContext(options);
  const command = context.argv[0] as CommandName | undefined;

  if (command === "enroll") {
    await enroll(context);
    return;
  }

  if (command === "start") {
    await start(context);
    return;
  }

  if (command === "rotate") {
    await rotate(context);
    return;
  }

  if (command === "validate") {
    await validate(context);
    return;
  }

  if (command === "credentials" && context.argv[1] === "import") {
    await importCredential(context);
    return;
  }

  printUsage(context);
  process.exitCode = 1;
}

interface CliContext {
  commandName: string;
  runtimes: Record<string, DeviceRuntimeDefinition>;
  argv: string[];
  env: NodeJS.ProcessEnv;
  stdout: Pick<NodeJS.WriteStream, "write">;
  stderr: Pick<NodeJS.WriteStream, "write">;
}

function createCliContext(options: CreateDeviceRuntimeCliOptions): CliContext {
  return {
    commandName: options.commandName ?? "gaia-device",
    runtimes: options.runtimes,
    argv: options.argv ?? process.argv.slice(2),
    env: options.env ?? process.env,
    stdout: options.stdout ?? process.stdout,
    stderr: options.stderr ?? process.stderr,
  };
}

async function validate(context: CliContext): Promise<void> {
  const { runtime, definition } = readRuntime(context);
  const instance = readInstance(context);
  const configPath = readArg(context, "--config");
  if (!definition.validate) {
    throw new Error(`${definition.displayName} does not provide runtime validation.`);
  }
  await definition.validate({ runtime, instance, configPath, env: context.env });
  writeLine(context.stdout, `Validated ${runtime}/${instance} device runtime.`);
}

async function enroll(context: CliContext): Promise<void> {
  const { runtime, definition } = readRuntime(context);
  const instance = readInstance(context);
  const configPath = readArg(context, "--config");
  const transport = readTransport(context, definition);
  const binding = await definition.resolveCredentialBinding?.({ runtime, instance, configPath, env: context.env });
  const code = readArg(context, "--code");
  const backendApiUrl = readArg(context, "--backend") ?? context.env.GAIA_BACKEND_API_URL ?? context.env.BACKEND_API_URL;
  if (!code || !backendApiUrl) {
    throw new Error("Enrollment requires --runtime, --code, and --backend.");
  }

  const deviceName = readArg(context, "--device-name")
    ?? context.env.LOCAL_AGENT_DEVICE_NAME
    ?? definition.defaultDeviceName
    ?? `${definition.displayName} device runtime`;

  const mqttIdentity = transport === "mqtt"
    ? await createMqttCertificateIdentity(readCertificateValidityDays(context.env))
    : undefined;

  const result = await redeemConnectedDeviceEnrollment({
    backendApiUrl,
    code,
    deviceName,
    deviceKind: definition.defaultDeviceKind ?? runtime,
    platform: process.platform,
    client: { kind: `${runtime}-device-runtime`, version: "1.0.0" },
    mqttCertificateProof: mqttIdentity
      ? createMqttCertificateProof("enrollment", code, mqttIdentity)
      : undefined,
  });

  const mqtt = bindLocalMqttIdentity(result.mqtt, mqttIdentity);

  const credentialPath = writeDeviceRuntimeCredential({
    backendApiUrl,
    deviceId: result.deviceId,
    keyPrefix: result.keyPrefix,
    deviceKey: result.deviceKey,
    runtime,
    instance,
    transport,
    mqtt,
    ...binding,
  }, context.env.GAIA_DEVICE_RUNTIME_CONFIG_DIR ?? context.env.GAIA_ACTUATOR_CONFIG_DIR);

  writeLine(context.stdout, `Enrolled ${runtime}/${instance} device runtime.`);
  writeLine(context.stdout, `Device ID: ${result.deviceId}`);
  writeLine(context.stdout, `Key prefix: ${result.keyPrefix}`);
  writeLine(context.stdout, `Credential file: ${credentialPath}`);
}

async function start(context: CliContext): Promise<void> {
  const { runtime, definition } = readRuntime(context);
  const instance = readInstance(context);
  const configPath = readArg(context, "--config");
  readTransport(context, definition);
  const requestedTransport = readArg(context, "--transport");
  const backendWsUrl = readArg(context, "--backend-ws") ?? context.env.GAIA_BACKEND_WS_URL ?? context.env.BACKEND_WS_URL;
  const rootDir = readArg(context, "--root-dir") ?? context.env.LOCAL_AGENT_ROOT_DIR;
  const configDir = context.env.GAIA_DEVICE_RUNTIME_CONFIG_DIR ?? context.env.GAIA_ACTUATOR_CONFIG_DIR;

  let service: DeviceRuntimeServiceHandle;
  let credential: DeviceRuntimeCredential | undefined;
  try {
    credential = readDeviceRuntimeCredential(runtime, configDir, instance);
  } catch (credentialError) {
    const fallbackAccessKey = context.env.LOCAL_AGENT_API_ACCESS_TOKEN ?? context.env.API_KEY;
    const backendApiUrl = readArg(context, "--backend") ?? context.env.GAIA_BACKEND_API_URL ?? context.env.BACKEND_API_URL;
    if (!definition.startWithDevelopmentAuth || !fallbackAccessKey || !backendApiUrl) {
      throw credentialError;
    }

    writeLine(context.stderr, `No enrolled device credential found; starting ${runtime}/${instance} device runtime with development auth fallback.`);
    service = await definition.startWithDevelopmentAuth({
      runtime,
      instance,
      configPath,
      configDir,
      env: context.env,
      backendApiUrl,
      backendWsUrl,
      apiAccessKey: fallbackAccessKey,
      deviceName: readArg(context, "--device-name")
        ?? context.env.LOCAL_AGENT_DEVICE_NAME
        ?? definition.defaultDeviceName
        ?? `${definition.displayName} device runtime`,
      label: context.env.LOCAL_AGENT_LABEL ?? definition.defaultLabel ?? `${definition.displayName} device runtime`,
      rootDir,
    }, credentialError);
  }

  if (credential) {
    if (requestedTransport && credential.transport !== requestedTransport) {
      throw new Error(`Credential for ${runtime}/${instance} is bound to ${credential.transport}, not ${requestedTransport}`);
    }
    assertSupportedTransport(definition, credential.transport);
    const binding = await definition.resolveCredentialBinding?.({ runtime, instance, configPath, env: context.env });
    if (binding?.executionIdentity && credential.executionIdentity !== binding.executionIdentity) {
      throw new Error(`Credential for ${runtime}/${instance} is bound to ${credential.executionIdentity ?? "an unclassified identity"}, not ${binding.executionIdentity}`);
    }
    service = await definition.start({
      runtime,
      instance,
      configPath,
      configDir,
      env: context.env,
      backendApiUrl: credential.backendApiUrl,
      backendWsUrl,
      deviceKey: credential.deviceKey,
      deviceId: credential.deviceId,
      deviceName: readArg(context, "--device-name")
        ?? context.env.LOCAL_AGENT_DEVICE_NAME
        ?? definition.defaultDeviceName
        ?? `${definition.displayName} device runtime`,
      label: context.env.LOCAL_AGENT_LABEL ?? definition.defaultLabel ?? `${definition.displayName} device runtime`,
      rootDir,
      credential,
      transport: credential.transport,
      onDeviceRegistered: async (deviceId) => {
        if (deviceId !== credential.deviceId) {
          writeDeviceRuntimeCredential({ ...credential, deviceId }, configDir);
        }
      },
    });
  }

  const stop = () => {
    service.stop();
    process.exit(0);
  };

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

async function rotate(context: CliContext): Promise<void> {
  const { runtime } = readRuntime(context);
  const instance = readInstance(context);
  const configDir = context.env.GAIA_DEVICE_RUNTIME_CONFIG_DIR ?? context.env.GAIA_ACTUATOR_CONFIG_DIR;
  const credential = readDeviceRuntimeCredential(runtime, configDir, instance);
  const mqttIdentity = credential.transport === "mqtt"
    ? await createMqttCertificateIdentity(readCertificateValidityDays(context.env))
    : undefined;
  const result = await rotateConnectedDeviceCredential({
    backendApiUrl: credential.backendApiUrl,
    deviceKey: credential.deviceKey,
    mqttCertificateProof: mqttIdentity
      ? createMqttCertificateProof("rotation", credential.deviceId, mqttIdentity)
      : undefined,
  });
  const mqtt = bindLocalMqttIdentity(result.mqtt, mqttIdentity);
  const credentialPath = writeDeviceRuntimeCredential({
    ...credential,
    deviceId: result.deviceId,
    keyPrefix: result.keyPrefix,
    deviceKey: result.deviceKey,
    mqtt,
  }, configDir);

  writeLine(context.stdout, `Rotated ${runtime}/${instance} device credential.`);
  writeLine(context.stdout, `Device ID: ${result.deviceId}`);
  writeLine(context.stdout, `Key prefix: ${result.keyPrefix}`);
  writeLine(context.stdout, `Credential file: ${credentialPath}`);
}

async function importCredential(context: CliContext): Promise<void> {
  const { runtime, definition } = readRuntime(context);
  const instance = readInstance(context);
  const configPath = readArg(context, "--config");
  const binding = await definition.resolveCredentialBinding?.({ runtime, instance, configPath, env: context.env });
  const backendApiUrl = readArg(context, "--backend") ?? context.env.GAIA_BACKEND_API_URL ?? context.env.BACKEND_API_URL;
  const deviceId = readArg(context, "--device-id");
  const deviceKey = readArg(context, "--device-key") ?? context.env.GAIA_DEVICE_KEY;
  if (!backendApiUrl || !deviceId || !deviceKey) {
    throw new Error("Credential import requires --runtime, --backend, --device-id, and GAIA_DEVICE_KEY or --device-key.");
  }

  const keyPrefix = extractDeviceKeyPrefix(deviceKey);
  if (!keyPrefix) {
    throw new Error("Device key must use the gdk_<prefix>_<secret> format.");
  }

  const credentialPath = writeDeviceRuntimeCredential({
    backendApiUrl,
    deviceId,
    keyPrefix,
    deviceKey,
    runtime,
    instance,
    transport: "local_agent_websocket",
    ...binding,
  }, context.env.GAIA_DEVICE_RUNTIME_CONFIG_DIR ?? context.env.GAIA_ACTUATOR_CONFIG_DIR);

  writeLine(context.stdout, `Imported ${runtime}/${instance} device credential.`);
  writeLine(context.stdout, `Device ID: ${deviceId}`);
  writeLine(context.stdout, `Key prefix: ${keyPrefix}`);
  writeLine(context.stdout, `Credential file: ${credentialPath}`);
}

function readTransport(context: CliContext, definition: DeviceRuntimeDefinition): DeviceRuntimeCredential["transport"] {
  const value = readArg(context, "--transport") ?? "local_agent_websocket";
  if (value !== "local_agent_websocket" && value !== "mqtt") {
    throw new Error("--transport must be local_agent_websocket or mqtt");
  }
  assertSupportedTransport(definition, value);
  return value;
}

function assertSupportedTransport(
  definition: DeviceRuntimeDefinition,
  transport: DeviceRuntimeCredential["transport"],
): void {
  const supported = definition.supportedTransports ?? ["local_agent_websocket"];
  if (!supported.includes(transport)) {
    throw new Error(`${definition.displayName} does not support the ${transport} transport.`);
  }
}

function readRuntime(context: CliContext): { runtime: string; definition: DeviceRuntimeDefinition } {
  const runtime = readArg(context, "--runtime");
  const supported = Object.keys(context.runtimes).sort();
  if (!runtime) {
    throw new Error(`Missing --runtime. Supported runtime${supported.length === 1 ? "" : "s"}: ${supported.join(", ")}.`);
  }

  const definition = context.runtimes[runtime];
  if (!definition) {
    throw new Error(`Unsupported runtime: ${runtime}. Supported runtime${supported.length === 1 ? "" : "s"}: ${supported.join(", ")}.`);
  }

  return { runtime, definition };
}

function readArg(context: CliContext, name: string): string | undefined {
  const index = context.argv.indexOf(name);
  if (index === -1) return undefined;
  return context.argv[index + 1];
}

function readInstance(context: CliContext): string {
  const instance = readArg(context, "--instance") ?? "default";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(instance)) {
    throw new Error("--instance must be a filename-safe identifier between 1 and 64 characters");
  }
  return instance;
}

function printUsage(context: CliContext): void {
  const runtimes = Object.keys(context.runtimes).sort();
  const runtime = runtimes[0] ?? "<runtime>";
  writeLine(context.stdout, [
    "Usage:",
    `  ${context.commandName} enroll --runtime ${runtime} --instance default --code ABCD-2345 --backend https://example.com/api/v1`,
    `  ${context.commandName} start --runtime ${runtime} --instance default [--config /path/to/policy.json]`,
    `  ${context.commandName} validate --runtime ${runtime} --instance default [--config /path/to/policy.json]`,
    `  ${context.commandName} rotate --runtime ${runtime} --instance default`,
    `  GAIA_DEVICE_KEY=gdk_xxxx_secret ${context.commandName} credentials import --runtime ${runtime} --instance default --backend https://example.com/api/v1 --device-id <device-id>`,
    `Supported runtime${runtimes.length === 1 ? "" : "s"}: ${runtimes.join(", ") || "none"}`,
  ].join("\n"));
}

function extractDeviceKeyPrefix(deviceKey: string): string | undefined {
  const parts = deviceKey.trim().split("_");
  if (parts.length < 3 || parts[0] !== "gdk" || !parts[1]) return undefined;
  return `${parts[0]}_${parts[1]}`;
}

function writeLine(stream: Pick<NodeJS.WriteStream, "write">, value: string): void {
  stream.write(`${value}\n`);
}

function bindLocalMqttIdentity(
  mqtt: import("../sessions/connectedDeviceEnrollment.js").DeviceRuntimeMqttEnrollmentCredential | undefined,
  identity: Awaited<ReturnType<typeof createMqttCertificateIdentity>> | undefined,
): import("../sessions/connectedDeviceEnrollment.js").DeviceRuntimeMqttCredential | undefined {
  if (!mqtt) return undefined;
  if (mqtt.provider !== "azure_event_grid") return mqtt;
  if (!identity || identity.thumbprintSha256 !== mqtt.authentication.thumbprintSha256) {
    throw new Error("Azure Event Grid MQTT credential response does not match the locally generated certificate");
  }
  return {
    ...mqtt,
    authentication: {
      ...mqtt.authentication,
      certificatePem: identity.certificatePem,
      privateKeyPem: identity.privateKeyPem,
    },
  };
}

function readCertificateValidityDays(env: NodeJS.ProcessEnv): number {
  const raw = env.GAIA_MQTT_CERTIFICATE_VALIDITY_DAYS;
  if (!raw) return 90;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 365) {
    throw new Error("GAIA_MQTT_CERTIFICATE_VALIDITY_DAYS must be an integer from 1 to 365");
  }
  return value;
}
