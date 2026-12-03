import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface StoredCliSession {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
}

export interface SecureCredentialStore {
  readonly persistent: boolean;
  get(account: string): Promise<StoredCliSession | undefined>;
  set(account: string, session: StoredCliSession): Promise<void>;
  delete(account: string): Promise<void>;
}

export class SessionCredentialStore implements SecureCredentialStore {
  readonly persistent = false;
  private readonly sessions = new Map<string, StoredCliSession>();

  async get(account: string): Promise<StoredCliSession | undefined> {
    return this.sessions.get(account);
  }

  async set(account: string, session: StoredCliSession): Promise<void> {
    this.sessions.set(account, { ...session });
  }

  async delete(account: string): Promise<void> {
    this.sessions.delete(account);
  }
}

export class FileCredentialStore implements SecureCredentialStore {
  readonly persistent = true;

  constructor(private readonly path: string) {}

  async get(account: string): Promise<StoredCliSession | undefined> {
    try {
      const values = JSON.parse(await readFile(this.path, 'utf8')) as Record<string, StoredCliSession>;
      return values[account];
    } catch {
      return undefined;
    }
  }

  async set(account: string, session: StoredCliSession): Promise<void> {
    let values: Record<string, StoredCliSession> = {};
    try {
      values = JSON.parse(await readFile(this.path, 'utf8')) as Record<string, StoredCliSession>;
    } catch {
      // The first write creates the store.
    }
    values[account] = { ...session };
    await mkdir(dirname(this.path), { recursive: true });
    const temporaryPath = `${this.path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryPath, this.path);
    await chmod(this.path, 0o600).catch(() => undefined);
  }

  async delete(account: string): Promise<void> {
    try {
      const values = JSON.parse(await readFile(this.path, 'utf8')) as Record<string, StoredCliSession>;
      delete values[account];
      if (Object.keys(values).length === 0) {
        await rm(this.path, { force: true });
        return;
      }
      await writeFile(this.path, `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
    } catch {
      // Logout is idempotent.
    }
  }
}

class NativeKeyringCredentialStore implements SecureCredentialStore {
  readonly persistent = true;

  constructor(
    private readonly service: string,
    private readonly Entry: new (service: string, account: string) => {
      getPassword(): string | null | Promise<string | null>;
      setPassword(password: string): void | Promise<void>;
      deletePassword(): boolean | Promise<boolean>;
    },
  ) {}

  async get(account: string): Promise<StoredCliSession | undefined> {
    let value: string | null | undefined;
    try {
      value = await this.EntryFor(account).getPassword();
    } catch (error) {
      if (isMissingCredentialError(error)) return undefined;
      throw error;
    }
    if (!value) return undefined;
    try {
      return JSON.parse(value) as StoredCliSession;
    } catch {
      return undefined;
    }
  }

  async set(account: string, session: StoredCliSession): Promise<void> {
    await this.EntryFor(account).setPassword(JSON.stringify(session));
  }

  async delete(account: string): Promise<void> {
    try {
      await this.EntryFor(account).deletePassword();
    } catch (error) {
      if (!isMissingCredentialError(error)) throw error;
    }
  }

  private EntryFor(account: string) {
    return new this.Entry(this.service, account);
  }
}

export async function createNativeOrSessionCredentialStore(
  service: string,
  forceSessionOnly = false,
): Promise<SecureCredentialStore> {
  if (forceSessionOnly) return new SessionCredentialStore();
  try {
    const keyring = await import('@napi-rs/keyring');
    const store = new NativeKeyringCredentialStore(service, keyring.Entry);
    await store.get('__availability_probe__');
    return store;
  } catch {
    return new SessionCredentialStore();
  }
}

function isMissingCredentialError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no\s*(matching\s*)?entry|not\s*found/i.test(message);
}
