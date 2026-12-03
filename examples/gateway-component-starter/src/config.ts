export interface GatewayRuntimeConfig {
  backendApiUrl: string;
  backendWsUrl?: string;
  apiAccessKey?: string;
  deviceKey?: string;
  deviceId?: string;
  rootDir?: string;
  serialPort: string;
  baudRate: number;
  commandTimeoutMs: number;
  connectTimeoutMs: number;
  required: boolean;
  reconnectEnabled: boolean;
  reconnectIntervalMs: number;
  healthCheckIntervalMs: number;
}

export function readGatewayRuntimeConfig(env: NodeJS.ProcessEnv = process.env): GatewayRuntimeConfig {
  return {
    backendApiUrl: readRequiredEnv(env, "GAIA_BACKEND_API_URL"),
    backendWsUrl: readOptionalEnv(env, "GAIA_BACKEND_WS_URL"),
    apiAccessKey: readOptionalEnv(env, "GAIA_API_ACCESS_KEY"),
    deviceKey: readOptionalEnv(env, "GAIA_DEVICE_KEY"),
    deviceId: readOptionalEnv(env, "GAIA_DEVICE_ID"),
    rootDir: readOptionalEnv(env, "GAIA_RUNTIME_ROOT"),
    serialPort: readRequiredEnv(env, "GAIA_GATEWAY_ARDUINO_SERIAL_PORT"),
    baudRate: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_SERIAL_BAUD", 115_200),
    commandTimeoutMs: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_COMMAND_TIMEOUT_MS", 5_000),
    connectTimeoutMs: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_CONNECT_TIMEOUT_MS", 5_000),
    required: readBooleanEnv(env, "GAIA_GATEWAY_ARDUINO_REQUIRED", false),
    reconnectEnabled: readBooleanEnv(env, "GAIA_GATEWAY_ARDUINO_RECONNECT_ENABLED", true),
    reconnectIntervalMs: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_RECONNECT_INTERVAL_MS", 5_000),
    healthCheckIntervalMs: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_HEALTH_CHECK_INTERVAL_MS", 5_000),
  };
}

export function readGatewaySerialConfig(env: NodeJS.ProcessEnv = process.env): Pick<GatewayRuntimeConfig,
  | "serialPort"
  | "baudRate"
  | "commandTimeoutMs"
  | "connectTimeoutMs"
  | "required"
  | "reconnectEnabled"
  | "reconnectIntervalMs"
  | "healthCheckIntervalMs"
> {
  return {
    serialPort: readRequiredEnv(env, "GAIA_GATEWAY_ARDUINO_SERIAL_PORT"),
    baudRate: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_SERIAL_BAUD", 115_200),
    commandTimeoutMs: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_COMMAND_TIMEOUT_MS", 5_000),
    connectTimeoutMs: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_CONNECT_TIMEOUT_MS", 5_000),
    required: readBooleanEnv(env, "GAIA_GATEWAY_ARDUINO_REQUIRED", false),
    reconnectEnabled: readBooleanEnv(env, "GAIA_GATEWAY_ARDUINO_RECONNECT_ENABLED", true),
    reconnectIntervalMs: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_RECONNECT_INTERVAL_MS", 5_000),
    healthCheckIntervalMs: readPositiveIntegerEnv(env, "GAIA_GATEWAY_ARDUINO_HEALTH_CHECK_INTERVAL_MS", 5_000),
  };
}

function readRequiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function readOptionalEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value || undefined;
}

function readPositiveIntegerEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

function readBooleanEnv(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) {
    return fallback;
  }
  if (["1", "true", "yes", "on"].includes(raw)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(raw)) {
    return false;
  }
  throw new Error(`${name} must be true or false.`);
}
