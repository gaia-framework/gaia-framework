import type { SubjectTokenSupplier } from 'google-auth-library';

interface CachedSubjectToken {
  token: string;
  expiresAt: number;
}

interface AzureManagedIdentityResponse {
  access_token?: unknown;
  expires_in?: unknown;
  expires_on?: unknown;
}

const AZURE_APP_SERVICE_IDENTITY_HOST_PATTERN =
  /^169\.254\.129\.(?:\d|[1-9]\d|1\d{2}|2[0-4]\d|25[0-5])$/;

export class AzureManagedIdentitySubjectTokenSupplier implements SubjectTokenSupplier {
  private cached: CachedSubjectToken | null = null;
  private inFlight: Promise<string> | null = null;

  constructor(
    private readonly audience: string,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  async getSubjectToken(): Promise<string> {
    if (this.cached && this.cached.expiresAt - Date.now() > 5 * 60_000) {
      return this.cached.token;
    }
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.requestSubjectToken();
    try {
      return await this.inFlight;
    } finally {
      this.inFlight = null;
    }
  }

  private async requestSubjectToken(): Promise<string> {
    const endpoint = this.environment.IDENTITY_ENDPOINT;
    const identityHeader = this.environment.IDENTITY_HEADER;
    if (!endpoint || !identityHeader) {
      throw new Error('Azure managed identity is unavailable');
    }

    const url = this.validateEndpoint(endpoint);
    url.searchParams.set('api-version', '2019-08-01');
    url.searchParams.set('resource', this.audience);

    const response = await this.fetchImpl(url, {
      headers: { 'X-IDENTITY-HEADER': identityHeader },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      throw new Error(`Azure managed identity returned HTTP ${response.status}`);
    }

    const payload = await response.json() as AzureManagedIdentityResponse;
    if (typeof payload.access_token !== 'string' || payload.access_token.length < 100) {
      throw new Error('Azure managed identity returned an invalid subject token');
    }

    const expiresAt = this.resolveExpiry(payload);
    this.cached = { token: payload.access_token, expiresAt };
    return payload.access_token;
  }

  private validateEndpoint(value: string): URL {
    const url = new URL(value);
    const isLoopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname === 'localhost';
    const isAppServiceIdentityEndpoint =
      AZURE_APP_SERVICE_IDENTITY_HOST_PATTERN.test(url.hostname) &&
      url.pathname.toLowerCase() === '/msi/token';
    if (
      url.protocol !== 'http:' ||
      (!isLoopback && !isAppServiceIdentityEndpoint) ||
      url.username ||
      url.password ||
      url.hash
    ) {
      throw new Error('Azure managed identity endpoint is invalid');
    }
    return url;
  }

  private resolveExpiry(payload: AzureManagedIdentityResponse): number {
    if (typeof payload.expires_on === 'string' || typeof payload.expires_on === 'number') {
      const numeric = Number(payload.expires_on);
      if (Number.isFinite(numeric) && numeric > Date.now() / 1000) return numeric * 1000;
      const date = Date.parse(String(payload.expires_on));
      if (Number.isFinite(date)) return date;
    }
    const expiresIn = Number(payload.expires_in);
    return Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 5 * 60_000);
  }
}
