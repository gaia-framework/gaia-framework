export interface SerialArduinoRuntimeConfig {
  backendApiUrl: string;
  backendWsUrl?: string;
  apiAccessKey?: string;
  deviceKey?: string;
  deviceId?: string;
  rootDir?: string;
  serialPort: string;
  baudRate: number;
}

export function readSerialArduinoRuntimeConfig(env: NodeJS.ProcessEnv = process.env): SerialArduinoRuntimeConfig {
  return {
    backendApiUrl: readRequiredEnv(env, "GAIA_BACKEND_API_URL"),
    backendWsUrl: readOptionalEnv(env, "GAIA_BACKEND_WS_URL"),
    apiAccessKey: readOptionalEnv(env, "GAIA_API_ACCESS_KEY"),
    deviceKey: readOptionalEnv(env, "GAIA_DEVICE_KEY"),
    deviceId: readOptionalEnv(env, "GAIA_DEVICE_ID"),
    rootDir: readOptionalEnv(env, "GAIA_RUNTIME_ROOT"),
    serialPort: readRequiredEnv(env, "GAIA_ARDUINO_SERIAL_PORT"),
    baudRate: readPositiveIntegerEnv(env, "GAIA_ARDUINO_SERIAL_BAUD", 115_200),
  };
}

export function readSerialPortConfig(env: NodeJS.ProcessEnv = process.env): Pick<SerialArduinoRuntimeConfig, "serialPort" | "baudRate"> {
  return {
    serialPort: readRequiredEnv(env, "GAIA_ARDUINO_SERIAL_PORT"),
    baudRate: readPositiveIntegerEnv(env, "GAIA_ARDUINO_SERIAL_BAUD", 115_200),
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
