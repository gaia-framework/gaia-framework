import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

export interface OAuthPublicClient {
  clientId: 'gaia-cli' | 'gaia-admin-cli';
  scope: 'cli' | 'admin_cli';
}

export interface OAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type?: string;
}

export interface OAuthBrowserFlowOptions {
  apiUrl: string;
  client: OAuthPublicClient;
  noBrowser?: boolean;
  timeoutMs?: number;
  onAuthorizationUrl?: (url: string) => void;
}

export class OAuthSessionExpiredError extends Error {
  constructor() {
    super('Stored GAIA session expired. Sign in again.');
    this.name = 'OAuthSessionExpiredError';
  }
}

export class OAuthBrowserFlow {
  constructor(private readonly options: OAuthBrowserFlowOptions) {}

  async login(): Promise<OAuthTokenResponse> {
    const { verifier, challenge } = createPkcePair();
    const state = crypto.randomBytes(24).toString('base64url');
    const callback = await createLoopbackCallback(this.options.timeoutMs ?? 300_000);
    const authorizeUrl = new URL(`${this.options.apiUrl}/oauth/authorize`);
    authorizeUrl.searchParams.set('client_id', this.options.client.clientId);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('redirect_uri', callback.redirectUri);
    authorizeUrl.searchParams.set('code_challenge', challenge);
    authorizeUrl.searchParams.set('code_challenge_method', 'S256');
    authorizeUrl.searchParams.set('scope', this.options.client.scope);
    authorizeUrl.searchParams.set('state', state);

    const value = authorizeUrl.toString();
    this.options.onAuthorizationUrl?.(value);
    if (!this.options.noBrowser) await openBrowser(value).catch(() => undefined);

    const result = await callback.result;
    if (result.state !== state) throw new Error('OAuth state mismatch.');
    return exchangeCode(this.options.apiUrl, this.options.client.clientId, callback.redirectUri, result.code, verifier);
  }
}

export async function refreshOAuthToken(apiUrl: string, refreshToken: string, clientId: OAuthPublicClient['clientId']): Promise<OAuthTokenResponse> {
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }),
    });
  } catch {
    throw new Error('Could not refresh the GAIA session. Try again when the API is available.');
  }
  if ([400, 401, 403].includes(response.status)) throw new OAuthSessionExpiredError();
  if (!response.ok) throw new Error('Could not refresh the GAIA session. Try again when the API is available.');
  return response.json() as Promise<OAuthTokenResponse>;
}

export async function revokeOAuthSession(apiUrl: string, refreshToken: string, clientId: OAuthPublicClient['clientId']): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/oauth/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken, client_id: clientId }),
    });
  } catch {
    throw new Error('Could not revoke the GAIA session. The local credential was retained so logout can be retried.');
  }
  if (!response.ok) {
    throw new Error('Could not revoke the GAIA session. The local credential was retained so logout can be retried.');
  }
}

async function exchangeCode(apiUrl: string, clientId: string, redirectUri: string, code: string, verifier: string) {
  const response = await fetch(`${apiUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: verifier,
    }),
  });
  if (!response.ok) throw new Error(`OAuth token exchange failed (${response.status}).`);
  return response.json() as Promise<OAuthTokenResponse>;
}

export async function createLoopbackCallback(timeoutMs: number): Promise<{
  redirectUri: string;
  result: Promise<{ code: string; state: string }>;
  close(): Promise<void>;
}> {
  let settle!: (value: { code: string; state: string }) => void;
  let fail!: (error: Error) => void;
  const result = new Promise<{ code: string; state: string }>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/callback') {
      response.writeHead(404).end('Not found');
      return;
    }
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (!code || !state) {
      response.writeHead(400).end('GAIA authorization failed.');
      fail(new Error('OAuth callback did not contain a code and state.'));
      server.close();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end('<!doctype html><title>GAIA authorization complete</title><h1>Authorization complete</h1><p>You may close this window.</p>');
    settle({ code, state });
    server.close();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not create a loopback callback.');
  const timer = setTimeout(() => {
    server.close();
    fail(new Error('GAIA browser authorization timed out.'));
  }, timeoutMs);
  result.finally(() => clearTimeout(timer)).catch(() => undefined);
  return {
    redirectUri: `http://127.0.0.1:${address.port}/callback`,
    result,
    async close() {
      clearTimeout(timer);
      if (!server.listening) return;
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

export async function openBrowser(url: string): Promise<void> {
  const command = buildBrowserOpenCommand(url);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command.file, command.args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(64).toString('base64url');
  return {
    verifier,
    challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
  };
}

export function buildBrowserOpenCommand(url: string, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  if (platform === 'win32') {
    return { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] };
  }
  if (platform === 'darwin') {
    return { file: 'open', args: [url] };
  }
  return { file: 'xdg-open', args: [url] };
}
