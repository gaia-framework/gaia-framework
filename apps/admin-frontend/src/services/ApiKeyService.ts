import { BrowserTransport, type GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import { createApiClientError } from './AuthService';
import { config } from '../config/config';

export class ApiKeyService {
  private readonly transport = new BrowserTransport({
    endpoint: `${config.apiBaseUrl}${config.apiBasePath}`,
    auth: { session: { mode: 'cookies', clientId: 'gaia-admin-web' } },
  });

  constructor(
    private readonly client: GaiaFrameworkClient,
    private readonly accessToken?: string,
  ) {}

  getCredentialVerification() {
    return this.client.admin.getCredentialVerification();
  }

  async listAllApiKeys() {
    const response = await this.adminRequest('/admin/api-keys');
    if (!response.ok) throw new Error('Failed to fetch API keys');
    return await response.json();
  }

  async createApiKey(data: { name: string; userId?: string }, passkeyVerificationToken?: string) {
    const response = await this.adminRequest('/admin/api-keys', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(passkeyVerificationToken ? { 'x-passkey-verification-token': passkeyVerificationToken } : {}),
      },
      body: JSON.stringify(data),
    });
    if (!response.ok) throw await createApiClientError(response, 'Failed to create API key');
    return await response.json();
  }

  createBotService(name: string, passkeyVerificationToken?: string) {
    return this.client.admin.createBotService(name, { passkeyVerificationToken });
  }

  rotateBotServiceKey(serviceUserId: string, keyId: string, passkeyVerificationToken?: string) {
    return this.client.admin.rotateBotServiceKey(serviceUserId, keyId, { passkeyVerificationToken });
  }

  revokeApiKey(keyId: string, passkeyVerificationToken?: string) {
    return this.client.admin.revokeApiKey(keyId, { passkeyVerificationToken });
  }

  private adminRequest(path: string, init?: RequestInit) {
    return this.transport.request(path, {
      ...init,
      headers: init?.headers,
    }, this.accessToken);
  }
}
