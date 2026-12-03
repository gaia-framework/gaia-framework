import { BrowserTransport } from '@gaia-framework/browser-sdk';
import type { GaiaAuthOptions } from '@gaia-framework/browser-sdk';
import type { AccountAccessRecoveryStatus } from '@gaia-framework/browser-sdk';
import { createApiClientError } from './AuthService';
import { config } from '../config/config';

export type { AccountAccessRecoveryStatus } from '@gaia-framework/browser-sdk';

export interface CreateAdminUserOptions {
  email?: string;
  role: 'admin' | 'owner' | 'user';
  name: string;
  provider: string;
  type: 'user' | 'service';
}

export class AdminUserService {
  private readonly transport: BrowserTransport;

  constructor(auth?: GaiaAuthOptions) {
    this.transport = new BrowserTransport({
      endpoint: `${config.apiBaseUrl}${config.apiBasePath}`,
      auth,
    });
  }

  async listPendingAccountAccessRecoveryApprovals(passkeyVerificationToken?: string): Promise<AccountAccessRecoveryStatus[]> {
    const response = await this.transport.request('/admin/recovery/access-requests', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(passkeyVerificationToken ? { 'x-passkey-verification-token': passkeyVerificationToken } : {}),
      },
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to load recovery approvals: ${response.status}`);
    }

    return await response.json();
  }

  async approveAccountAccessRecoveryRequest(requestId: string, passkeyVerificationToken?: string): Promise<{ message: string }> {
    const response = await this.transport.request(`/admin/recovery/access-requests/${requestId}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(passkeyVerificationToken ? { 'x-passkey-verification-token': passkeyVerificationToken } : {}),
      },
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to approve recovery request: ${response.status}`);
    }

    return await response.json();
  }

  async rejectAccountAccessRecoveryRequest(requestId: string, reason?: string, passkeyVerificationToken?: string): Promise<{ message: string }> {
    const response = await this.transport.request(`/admin/recovery/access-requests/${requestId}/reject`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(passkeyVerificationToken ? { 'x-passkey-verification-token': passkeyVerificationToken } : {}),
      },
      body: JSON.stringify({ reason }),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to reject recovery request: ${response.status}`);
    }

    return await response.json();
  }

  async getUsers() {
    const response = await this.transport.request('/admin/users', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to fetch users: ${response.status} ${error.error}`);
    }

    return await response.json();
  }

  async createUser(options: CreateAdminUserOptions) {
    const response = await this.transport.request('/admin/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(options),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to create user: ${response.status} ${error.error}`);
    }
  }

  async deleteUser(userId: string, passkeyVerificationToken?: string) {
    const response = await this.transport.request(`/admin/users/${userId}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        ...(passkeyVerificationToken ? { 'x-passkey-verification-token': passkeyVerificationToken } : {}),
      },
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to delete user: ${response.status}`);
    }
  }

  async getAllowedUsers() {
    const response = await this.transport.request('/admin/allowed-users', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });

    if (!response.ok) {
      throw new Error('Failed to fetch allowed users');
    }

    return await response.json();
  }

  async addAllowedUser(email: string, passkeyVerificationToken?: string) {
    const response = await this.transport.request('/admin/allowed-users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(passkeyVerificationToken ? { 'x-passkey-verification-token': passkeyVerificationToken } : {}),
      },
      body: JSON.stringify({ email }),
    });

    if (!response.ok) {
      throw await createApiClientError(response, 'Failed to allow user');
    }
  }

  async removeAllowedUser(email: string, passkeyVerificationToken?: string) {
    const response = await this.transport.request(`/admin/allowed-users/${encodeURIComponent(email)}`, {
      method: 'DELETE',
      headers: {
        ...(passkeyVerificationToken ? { 'x-passkey-verification-token': passkeyVerificationToken } : {}),
      },
    });

    if (!response.ok) {
      throw await createApiClientError(response, 'Failed to remove allowed user');
    }
  }
}
