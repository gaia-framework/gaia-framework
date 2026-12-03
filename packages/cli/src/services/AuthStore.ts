import crypto from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CliAuthSession, CliProfileStore, resolveCliDirectory, createNativeOrSessionCredentialStore } from "@gaia-framework/cli-core";

export interface StoredCliCredentials {
  apiKey?: string;
  apiKeys?: Record<string, string>;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
}

const configDir = resolveCliDirectory('cli');
const credentialsPath = join(configDir, "credentials.json");
const oauthSessionsPath = join(configDir, "oauth-sessions.json");
const localAgentDevicePath = join(configDir, "local-agent-device.json");

interface StoredLocalAgentDevices {
  version?: number;
  deviceId?: unknown;
  devices?: Record<string, { deviceId?: unknown; updatedAt?: unknown }>;
}

export function readStoredCredentials(): StoredCliCredentials {
  if (!existsSync(credentialsPath)) {
    return {};
  }

  try {
    return JSON.parse(readFileSync(credentialsPath, "utf8")) as StoredCliCredentials;
  } catch {
    return {};
  }
}

export function writeStoredCredentials(credentials: StoredCliCredentials): void {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileSync(credentialsPath, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(credentialsPath, 0o600);
  } catch {
    // Windows does not support POSIX modes in the same way. The file still lives under the user's profile.
  }
}

export function clearStoredCredentials(): void {
  if (existsSync(credentialsPath)) {
    rmSync(credentialsPath, { force: true });
  }
}

export function readStoredLocalAgentDeviceId(identityKey?: string): string | undefined {
  if (!existsSync(localAgentDevicePath)) {
    return undefined;
  }

  try {
    const data = JSON.parse(readFileSync(localAgentDevicePath, "utf8")) as StoredLocalAgentDevices;
    if (identityKey) {
      const deviceId = data.devices?.[identityKey]?.deviceId;
      return typeof deviceId === "string" && deviceId.length > 0 ? deviceId : undefined;
    }

    return typeof data.deviceId === "string" && data.deviceId.length > 0 ? data.deviceId : undefined;
  } catch {
    return undefined;
  }
}

export function writeStoredLocalAgentDeviceId(deviceId: string, identityKey?: string): void {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const data = readStoredLocalAgentDevices();
  if (identityKey) {
    data.version = 2;
    data.devices = {
      ...(data.devices ?? {}),
      [identityKey]: {
        deviceId,
        updatedAt: new Date().toISOString(),
      },
    };
  } else {
    data.deviceId = deviceId;
  }

  writeFileSync(localAgentDevicePath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(localAgentDevicePath, 0o600);
  } catch {
    // Windows does not support POSIX modes in the same way. The file still lives under the user's profile.
  }
}

export function clearStoredLocalAgentDeviceId(identityKey?: string): void {
  if (identityKey && existsSync(localAgentDevicePath)) {
    const data = readStoredLocalAgentDevices();
    let changed = false;
    if (data.devices?.[identityKey]) {
      delete data.devices[identityKey];
      changed = true;
    }
    if (data.deviceId !== undefined) {
      delete data.deviceId;
      changed = true;
    }

    if (!changed) {
      return;
    }

    if (Object.keys(data.devices ?? {}).length === 0) {
      rmSync(localAgentDevicePath, { force: true });
      return;
    }

    writeFileSync(localAgentDevicePath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    try {
      chmodSync(localAgentDevicePath, 0o600);
    } catch {
      // Windows does not support POSIX modes in the same way. The file still lives under the user's profile.
    }
    return;
  }

  if (existsSync(localAgentDevicePath)) {
    rmSync(localAgentDevicePath, { force: true });
  }
}

export function getLocalAgentDeviceIdentityKey(accessTokenOrApiKey: string): string {
  const subject = decodeJwtSubject(accessTokenOrApiKey);
  if (subject) {
    return `user:${subject}`;
  }

  const fingerprint = crypto
    .createHash("sha256")
    .update(accessTokenOrApiKey)
    .digest("base64url")
    .slice(0, 32);
  return `credential:${fingerprint}`;
}

function readStoredLocalAgentDevices(): StoredLocalAgentDevices {
  if (!existsSync(localAgentDevicePath)) {
    return { version: 2, devices: {} };
  }

  try {
    const parsed = JSON.parse(readFileSync(localAgentDevicePath, "utf8")) as StoredLocalAgentDevices;
    return {
      version: parsed.version ?? 1,
      deviceId: parsed.deviceId,
      devices: parsed.devices ?? {},
    };
  } catch {
    return { version: 2, devices: {} };
  }
}

function decodeJwtSubject(token: string): string | undefined {
  const [, payload] = token.split(".");
  if (!payload) {
    return undefined;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub?: unknown; userId?: unknown };
    if (typeof decoded.sub === "string" && decoded.sub.length > 0) return decoded.sub;
    if (typeof decoded.userId === "string" && decoded.userId.length > 0) return decoded.userId;
  } catch {
    return undefined;
  }

  return undefined;
}

export async function getConfiguredApiKey(profileName?: string): Promise<string | undefined> {
  if (process.env.API_KEY) return process.env.API_KEY;
  const profile = await new CliProfileStore('cli').resolve(profileName);
  const credentials = readStoredCredentials();
  return credentials.apiKeys?.[profile.name]
    ?? (profile.name === 'default' ? credentials.apiKey : undefined);
}

export async function getCliAuthToken(profileName?: string): Promise<string> {
  const explicitApiKey = await getConfiguredApiKey(profileName);
  if (explicitApiKey) {
    return explicitApiKey;
  }

  await migrateLegacyOAuthSession(profileName);
  return (await createUserAuthSession(profileName)).getAccessToken();
}

export async function loginWithApiKey(apiKey: string, profileName?: string): Promise<void> {
  const profile = await new CliProfileStore('cli').resolve(profileName);
  const credentials = readStoredCredentials();
  writeStoredCredentials({
    ...credentials,
    apiKeys: { ...credentials.apiKeys, [profile.name]: apiKey },
    ...(profile.name === 'default' ? { apiKey } : {}),
  });
}

export async function loginWithBrowser(profileName?: string, noBrowser = false): Promise<void> {
  await migrateLegacyOAuthSession(profileName);
  await (await createUserAuthSession(profileName)).login({ noBrowser });
}

export interface CliAuthenticationStatus {
  authenticated: boolean;
  authenticationMethod?: 'environment API key' | 'stored API key' | 'browser login';
  description: string;
  profile: string;
  apiUrl: string;
}

export async function getAuthStatus(profileName?: string): Promise<CliAuthenticationStatus> {
  const profile = await new CliProfileStore('cli').resolve(profileName);
  if (process.env.API_KEY) {
    return {
      authenticated: true,
      authenticationMethod: 'environment API key',
      description: `Profile ${profile.name} (${profile.apiUrl}) is authenticated with API_KEY from the environment.`,
      profile: profile.name,
      apiUrl: profile.apiUrl,
    };
  }

  const credentials = readStoredCredentials();
  if (credentials.apiKeys?.[profile.name] || (profile.name === 'default' && credentials.apiKey)) {
    return {
      authenticated: true,
      authenticationMethod: 'stored API key',
      description: `Profile ${profile.name} (${profile.apiUrl}) is authenticated with a stored API key.`,
      profile: profile.name,
      apiUrl: profile.apiUrl,
    };
  }

  await migrateLegacyOAuthSession(profile.name);
  const status = await (await createUserAuthSession(profile.name)).status();
  if (status.authenticated) {
    return {
      authenticated: true,
      authenticationMethod: 'browser login',
      description: `Profile ${status.profile} (${status.apiUrl}) is authenticated with browser login. Access token expires at ${status.expiresAt ?? 'unknown'}.`,
      profile: status.profile,
      apiUrl: status.apiUrl,
    };
  }

  return {
    authenticated: false,
    description: `Profile ${profile.name} (${profile.apiUrl}) is not authenticated. Run \`gaia auth login\` or configure an API key.`,
    profile: profile.name,
    apiUrl: profile.apiUrl,
  };
}

export async function describeAuthStatus(profileName?: string): Promise<string> {
  return (await getAuthStatus(profileName)).description;
}

export async function logout(profileName?: string): Promise<void> {
  const profile = await new CliProfileStore('cli').resolve(profileName);
  await migrateLegacyOAuthSession(profile.name);
  await (await createUserAuthSession(profile.name)).logout();
  const credentials = readStoredCredentials();
  const apiKeys = { ...credentials.apiKeys };
  delete apiKeys[profile.name];
  const next: StoredCliCredentials = {
    ...credentials,
    apiKeys,
    ...(profile.name === 'default' ? { apiKey: undefined } : {}),
    accessToken: undefined,
    refreshToken: undefined,
    expiresAt: undefined,
  };
  if (!next.apiKey && Object.keys(next.apiKeys ?? {}).length === 0) {
    clearStoredCredentials();
  } else {
    writeStoredCredentials(next);
  }
}

async function createUserAuthSession(profileName?: string): Promise<CliAuthSession> {
  return new CliAuthSession(
    new CliProfileStore('cli'),
    await createNativeOrSessionCredentialStore('GAIA Framework CLI'),
    { clientId: 'gaia-cli', scope: 'cli' },
    profileName,
  );
}

async function migrateLegacyOAuthSession(profileName?: string): Promise<void> {
  const legacy = readStoredCredentials();
  const profile = await new CliProfileStore('cli').resolve(profileName);
  const store = await createNativeOrSessionCredentialStore('GAIA Framework CLI');
  let legacySessions: Record<string, StoredCliCredentials> = {};
  if (existsSync(oauthSessionsPath)) {
    try {
      legacySessions = JSON.parse(readFileSync(oauthSessionsPath, 'utf8')) as Record<string, StoredCliCredentials>;
    } catch {
      legacySessions = {};
    }
  }
  if (legacy.refreshToken && !legacySessions[profile.name]) {
    legacySessions[profile.name] = legacy;
  }
  for (const [name, session] of Object.entries(legacySessions)) {
    if (session.refreshToken && !await store.get(name)) {
      await store.set(name, { refreshToken: session.refreshToken });
    }
  }
  if (existsSync(oauthSessionsPath)) rmSync(oauthSessionsPath, { force: true });
  writeStoredCredentials({
    ...legacy,
    accessToken: undefined,
    refreshToken: undefined,
    expiresAt: undefined,
  });
}
