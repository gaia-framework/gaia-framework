import { Transport } from '../transport';
import type { RequestOptions } from '../types';
import { createApiClientError, ExternalIdentityClaimTokenResponse, ExternalIdentityUnlinkTokenResponse } from './AuthClient';

export interface ExternalIdentityTokenRequest {
  provider: string;
  providerUserId: string;
  providerUsername?: string;
  redirectUri?: string;
}

export interface ExternalSessionExchangeRequest {
  provider: 'discord' | 'slack' | 'telegram';
  providerUserId: string;
}

export type ExternalSessionExchangeResponse =
  | { linked: false }
  | {
      linked: true;
      user: { id: string };
      access_token: string;
      token_type: 'bearer';
      expires_in: number;
    };

export class ExternalIdentitiesClient {
  constructor(protected readonly transport: Transport) {}

  async exchangeSession(input: ExternalSessionExchangeRequest, options?: RequestOptions): Promise<ExternalSessionExchangeResponse> {
    const response = await this.transport.request('/auth/external-session-exchanges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      signal: options?.signal,
      body: JSON.stringify(input),
    }, options?.token);

    if (!response.ok) {
      const error = await createApiClientError(response, 'Failed to exchange linked external identity');

      options?.signal?.throwIfAborted();

      throw error;
    }

    return await response.json();
  }

  async createClaimToken(input: ExternalIdentityTokenRequest, options?: RequestOptions): Promise<ExternalIdentityClaimTokenResponse> {
    const response = await this.transport.request('/auth/external-link-tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      signal: options?.signal,
      body: JSON.stringify(input),
    }, options?.token);

    if (!response.ok) {
      const error = await createApiClientError(response, `Failed to create ${input.provider} link token`);

      options?.signal?.throwIfAborted();

      throw error;
    }

    return await response.json();
  }

  async createUnlinkToken(input: ExternalIdentityTokenRequest, options?: RequestOptions): Promise<ExternalIdentityUnlinkTokenResponse> {
    const response = await this.transport.request('/auth/external-unlink-tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      signal: options?.signal,
      body: JSON.stringify(input),
    }, options?.token);

    if (!response.ok) {
      const error = await createApiClientError(response, `Failed to create ${input.provider} unlink token`);

      options?.signal?.throwIfAborted();

      throw error;
    }

    return await response.json();
  }
}
