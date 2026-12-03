import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveCliDirectory } from './cliDirectory.js';

export interface CliProfile {
  name: string;
  apiUrl: string;
}

interface StoredProfiles {
  defaultProfile: string;
  profiles: Record<string, { apiUrl: string }>;
}

const DEFAULT_API_URL = 'http://localhost:3001/api/v1';

export class CliProfileStore {
  private readonly path: string;

  constructor(namespace: 'cli' | 'admin-cli') {
    this.path = join(resolveCliDirectory(namespace), 'profiles.json');
  }

  async resolve(name?: string): Promise<CliProfile> {
    const stored = await this.read();
    const profileName = name ?? process.env.GAIA_PROFILE ?? stored.defaultProfile;
    const apiUrl = normalizeApiUrl(
      process.env.GAIA_API_URL
      ?? stored.profiles[profileName]?.apiUrl
      ?? resolveLegacyApiUrl()
      ?? DEFAULT_API_URL,
    );
    return { name: profileName, apiUrl };
  }

  async set(profile: CliProfile, makeDefault = false): Promise<void> {
    const stored = await this.read();
    stored.profiles[profile.name] = { apiUrl: normalizeApiUrl(profile.apiUrl) };
    if (makeDefault) stored.defaultProfile = profile.name;
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await writeFile(this.path, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  }

  async list(): Promise<CliProfile[]> {
    const stored = await this.read();
    return Object.entries(stored.profiles).map(([name, value]) => ({ name, apiUrl: value.apiUrl }));
  }

  private async read(): Promise<StoredProfiles> {
    try {
      const parsed = JSON.parse(await readFile(this.path, 'utf8')) as StoredProfiles;
      return {
        defaultProfile: parsed.defaultProfile || 'default',
        profiles: parsed.profiles ?? {},
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { defaultProfile: 'default', profiles: {} };
      }
      throw new Error('Unable to read GAIA CLI profiles.', { cause: error });
    }
  }
}

export function normalizeApiUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('GAIA API URL must use HTTP or HTTPS.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('GAIA API URL cannot contain credentials, a query, or a fragment.');
  }
  return url.toString().replace(/\/$/, '');
}

export function resolveCliProfileArgument(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--') return undefined;
    if (argument === '--profile') {
      const value = args[index + 1];
      return value && !value.startsWith('-') ? value : undefined;
    }
    if (argument.startsWith('--profile=')) {
      return argument.slice('--profile='.length) || undefined;
    }
  }
  return undefined;
}

function resolveLegacyApiUrl(): string | undefined {
  const baseUrl = process.env.API_BASE_URL;
  if (!baseUrl) return undefined;
  const path = process.env.API_BASE_PATH ?? '/v1';
  const normalizedBase = removeTrailingSlashes(baseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return normalizedBase.endsWith(normalizedPath) ? normalizedBase : `${normalizedBase}${normalizedPath}`;
}

function removeTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}
