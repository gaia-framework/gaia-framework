import { Transport, TransportOptions } from '@gaia-framework/core-sdk';
import type { GaiaAuthOptions } from '@gaia-framework/core-sdk';

export class NodeTransport implements Transport {
  constructor(private readonly options: TransportOptions) {}

  setAuth(auth?: GaiaAuthOptions): void {
    this.options.auth = auth;
  }

  clearAuth(): void {
    this.options.auth = undefined;
  }

  async request(
    path: string,
    init: RequestInit,
    token?: string,
  ): Promise<Response> {
    const url = this.options.endpoint + path;

    const finalHeaders = new Headers(init.headers);

    const credential = this.options.auth?.credential;
    if (credential && 'apiKey' in credential) {
      finalHeaders.set('x-api-key', credential.apiKey);
    }

    const finalToken = token
      ?? (credential && 'token' in credential ? credential.token : undefined)
      ?? (credential && 'getAccessToken' in credential ? await credential.getAccessToken() : undefined);

    if (finalToken) {
      finalHeaders.set('Authorization', `Bearer ${finalToken}`);
    }

    return fetch(url, {
      ...init,
      headers: finalHeaders,
      credentials: this.options.auth?.session?.mode === 'cookies' ? 'include' : 'same-origin',
    });
  }
}
