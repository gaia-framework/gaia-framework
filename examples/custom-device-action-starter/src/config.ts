export interface CustomRuntimeConfig {
  backendApiUrl: string;
  backendWsUrl?: string;
  apiAccessKey?: string;
  deviceKey?: string;
  deviceId?: string;
  rootDir?: string;
}

export function readCustomRuntimeConfig(env: NodeJS.ProcessEnv = process.env): CustomRuntimeConfig {
  return {
    backendApiUrl: readRequiredEnv(env, "GAIA_BACKEND_API_URL"),
    backendWsUrl: readOptionalEnv(env, "GAIA_BACKEND_WS_URL"),
    apiAccessKey: readOptionalEnv(env, "GAIA_API_ACCESS_KEY"),
    deviceKey: readOptionalEnv(env, "GAIA_DEVICE_KEY"),
    deviceId: readOptionalEnv(env, "GAIA_DEVICE_ID"),
    rootDir: readOptionalEnv(env, "GAIA_RUNTIME_ROOT"),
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
