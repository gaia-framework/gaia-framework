import { createHash } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { OAuthRefreshRejectedError, type OAuthTokens } from '../../../../../shared/interfaces/OauthTokenStore.js';
import type { GoogleWorkspaceGateway } from '../../../application/ports/providers/GoogleWorkspaceGateway.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';

export const GOOGLE_MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

@injectable()
export class GoogleWorkspaceGatewayImpl implements GoogleWorkspaceGateway {
  constructor(@inject(SharedTypes.ConfigService) private readonly config: ConfigService) {}

  authorizationUrl(state: string, verifier: string, scopes: string[], loginHint?: string): string {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: this.config.getString('integrations.google.oauth.clientId'),
      redirect_uri: this.config.getString('integrations.google.oauth.redirectUri'),
      response_type: 'code',
      scope: scopes.join(' '),
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'consent select_account',
      ...(loginHint ? { login_hint: loginHint } : {})
    }).toString();

    return url.toString();
  }

  async exchangeCode(code: string, verifier: string): Promise<OAuthTokens> {
    return this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: this.config.getString('integrations.google.oauth.redirectUri')
    });
  }

  async refresh(refreshToken: string): Promise<OAuthTokens> {
    return this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  async identity(accessToken: string): Promise<{ sub: string; email: string; name?: string }> {
    const response = await this.request('https://openidconnect.googleapis.com/v1/userinfo', { headers: this.headers(accessToken) });
    const data = JSON.parse((await boundedBytes(response, 64_000)).toString()) as Record<string, unknown>;

    if (typeof data.sub !== 'string' || typeof data.email !== 'string' || data.email_verified !== true) {
      throw new AppError(400, 'Google account identity could not be verified.', { code: 'google_identity_invalid' });
    }

    return {
      sub: data.sub,
      email: data.email,
      name: typeof data.name === 'string' ? data.name : undefined
    };
  }

  async revoke(token: string): Promise<void> {
    await this.request('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token })
    }, true);
  }

  async json(
    accessToken: string,
    service: 'gmail' | 'drive',
    path: string,
    query: Record<string, string> = {},
    body?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    const response = await this.request(this.apiUrl(service, path, query), {
      headers: this.headers(accessToken),
      signal,
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {})
    });

    return JSON.parse((await boundedBytes(response, GOOGLE_MAX_DOWNLOAD_BYTES * 2)).toString()) as Record<string, unknown>;
  }

  async bytes(
    accessToken: string,
    service: 'gmail' | 'drive',
    path: string,
    query: Record<string, string> = {}
  ): Promise<Buffer> {
    const response = await this.request(this.apiUrl(service, path, query), { headers: this.headers(accessToken) });

    return boundedBytes(response, GOOGLE_MAX_DOWNLOAD_BYTES);
  }

  async calendar(
    accessToken: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    query: Record<string, string> = {},
    body?: Record<string, unknown>,
    signal?: AbortSignal,
    etag?: string
  ): Promise<Record<string, unknown>> {
    if (!path.startsWith('/') || path.includes('..') || path.includes('?'))
      throw new Error('Invalid Calendar API resource');

    const url = new URL(`https://www.googleapis.com/calendar/v3${path}`);
    url.search = new URLSearchParams(query).toString();

    const response = await this.request(url.toString(), {
      method,
      headers: { ...this.headers(accessToken), ...(etag ? { 'If-Match': etag } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal,
    });

    if (response.status === 204) return {};
    const result: unknown = JSON.parse((await boundedBytes(response, 512_000)).toString());
    if (result === null || typeof result !== 'object' || Array.isArray(result)) {
      throw new AppError(502, 'Google Calendar returned an invalid response.', { code: 'google_calendar_invalid_response' });
    }
    return result as Record<string, unknown>;
  }

  private apiUrl(service: 'gmail' | 'drive', path: string, query: Record<string, string>): string {
    if (!path.startsWith('/') || path.includes('..') || path.includes('?')) throw new Error('Invalid Google API resource');

    const url = new URL(`${service === 'gmail' ? 'https://gmail.googleapis.com/gmail/v1/users/me' : 'https://www.googleapis.com/drive/v3'}${path}`);
    url.search = new URLSearchParams(query).toString();

    return url.toString();
  }

  private headers(accessToken: string) {
    return { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };
  }

  private async request(url: string, options: RequestInit, acceptAlreadyRevokedToken = false): Promise<Response> {
    let response: Response;

    try {
      response = await fetch(url, {
        ...options,
        redirect: 'error',
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000)
      });
    } catch {
      throw new AppError(502, 'Google request failed.', { code: 'google_transport_error' });
    }
    if (response.ok || acceptAlreadyRevokedToken && await confirmsAlreadyRevokedToken(response)) return response;

    await response.body?.cancel().catch(() => undefined);

    const code = response.status === 401 ? 'google_reconnect_required' : response.status === 403 ? 'google_permission_denied'
      : response.status === 404 ? 'google_resource_not_found' : response.status === 412 ? 'calendar_approval_changed'
        : response.status === 429 ? 'google_rate_limited' : 'google_api_error';

    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      throw new ExternalProviderRejection(
        response.status,
        'Google request was rejected.',
        code,
        retryAfter(response.headers.get('retry-after'))
      );
    }

    throw new AppError(response.status < 500 ? response.status : 502, 'Google request could not be completed.', { code });
  }

  private async tokenRequest(parameters: Record<string, string>): Promise<OAuthTokens> {
    let response: Response;

    try {
      response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          ...parameters,
          client_id: this.config.getString('integrations.google.oauth.clientId'),
          client_secret: this.config.getString('integrations.google.oauth.clientSecret')
        })
      });
    } catch {
      throw new AppError(502, 'Google authorization failed.', { code: 'google_transport_error' });
    }

    const data = JSON.parse((await boundedBytes(response, 64_000)).toString()) as Record<string, unknown>;

    if (!response.ok) {
      if (parameters.grant_type === 'refresh_token' && data.error === 'invalid_grant')
        throw new OAuthRefreshRejectedError('invalid_grant');

      throw new AppError(400, 'Google authorization failed.', { code: 'google_authorization_failed' });
    }
    if (typeof data.access_token !== 'string' || !data.access_token) throw new Error('Google access token missing');
    // An omitted scope must never be interpreted as the requested permissions.
    return {
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
      expiresAt: new Date(Date.now() + Math.max(0, Number(data.expires_in) || 0) * 1000),
      scopes: typeof data.scope === 'string' ? data.scope.split(/\s+/).filter(Boolean) : undefined
    };
  }
}

function retryAfter(value: string | null): number | undefined {
  if (value === null) return undefined;

  const seconds = Number(value);

  return Number.isFinite(seconds) ? seconds : Math.max(1, Math.ceil((Date.parse(value) - Date.now()) / 1000));
}

async function confirmsAlreadyRevokedToken(response: Response): Promise<boolean> {
  if (response.status !== 400) return false;

  try {
    // Google's revocation endpoint identifies expired/revoked tokens with this exact OAuth error.
    const data: unknown = JSON.parse((await boundedBytes(response, 4_096)).toString());

    return data !== null && typeof data === 'object' && !Array.isArray(data)
      && 'error' in data && data.error === 'invalid_token';
  } catch {
    return false;
  }
}

async function boundedBytes(response: Response, maximum: number): Promise<Buffer> {
  if (Number(response.headers.get('content-length')) > maximum) {
    await response.body?.cancel();

    throw new AppError(413, 'Google resource exceeds the download limit.', { code: 'google_resource_too_large' });
  }

  const chunks: Uint8Array[] = [];
  let length = 0;

  for await (const chunk of response.body ?? []) {
    length += chunk.length;
    if (length > maximum)
      throw new AppError(413, 'Google resource exceeds the download limit.', { code: 'google_resource_too_large' });

    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}
