import { CliProfileStore } from '../config/CliProfileStore.js';
import {
  OAuthBrowserFlow,
  OAuthPublicClient,
  OAuthSessionExpiredError,
  refreshOAuthToken,
  revokeOAuthSession,
} from './OAuthBrowserFlow.js';
import { SecureCredentialStore } from './SecureCredentialStore.js';
import crypto from 'node:crypto';
import { open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class CliAuthSession {
  private memorySession?: { accessToken: string; refreshToken?: string; expiresAt: string };

  constructor(
    private readonly profiles: CliProfileStore,
    private readonly credentials: SecureCredentialStore,
    private readonly client: OAuthPublicClient,
    private readonly profileName?: string,
  ) {}

  async login(options: { noBrowser?: boolean } = {}): Promise<{ persistent: boolean }> {
    const profile = await this.profiles.resolve(this.profileName);
    const flow = new OAuthBrowserFlow({
      apiUrl: profile.apiUrl,
      client: this.client,
      noBrowser: options.noBrowser,
      onAuthorizationUrl: url => {
        process.stderr.write(`Open this URL to authorize GAIA:\n${url}\n`);
      },
    });
    const tokens = await flow.login();
    this.memorySession = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
    };
    if (tokens.refresh_token) {
      await this.credentials.set(profile.name, { refreshToken: tokens.refresh_token });
    }
    return { persistent: this.credentials.persistent && Boolean(tokens.refresh_token) };
  }

  async getAccessToken(): Promise<string> {
    const profile = await this.profiles.resolve(this.profileName);
    const session = this.memorySession ?? await this.credentials.get(profile.name);
    if (session?.accessToken && (!session.expiresAt || Date.parse(session.expiresAt) > Date.now() + 60_000)) {
      return session.accessToken;
    }
    if (!session?.refreshToken) throw new Error('Not authenticated. Run the login command first.');
    return withRefreshLock(profile.name, profile.apiUrl, this.client.clientId, async () => {
      const current = await this.credentials.get(profile.name) ?? session;
      if (!current.refreshToken) throw new Error('Not authenticated. Run the login command first.');
      const refreshed = await refreshOAuthToken(profile.apiUrl, current.refreshToken, this.client.clientId);
      this.memorySession = {
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token ?? current.refreshToken,
        expiresAt: new Date(Date.now() + refreshed.expires_in * 1000).toISOString(),
      };
      await this.credentials.set(profile.name, { refreshToken: this.memorySession.refreshToken });
      return refreshed.access_token;
    });
  }

  async status(): Promise<{ authenticated: boolean; persistent: boolean; expiresAt?: string; profile: string; apiUrl: string }> {
    const profile = await this.profiles.resolve(this.profileName);
    const session = this.memorySession ?? await this.credentials.get(profile.name);
    return {
      authenticated: Boolean(session?.accessToken || session?.refreshToken),
      persistent: this.credentials.persistent,
      expiresAt: session?.expiresAt,
      profile: profile.name,
      apiUrl: profile.apiUrl,
    };
  }

  async logout(): Promise<void> {
    const profile = await this.profiles.resolve(this.profileName);
    let session = this.memorySession ?? await this.credentials.get(profile.name);
    if (session?.refreshToken && !session.accessToken) {
      try {
        await this.getAccessToken();
        session = this.memorySession;
      } catch (error) {
        if (error instanceof OAuthSessionExpiredError) {
          this.memorySession = undefined;
          await this.credentials.delete(profile.name);
          return;
        }
        throw new Error('Could not revoke the GAIA session. The local credential was retained so logout can be retried.');
      }
    }
    if (session?.refreshToken) await revokeOAuthSession(profile.apiUrl, session.refreshToken, this.client.clientId);
    this.memorySession = undefined;
    await this.credentials.delete(profile.name);
  }
}

async function withRefreshLock<T>(profile: string, apiUrl: string, clientId: string, operation: () => Promise<T>): Promise<T> {
  const digest = crypto.createHash('sha256').update(`${profile}\0${apiUrl}\0${clientId}`).digest('hex').slice(0, 32);
  const lockPath = join(tmpdir(), `gaia-oauth-refresh-${digest}.lock`);
  const deadline = Date.now() + 15_000;
  while (true) {
    try {
      const handle = await open(lockPath, 'wx', 0o600);
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - (await stat(lockPath)).mtimeMs > 30_000) await rm(lockPath, { force: true });
      } catch {
        // Another process may have released the lock between checks.
      }
      if (Date.now() >= deadline) throw new Error('Another GAIA process is refreshing this profile. Try again shortly.');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  try {
    return await operation();
  } finally {
    await rm(lockPath, { force: true }).catch(() => undefined);
  }
}
