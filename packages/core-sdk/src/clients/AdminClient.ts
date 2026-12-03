import { Transport } from '../transport';
import { createApiClientError } from './AuthClient';
import type { AccountAccessRecoveryStatus } from '../models/users/User';

export type BotApiKeyCapability =
  | 'bot:exchange-external-user'
  | 'bot:create-link-token'
  | 'bot:create-unlink-token'
  | 'bot:receive-deliveries';

export interface BotServiceCredentialResponse {
  service: { id: string; name?: string; type: 'service'; servicePurpose: 'bot'; status: string };
  apiKey: {
    id: string;
    name: string;
    authorizationMode: 'scoped';
    capabilities: BotApiKeyCapability[];
    secret: string;
  };
}

export interface AdminCredentialVerification {
  requiredLevel: 'elevated' | 'phishing_resistant' | null;
  satisfied: boolean;
  maxAgeMinutes: number;
}

export interface AdminCredentialRequestOptions {
  passkeyVerificationToken?: string;
}

export interface AdminUser {
  id: string;
  email?: string;
  name?: string;
  role: string;
  type: 'user' | 'service';
  providers?: string[];
  servicePurpose?: 'general' | 'bot';
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminApiKey {
  id: string;
  userId: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
  authorizationMode: 'full' | 'scoped';
  capabilities: string[];
}

export interface BotServiceSummary {
  service: AdminUser;
  credentials: AdminApiKey[];
}

export interface AdminOperationsStatus {
  version: string;
  commit: string | null;
  deploymentMode: string;
  processRole: string;
  migrationMode: string;
  ready: boolean;
  dependencies: Record<string, 'ready' | 'unavailable'>;
  observedAt: string;
}

export class AdminClient {
  constructor(private readonly transport: Transport) {}

  async createBotService(name: string, options: AdminCredentialRequestOptions = {}): Promise<BotServiceCredentialResponse> {
    return this.requestCredential('/admin/bot-services', { name }, options);
  }

  async listUsers(): Promise<AdminUser[]> {
    return this.getJson('/admin/users', 'Failed to list users');
  }

  async getUser(userId: string): Promise<AdminUser> {
    return this.getJson(`/admin/users/${encodeURIComponent(userId)}`, 'Failed to get user');
  }

  async createUser(input: {
    email?: string;
    name: string;
    provider: string;
    role: string;
    type: 'user' | 'service';
    servicePurpose?: 'general';
  }, options: AdminCredentialRequestOptions = {}): Promise<void> {
    await this.mutateVoid('/admin/users', 'POST', input, options, 'Failed to create user');
  }

  async setUserRole(userId: string, role: string, options: AdminCredentialRequestOptions = {}): Promise<void> {
    await this.mutateVoid(`/admin/users/${encodeURIComponent(userId)}`, 'PUT', { role }, options, 'Failed to update user role');
  }

  async deleteUser(userId: string, options: AdminCredentialRequestOptions = {}): Promise<void> {
    await this.mutateVoid(`/admin/users/${encodeURIComponent(userId)}`, 'DELETE', undefined, options, 'Failed to delete user');
  }

  async listAllowedUsers(): Promise<Array<{ email: string; addedBy: string; createdAt: string }>> {
    return this.getJson('/admin/allowed-users', 'Failed to list allowed users');
  }

  async addAllowedUser(email: string, options: AdminCredentialRequestOptions = {}): Promise<void> {
    await this.mutateVoid('/admin/allowed-users', 'POST', { email }, options, 'Failed to add allowed user');
  }

  async removeAllowedUser(email: string, options: AdminCredentialRequestOptions = {}): Promise<void> {
    await this.mutateVoid(`/admin/allowed-users/${encodeURIComponent(email)}`, 'DELETE', undefined, options, 'Failed to remove allowed user');
  }

  async getCredentialVerification(): Promise<AdminCredentialVerification> {
    return this.getJson('/admin/credential-verification', 'Failed to check credential verification');
  }

  async listApiKeys(): Promise<AdminApiKey[]> {
    return this.getJson('/admin/api-keys', 'Failed to list credentials');
  }

  async createApiKey(userId: string, name: string, options: AdminCredentialRequestOptions = {}): Promise<{ apiKey: string }> {
    return this.mutate('/admin/api-keys', 'POST', { userId, name }, options, 'Failed to create API key');
  }

  async listBotServices(): Promise<BotServiceSummary[]> {
    return this.getJson('/admin/bot-services', 'Failed to list bot services');
  }

  async deleteBotService(serviceUserId: string, options: AdminCredentialRequestOptions = {}): Promise<void> {
    await this.mutate(`/admin/bot-services/${encodeURIComponent(serviceUserId)}`, 'DELETE', undefined, options, 'Failed to delete bot service');
  }

  async listRecoveryRequests(options: AdminCredentialRequestOptions = {}): Promise<AccountAccessRecoveryStatus[]> {
    return this.getJson('/admin/recovery/access-requests', 'Failed to list recovery requests', options);
  }

  async approveRecoveryRequest(requestId: string, options: AdminCredentialRequestOptions = {}): Promise<void> {
    await this.mutateVoid(`/admin/recovery/access-requests/${encodeURIComponent(requestId)}/approve`, 'POST', undefined, options, 'Failed to approve recovery request');
  }

  async rejectRecoveryRequest(requestId: string, reason?: string, options: AdminCredentialRequestOptions = {}): Promise<void> {
    await this.mutateVoid(`/admin/recovery/access-requests/${encodeURIComponent(requestId)}/reject`, 'POST', { reason }, options, 'Failed to reject recovery request');
  }

  async getOperationsStatus(): Promise<AdminOperationsStatus> {
    return this.getJson('/admin/operations/status', 'Failed to get operations status');
  }

  async rotateBotServiceKey(serviceUserId: string, keyId: string, options: AdminCredentialRequestOptions = {}): Promise<BotServiceCredentialResponse> {
    return this.requestCredential(`/admin/bot-services/${encodeURIComponent(serviceUserId)}/rotate`, { keyId }, options);
  }

  async revokeApiKey(keyId: string, options: AdminCredentialRequestOptions = {}): Promise<void> {
    const response = await this.transport.request(`/admin/api-keys/${encodeURIComponent(keyId)}`, {
      method: 'DELETE',
      headers: this.createAssuranceHeaders(options),
    });
    if (!response.ok) throw await createApiClientError(response, 'Failed to revoke API key');
  }

  private async requestCredential(
    path: string,
    body: unknown,
    options: AdminCredentialRequestOptions,
  ): Promise<BotServiceCredentialResponse> {
    const response = await this.transport.request(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.createAssuranceHeaders(options),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw await createApiClientError(response, 'Failed to provision bot service credential');
    return await response.json();
  }

  private createAssuranceHeaders(options: AdminCredentialRequestOptions): Record<string, string> {
    return options.passkeyVerificationToken
      ? { 'x-passkey-verification-token': options.passkeyVerificationToken }
      : {};
  }

  private async getJson<T>(path: string, fallback: string, options: AdminCredentialRequestOptions = {}): Promise<T> {
    const response = await this.transport.request(path, {
      method: 'GET',
      headers: this.createAssuranceHeaders(options),
    });
    if (!response.ok) throw await createApiClientError(response, fallback);
    return await response.json();
  }

  private async mutate<T = void>(
    path: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body: unknown,
    options: AdminCredentialRequestOptions,
    fallback: string,
  ): Promise<T> {
    const response = await this.transport.request(path, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...this.createAssuranceHeaders(options),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw await createApiClientError(response, fallback);
    if (response.status === 204 || response.headers.get('content-length') === '0') return undefined as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  private async mutateVoid(
    path: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body: unknown,
    options: AdminCredentialRequestOptions,
    fallback: string,
  ): Promise<void> {
    const response = await this.transport.request(path, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...this.createAssuranceHeaders(options),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw await createApiClientError(response, fallback);
  }
}
