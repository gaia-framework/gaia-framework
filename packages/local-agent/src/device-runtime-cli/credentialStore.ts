import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { DeviceRuntimeMqttCredential } from "../sessions/connectedDeviceEnrollment.js";

export interface DeviceRuntimeCredential {
  backendApiUrl: string;
  deviceId: string;
  keyPrefix: string;
  deviceKey: string;
  runtime: string;
  instance: string;
  transport: "local_agent_websocket" | "mqtt";
  mqtt?: DeviceRuntimeMqttCredential;
  executionIdentity?: "desktop_user" | "dedicated_user" | "privileged";
}

export function getDeviceRuntimeCredentialPath(
  runtime: string,
  configDir = getDeviceRuntimeConfigDir(),
  instance = "default",
): string {
  return path.join(configDir, validateDeviceRuntimeIdentifier(runtime, "runtime"), `${validateDeviceRuntimeIdentifier(instance, "instance")}.json`);
}

export function readDeviceRuntimeCredential(runtime: string, configDir?: string, instance = "default"): DeviceRuntimeCredential {
  migrateLegacyDefaultCredential(runtime, instance, configDir);
  const filePath = getDeviceRuntimeCredentialPath(runtime, configDir, instance);
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw) as Partial<DeviceRuntimeCredential>;

  if (
    !parsed.backendApiUrl
    || !parsed.deviceId
    || !parsed.keyPrefix
    || !parsed.deviceKey
    || !isValidTransportBinding(parsed)
    || parsed.runtime !== runtime
    || parsed.instance !== instance
  ) {
    throw new Error(`Stored GAIA device runtime credential for ${runtime}/${instance} is invalid. Re-enroll this device runtime instance.`);
  }

  return parsed as DeviceRuntimeCredential;
}

export function writeDeviceRuntimeCredential(credential: DeviceRuntimeCredential, configDir?: string): string {
  const filePath = getDeviceRuntimeCredentialPath(credential.runtime, configDir, credential.instance);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(filePath), 0o700);
  const temporaryPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(credential, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  fs.chmodSync(temporaryPath, 0o600);
  fs.renameSync(temporaryPath, filePath);
  fs.chmodSync(filePath, 0o600);
  return filePath;
}

export function validateDeviceRuntimeIdentifier(value: string, label = "identifier"): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value)) {
    throw new Error(`Device runtime ${label} must be a filename-safe identifier between 1 and 64 characters`);
  }
  return value;
}

function migrateLegacyDefaultCredential(runtime: string, instance: string, configDir?: string): void {
  if (instance !== "default") return;
  const baseDirectory = configDir ?? getDeviceRuntimeConfigDir();
  const legacyPath = path.join(baseDirectory, `${validateDeviceRuntimeIdentifier(runtime, "runtime")}.json`);
  const targetPath = getDeviceRuntimeCredentialPath(runtime, baseDirectory, instance);
  if (!fs.existsSync(legacyPath) || fs.existsSync(targetPath)) return;

  const parsed = JSON.parse(fs.readFileSync(legacyPath, "utf8")) as Partial<DeviceRuntimeCredential>;
  if (!parsed.backendApiUrl || !parsed.deviceId || !parsed.keyPrefix || !parsed.deviceKey || parsed.runtime !== runtime) {
    throw new Error(`Legacy GAIA device runtime credential for runtime ${runtime} is invalid. Re-enroll this device runtime.`);
  }
  writeDeviceRuntimeCredential({
    backendApiUrl: parsed.backendApiUrl,
    deviceId: parsed.deviceId,
    keyPrefix: parsed.keyPrefix,
    deviceKey: parsed.deviceKey,
    runtime,
    instance,
    transport: "local_agent_websocket",
  }, baseDirectory);
  fs.unlinkSync(legacyPath);
}

function isValidTransportBinding(credential: Partial<DeviceRuntimeCredential>): boolean {
  if (credential.transport === "local_agent_websocket") return credential.mqtt === undefined;
  if (credential.transport !== "mqtt") return false;
  const mqtt = credential.mqtt as unknown;
  if (
    !isRecord(mqtt)
    || mqtt.protocolVersion !== 5
    || !isNonEmptyString(mqtt.brokerUrl)
    || !isNonEmptyString(mqtt.clientId)
    || !isNonEmptyString(mqtt.topicRoot)
  ) return false;
  if (mqtt.provider === "azure_event_grid") {
    const authentication = mqtt.authentication;
    return isRecord(authentication)
      && authentication.type === "x509_thumbprint"
      && isNonEmptyString(authentication.authenticationName)
      && isNonEmptyString(authentication.certificatePem)
      && authentication.certificatePem.includes("BEGIN CERTIFICATE")
      && isNonEmptyString(authentication.privateKeyPem)
      && authentication.privateKeyPem.includes("BEGIN PRIVATE KEY")
      && typeof authentication.thumbprintSha256 === "string"
      && /^[0-9a-f]{64}$/.test(authentication.thumbprintSha256)
      && isValidDateString(authentication.expiresAt)
      && isValidDateString(authentication.provisionedAt);
  }
  return isNonEmptyString(mqtt.username) && isNonEmptyString(mqtt.password);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isValidDateString(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export function getDeviceRuntimeConfigDir(): string {
  return process.env.GAIA_DEVICE_RUNTIME_CONFIG_DIR
    ?? process.env.GAIA_ACTUATOR_CONFIG_DIR
    ?? path.join(os.homedir(), ".gaia", "device-runtimes");
}
