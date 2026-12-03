import type { OAuthTokens } from '../../../../../shared/interfaces/OauthTokenStore.js';

export interface GoogleWorkspaceGateway {
  authorizationUrl(state: string, verifier: string, scopes: string[], loginHint?: string): string;
  exchangeCode(code: string, verifier: string): Promise<OAuthTokens>;
  refresh(refreshToken: string): Promise<OAuthTokens>;
  identity(accessToken: string): Promise<{ sub: string; email: string; name?: string }>;
  revoke(token: string): Promise<void>;
  calendar(
    accessToken: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    query?: Record<string, string>,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
    etag?: string
  ): Promise<Record<string, unknown>>;
  json(
    accessToken: string,
    service: 'gmail' | 'drive',
    path: string,
    query?: Record<string, string>,
    body?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>>;
  bytes(accessToken: string, service: 'gmail' | 'drive', path: string, query?: Record<string, string>): Promise<Buffer>;
}
