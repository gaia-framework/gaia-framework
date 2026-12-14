import type { GaiaSessionOptions } from '@gaia-framework/core-sdk';

interface SessionBootstrap {
  csrfToken: string;
  expiresIn?: number
}

// A socket may request proof up to one minute before its authority expires.
const SOCKET_RENEWAL_LEAD_SECONDS = 60;

export class BrowserSessionBootstrapError extends Error {
  constructor(public readonly status: number) {
    super('Unable to load the browser session.');
    this.name = 'BrowserSessionBootstrapError';
  }
}

export class BrowserSessionManager {
  private csrfToken?: string;
  private generation = 0;
  private readonly listeners = new Set<(event: 'refreshed' | 'ended') => void>();
  private refreshPromise?: Promise<boolean>;
  private readonly channel?: BroadcastChannel;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private refreshWindowSeconds = SOCKET_RENEWAL_LEAD_SECONDS;

  constructor(private readonly endpoint: string, private readonly options: GaiaSessionOptions) {
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`gaia-auth:${new URL(endpoint).origin}:${this.clientId}`);
      this.channel.onmessage = event => {
        if (event.data?.type === 'session-refreshed') {
          this.csrfToken = undefined;
          this.scheduleRefresh();
          this.publish('refreshed');
        }

        if (event.data?.type === 'session-ended')
          this.clear();
      };
    }
  }

  async csrf(refreshIfNeeded = true): Promise<string> {
    if (this.csrfToken)
      return this.csrfToken;

    const generation = this.generation;
    let response = await this.fetchSession();
    this.assertCurrentGeneration(generation);

    if (refreshIfNeeded && [401, 403].includes(response.status) && await this.refresh()) {
      this.assertCurrentGeneration(generation);
      response = await this.fetchSession();
    }

    if (!response.ok)
      throw new BrowserSessionBootstrapError(response.status);

    const body = await response.json() as SessionBootstrap | null;
    this.assertCurrentGeneration(generation);

    if (typeof body?.csrfToken !== 'string' || !body.csrfToken)
      throw new BrowserSessionBootstrapError(502);

    this.csrfToken = body.csrfToken;
    this.scheduleRefresh(body.expiresIn);

    return body.csrfToken;
  }

  async synchronize(): Promise<void> {
    const pendingRefresh = this.refreshPromise;
    this.invalidate();
    // A dispatched refresh can still set or clear cookies despite its stale generation.
    // Settle it before taking the lock; it may itself be waiting for that lock.
    await pendingRefresh?.catch(() => false);
    await this.withCrossTabLock(() => {
      // Another refresh/bootstrap may have populated the cache while we waited.
      this.invalidate();
      return this.csrf(false);
    });
  }

  refresh(): Promise<boolean> {
    if (this.refreshPromise)
      return this.refreshPromise;

    const generation = this.generation;
    const refreshPromise = this.withCrossTabLock(async () => {
      const current = await fetch(`${this.endpoint}/auth/session`, { credentials: 'include', headers: { 'X-GAIA-Client': this.clientId } });

      if (current.ok) {
        const body = await current.json() as SessionBootstrap;

        if (generation !== this.generation)
          return false;

        if ((body.expiresIn ?? 0) > this.refreshWindowSeconds) {
          this.csrfToken = body.csrfToken;
          this.scheduleRefresh(body.expiresIn);

          // Checking an unchanged cookie does not grant new socket authority.
          return true;
        }
      }

      if (generation !== this.generation)
        return false;

      const response = await fetch(`${this.endpoint}/auth/session/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-GAIA-Client': this.clientId },
      });

      if (!response.ok)
        return false;

      const body = await response.json() as SessionBootstrap;

      if (generation !== this.generation)
        return false;

      this.csrfToken = body.csrfToken;
      this.scheduleRefresh(body.expiresIn);
      this.publish('refreshed');
      this.channel?.postMessage({ type: 'session-refreshed' });

      return true;
    }).finally(() => {
      if (this.refreshPromise === refreshPromise)
        this.refreshPromise = undefined;
    });
    this.refreshPromise = refreshPromise;

    return refreshPromise;
  }

  subscribe(listener: (event: 'refreshed' | 'ended') => void): () => void {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  private publish(event: 'refreshed' | 'ended'): void {
    for (const listener of this.listeners)
      listener(event);
  }

  clear(): void {
    this.invalidate();
    this.publish('ended');
  }

  private invalidate(): void {
    ++this.generation;
    this.csrfToken = undefined;
    this.refreshPromise = undefined;

    if (this.refreshTimer)
      clearTimeout(this.refreshTimer);

    this.refreshTimer = undefined;
    this.refreshWindowSeconds = SOCKET_RENEWAL_LEAD_SECONDS;
  }

  private assertCurrentGeneration(generation: number): void {
    if (generation !== this.generation)
      throw new BrowserSessionBootstrapError(401);
  }

  announceLogout(): void {
    this.clear();
    this.channel?.postMessage({ type: 'session-ended' });
  }

  dispose(): void {
    this.clear();
    this.listeners.clear();
    this.channel?.close();
  }

  private get clientId(): 'gaia-web' | 'gaia-admin-web' {
    return this.options.clientId ?? 'gaia-web';
  }

  private fetchSession(): Promise<Response> {
    return fetch(`${this.endpoint}/auth/session`, {
      credentials: 'include',
      headers: { 'X-GAIA-Client': this.clientId },
    });
  }

  private async withCrossTabLock<T>(operation: () => Promise<T>): Promise<T> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;

    return locks ? locks.request(`gaia-auth-refresh:${new URL(this.endpoint).origin}:${this.clientId}`, operation) : operation();
  }

  private scheduleRefresh(expiresIn = 900): void {
    if (this.refreshTimer)
      clearTimeout(this.refreshTimer);

    const leadSeconds = Math.min(300, Math.max(30, Math.floor(expiresIn * 0.2)));
    // Compare the locked session read against the window we scheduled. A fixed
    // five-minute window would rotate a fresh five-minute cookie in every tab.
    this.refreshWindowSeconds = Math.max(SOCKET_RENEWAL_LEAD_SECONDS, leadSeconds);
    const delayMs = Math.max(1_000, (expiresIn - leadSeconds) * 1_000);
    this.refreshTimer = setTimeout(() => {
      void this.refresh();
    }, delayMs);
  }
}
