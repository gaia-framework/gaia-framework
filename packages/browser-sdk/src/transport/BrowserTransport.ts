import { Transport, TransportOptions, WebSocketRenewalClient } from "@gaia-framework/core-sdk";
import type { GaiaAuthOptions } from "@gaia-framework/core-sdk";
import { BrowserSessionBootstrapError, BrowserSessionManager } from '../auth/BrowserSessionManager';

const CSRF_EXEMPT_PUBLIC_ROUTES = new Set([
  '/users/register',
  '/auth/login',
  '/auth/passkeys/login/start',
  '/auth/passkeys/login/complete',
  '/auth/totp/login/complete',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/google/redirect-result',
  '/auth/link/msentra/verify',
  '/auth/self-service-verification/msentra/complete',
  '/oauth/token',
  '/oauth/revoke',
]);

const NON_RETRYABLE_SESSION_CONTROL_ROUTES = new Set([
  '/auth/session/refresh',
  '/auth/logout',
]);

export class BrowserTransport implements Transport {
  private sessionManager?: BrowserSessionManager;

  constructor(private readonly options: TransportOptions) {
    this.rebuildSessionManager();
  }

  setAuth(auth?: GaiaAuthOptions): void {
    this.options.auth = auth;
    this.rebuildSessionManager();
  }

  clearAuth(): void {
    this.sessionManager?.dispose();
    this.options.auth = undefined;
    this.sessionManager = undefined;
  }

  async synchronizeBrowserSession(): Promise<void> {
    await this.sessionManager?.synchronize();
  }

  createSocketAuthorization(socket: Pick<WebSocket, 'send' | 'close' | 'readyState'>):
    Pick<WebSocketRenewalClient, 'consume' | 'dispose'> | undefined {
    const manager = this.sessionManager;

    if (!manager)
      return undefined;

    let unsubscribe: (() => void) | undefined;

    const dispose = () => {
      unsubscribe?.();
      client.dispose();
    };

    const client = new WebSocketRenewalClient({
      exchange: async (challenge, signal) => {
        if (signal.aborted || manager !== this.sessionManager || !await manager.refresh())
          throw new Error('Session unavailable');
        if (signal.aborted || manager !== this.sessionManager)
          throw new Error('Session replaced');

        const response = await this.request('/auth/websocket/renewal', {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge })
        });

        if (!response.ok)
          throw new Error('Socket renewal unavailable');

        return response.json();
      },
      send: data => {
        if (socket.readyState !== 1)
          throw new Error('Socket closed');

        socket.send(data);
      },
      failed: reason => {
        dispose();

        if (socket.readyState < 2)
          socket.close(reason === 'expired' ? 4001 : 4000, 'Socket authorization renewal failed');
      },
    });
    unsubscribe = manager.subscribe(event => {
      if (event === 'refreshed')
        client.credentialsRefreshed();
      else {
        dispose();

        if (socket.readyState < 2)
          socket.close(4001, 'Session ended');
      }
    });

    return { consume: data => client.consume(data), dispose };
  }

  async request(path: string, init: RequestInit, token?: string): Promise<Response> {
    const cookieSession = this.options.auth?.session?.mode === 'cookies';
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = await this.createHeaders(init, token, cookieSession);
    const csrfFailure = await this.applyCsrf(path, method, init, headers, cookieSession);

    if (csrfFailure)
      return csrfFailure;

    const url = this.options.endpoint + path;
    const response = await this.send(url, init, headers, cookieSession);
    this.handleLogoutResponse(path, response, cookieSession);

    if (!this.canRetryAfterRefresh(path, method, response, cookieSession))
      return response;
    if (!await this.sessionManager!.refresh())
      return response;

    return this.send(url, init, headers, true);
  }

  private async createHeaders(
    init: RequestInit,
    token: string | undefined,
    cookieSession: boolean,
  ): Promise<Headers> {
    const headers = new Headers(init.headers);
    const credential = this.options.auth?.credential;
    const accessToken = token
      ?? (credential && 'token' in credential ? credential.token : undefined)
      ?? (credential && 'getAccessToken' in credential ? await credential.getAccessToken() : undefined);

    if (credential && 'apiKey' in credential)
      headers.set('x-api-key', credential.apiKey);
    if (accessToken)
      headers.set('Authorization', `Bearer ${accessToken}`);
    if (cookieSession)
      headers.set('X-GAIA-Client', this.options.auth?.session?.clientId ?? 'gaia-web');

    return headers;
  }

  private async applyCsrf(
    path: string,
    method: string,
    init: RequestInit,
    headers: Headers,
    cookieSession: boolean,
  ): Promise<Response | undefined> {
    if (!cookieSession || ['GET', 'HEAD', 'OPTIONS'].includes(method) || this.isCsrfExemptPublicRoute(path, init)) {
      return undefined;
    }
    try {
      headers.set('X-GAIA-CSRF', await this.sessionManager!.csrf(path !== '/auth/logout'));

      return undefined;
    } catch (error) {
      if (!this.isExpiredLogout(path, error))
        throw error;

      this.sessionManager!.announceLogout();

      return new Response(null, { status: 401 });
    }
  }

  private isExpiredLogout(path: string, error: unknown): boolean {
    return path === '/auth/logout'
      && error instanceof BrowserSessionBootstrapError
      && [401, 403].includes(error.status);
  }

  private send(
    url: string,
    init: RequestInit,
    headers: Headers,
    cookieSession: boolean,
  ): Promise<Response> {
    return fetch(url, {
      ...init,
      headers,
      credentials: cookieSession ? 'include' : 'same-origin',
    });
  }

  private handleLogoutResponse(path: string, response: Response, cookieSession: boolean): void {
    if (cookieSession && path === '/auth/logout'
      && (response.ok || [401, 403].includes(response.status))) {
      this.sessionManager!.announceLogout();
    }
  }

  private canRetryAfterRefresh(path: string, method: string, response: Response, cookieSession: boolean): boolean {
    return response.status === 401
      && cookieSession
      && ['GET', 'HEAD', 'OPTIONS'].includes(method)
      && !NON_RETRYABLE_SESSION_CONTROL_ROUTES.has(path);
  }

  private rebuildSessionManager(): void {
    this.sessionManager?.dispose();
    this.sessionManager = this.options.auth?.session?.mode === 'cookies'
      ? new BrowserSessionManager(this.options.endpoint, this.options.auth.session)
      : undefined;
  }

  private isCsrfExemptPublicRoute(path: string, init: RequestInit): boolean {
    if (CSRF_EXEMPT_PUBLIC_ROUTES.has(path))
      return true;
    if (path !== '/auth/google/challenges' && path !== '/auth/google/complete')
      return false;
    if (typeof init.body !== 'string')
      return false;

    try {
      return JSON.parse(init.body)?.purpose === 'login';
    } catch {
      return false;
    }
  }
}
