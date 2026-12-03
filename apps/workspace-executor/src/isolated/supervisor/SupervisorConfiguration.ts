import { constants, type Stats } from 'node:fs';
import { parseGuiRuntimePolicy, type GuiRuntimePolicy } from '../protocol/GuiDeliveryFrames.js';
import { lstat, open, realpath } from 'node:fs/promises';

export interface SupervisorConfiguration {
  workspaceId: string; generation: number; token: string; refreshToken: string;
  expiresAt: string; httpUrl: string; websocketUrl: string; guiDelivery?: GuiRuntimePolicy;
}

/** Only the supervisor receives this private mount. No configuration enters workload IPC. */
export async function loadSupervisorConfiguration(stateDirectory: string): Promise<SupervisorConfiguration> {
  try {
    const directory = await lstat(stateDirectory);
    if (!directory.isDirectory() || await realpath(stateDirectory) !== stateDirectory || !privatelyOwned(directory)) throw new Error('Supervisor directory failed identity or permission checks');
    const file = await open(`${stateDirectory}/connection.json`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 16_384 || !privatelyOwned(info)) throw new Error('Supervisor connection file failed size, type or permission checks');
      return parseConfiguration(JSON.parse(await file.readFile('utf8')) as unknown);
    } finally { await file.close(); }
  } catch { throw new Error('Protected supervisor configuration is unavailable'); }
}

export function parseConfiguration(value: unknown): SupervisorConfiguration {
  try {
    const item = configurationFields(value);
    assertIdentity(item.workspaceId, item.generation);
    assertCredential(item.token);
    assertCredential(item.refreshToken);
    assertExpiry(item.expiresAt);
    assertUrl(item.httpUrl, 'https:');
    assertUrl(item.websocketUrl, 'wss:');
    if (typeof item.workspaceId !== 'string' || typeof item.generation !== 'number' || typeof item.token !== 'string'
      || typeof item.refreshToken !== 'string' || typeof item.expiresAt !== 'string' || typeof item.httpUrl !== 'string'
      || typeof item.websocketUrl !== 'string') throw new Error('Invalid supervisor connection field types');
    return {
      workspaceId: item.workspaceId, generation: item.generation, token: item.token, refreshToken: item.refreshToken,
      expiresAt: item.expiresAt, httpUrl: item.httpUrl, websocketUrl: item.websocketUrl,
      ...(Object.hasOwn(item, 'guiDelivery') ? { guiDelivery: parseGuiRuntimePolicy(item.guiDelivery) } : {})
    };
  } catch { throw new Error('Protected supervisor configuration is invalid'); }
}

function configurationFields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a supervisor connection object');
  const keys = ['workspaceId', 'generation', 'token', 'refreshToken', 'expiresAt', 'httpUrl', 'websocketUrl'];
  const allowed = Object.hasOwn(value, 'guiDelivery') ? [...keys, 'guiDelivery'] : keys;
  if (Object.keys(value).length !== allowed.length || !Object.keys(value).every(key => allowed.includes(key))) throw new Error('Invalid supervisor connection fields');
  return value as Record<string, unknown>;
}

function assertIdentity(workspaceId: unknown, generation: unknown): void {
  if (typeof workspaceId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(workspaceId)
    || !Number.isSafeInteger(generation) || Number(generation) < 1) throw new Error('Invalid supervisor workspace identity or generation');
}

function assertCredential(value: unknown): void {
  if (typeof value !== 'string' || value.length < 16 || value.length > 8192) throw new Error('Invalid supervisor credential length');
}

function assertExpiry(value: unknown): void {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || Date.parse(value) <= Date.now()) throw new Error('Invalid supervisor credential expiry');
}

function assertUrl(value: unknown, protocol: string): void {
  if (typeof value !== 'string') throw new Error('Expected a supervisor endpoint URL');
  const url = new URL(value);
  if (url.protocol !== protocol || url.username || url.password || url.search || url.hash) throw new Error('Invalid supervisor endpoint scheme or authority');
}

function privatelyOwned(info: Stats): boolean {
  return (info.mode & 0o077) === 0 && typeof process.getuid === 'function' && info.uid === process.getuid();
}
