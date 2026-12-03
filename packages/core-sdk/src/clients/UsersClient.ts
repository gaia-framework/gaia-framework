import { Transport } from '../transport';
import { createApiClientError } from './AuthClient';
import type {
  AccountAccessRecoveryStatus,
  CurrentUser,
  DuplicateAccountSummary,
  StreamUserEventsResult,
  UserEvent,
  UserEventStreamHandlers,
  UserInstructionsPreference,
  AccountEmailChangeStatus,
  RequestAccountEmailChange,
  AccountEmailChangeConfirmationResult,
} from '../models/users';
import type { RequestOptions } from '../types';

export interface UserEventsRequestOptions extends RequestOptions {
  after?: number;
}

export class UsersClient {
  constructor(protected readonly transport: Transport) {}

  async registerUser(email: string, password: string) {
    const response = await this.transport.request('/users/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`User registration failed: ${response.status} ${error.error}`);
    }

    return await response.json();
  }

  async requestAccountDeletion(
    input: { confirmationText: string; currentPassword?: string; verificationToken?: string; passkeyVerificationToken?: string; totpVerificationToken?: string },
    token?: string,
  ): Promise<{ message: string; scheduledFor: string }> {
    const response = await this.transport.request('/users/me/deletion/request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to request account deletion: ${response.status}`);
    }

    return await response.json();
  }

  async recoverAccount(token: string): Promise<{ message: string }> {
    const response = await this.transport.request('/users/recover', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to recover account: ${response.status}`);
    }

    return await response.json();
  }

  async resendRecoveryEmail(email: string, turnstileToken?: string): Promise<{ message: string }> {
    const response = await this.transport.request('/users/recover/resend', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, turnstileToken }),
    });

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to resend recovery email: ${response.status}`);
    }

    return await response.json();
  }

  async requestAccountAccessRecovery(
    input: { email: string; recoveryType: AccountAccessRecoveryStatus['recoveryType'] },
  ): Promise<{ message: string }> {
    const response = await this.transport.request('/users/recover-access/request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to start account access recovery: ${response.status}`);
    }

    return await response.json();
  }

  async getAccountAccessRecoveryStatus(token: string): Promise<AccountAccessRecoveryStatus> {
    const response = await this.transport.request('/users/recover-access/status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to load account access recovery status: ${response.status}`);
    }

    return await response.json();
  }

  async completeAccountAccessRecovery(token: string, newPassword: string): Promise<{ message: string }> {
    const response = await this.transport.request('/users/recover-access/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token, newPassword }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to complete account access recovery: ${response.status}`);
    }

    return await response.json();
  }

  async cancelAccountAccessRecovery(token: string): Promise<{ message: string }> {
    const response = await this.transport.request('/users/recover-access/cancel', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to cancel account access recovery: ${response.status}`);
    }

    return await response.json();
  }

  async getDuplicateAccountSummary(token?: string): Promise<{ summary: DuplicateAccountSummary }> {
    const response = await this.transport.request('/users/me/resolve-duplicate/summary', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to load duplicate account summary: ${response.status}`);
    }
    return await response.json();
  }

  async resolveDuplicateAccount(
    input: { confirmationText: string; currentPassword?: string; verificationToken?: string; passkeyVerificationToken?: string; totpVerificationToken?: string },
    token?: string,
  ): Promise<{ summary: DuplicateAccountSummary }> {
    const response = await this.transport.request('/users/me/resolve-duplicate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    }, token);
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to resolve duplicate account: ${response.status}`);
    }
    return await response.json();
  }

  async getMe(token?: string): Promise<CurrentUser | null> {
    const response = await this.transport.request('/users/me', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok && response.status !== 401) {
      const error = await response.json();
      throw new Error(`Failed to get user info: ${response.status} ${error.error}`);
    }

    if (response.status === 401) {
      return null;
    }

    return await response.json();
  }

  async getAccountEmailChangeStatus(token?: string): Promise<AccountEmailChangeStatus> {
    const response = await this.transport.request('/users/me/account-email-change', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    }, token);
    if (!response.ok) {
      throw await createApiClientError(response, `Failed to load account email change status: ${response.status}`);
    }
    return await response.json();
  }

  async requestAccountEmailChange(
    input: RequestAccountEmailChange,
    token?: string,
  ): Promise<AccountEmailChangeStatus> {
    const response = await this.transport.request('/users/me/account-email-change', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }, token);
    if (!response.ok) {
      throw await createApiClientError(response, `Failed to request account email change: ${response.status}`);
    }
    return await response.json();
  }

  async resendAccountEmailChange(token?: string): Promise<AccountEmailChangeStatus> {
    const response = await this.transport.request('/users/me/account-email-change/resend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }, token);
    if (!response.ok) {
      throw await createApiClientError(response, `Failed to resend account email confirmation: ${response.status}`);
    }
    return await response.json();
  }

  async cancelAccountEmailChange(token?: string): Promise<void> {
    const response = await this.transport.request('/users/me/account-email-change', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
    }, token);
    if (!response.ok) {
      throw await createApiClientError(response, `Failed to cancel account email change: ${response.status}`);
    }
  }

  async confirmAccountEmailChange(token: string): Promise<AccountEmailChangeConfirmationResult> {
    const response = await this.transport.request('/users/account-email-change/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) {
      throw await createApiClientError(response, `Failed to confirm account email change: ${response.status}`);
    }
    return await response.json();
  }

  async getCustomInstructions(options?: RequestOptions): Promise<UserInstructionsPreference> {
    const response = await this.transport.request('/users/me/preferences/instructions', {
      method: 'GET',
    }, options?.token);

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to load custom instructions: ${response.status}`);
    }

    return await response.json();
  }

  async replaceCustomInstructions(
    instructions: string | null,
    options?: RequestOptions,
  ): Promise<UserInstructionsPreference> {
    const response = await this.transport.request('/users/me/preferences/instructions', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      body: JSON.stringify({ instructions }),
    }, options?.token);

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to save custom instructions: ${response.status}`);
    }

    return await response.json();
  }

  async streamMeEvents(
    handlers: UserEventStreamHandlers = {},
    options?: UserEventsRequestOptions,
  ): Promise<StreamUserEventsResult> {
    const query = typeof options?.after === 'number' ? `?after=${options.after}` : '';

    const response = await this.transport.request(`/users/me/events${query}`, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        ...(options?.headers || {}),
      },
      signal: options?.signal,
    }, options?.token);

    if (!response.ok) {
      const error = new Error(`Failed to open user event stream: ${response.status} ${response.statusText}`) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }

    if (!response.body) {
      throw new Error('No SSE response body returned for user event stream');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let lastSequence: number | undefined;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        const rawEvents = buffer.split('\n\n');
        buffer = rawEvents.pop() || '';

        for (const rawEvent of rawEvents) {
          const parsed = this.parseSseEvent(rawEvent);
          if (!parsed.event || !parsed.data) {
            continue;
          }

          const event = parsed.data as UserEvent;
          lastSequence = parsed.sequence ?? event.sequence;

          await handlers.onEvent?.(event);

          if (parsed.event === 'conversation.metadata.updated') {
            await handlers.onConversationUpdated?.(event);
          }

          if (parsed.event === 'conversation.deleted') {
            await handlers.onConversationDeleted?.(event);
          }

          if (parsed.event === 'notification.created') {
            await handlers.onNotificationCreated?.(event);
          }

          if (parsed.event === 'notification.updated') {
            await handlers.onNotificationUpdated?.(event);
          }

          if (parsed.event === 'notification.all_read') {
            await handlers.onNotificationAllRead?.(event);
          }

          if (parsed.event === 'notification.read') {
            await handlers.onNotificationRead?.(event);
          }

          if (parsed.event === 'notification.unread') {
            await handlers.onNotificationUnread?.(event);
          }

          if (parsed.event === 'notification.archived') {
            await handlers.onNotificationArchived?.(event);
          }

          if (parsed.event === 'notification.deleted') {
            await handlers.onNotificationDeleted?.(event);
          }
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // no-op
      }
    }

    return { lastSequence };
  }

  async unlinkIdentity(identityId: string, token?: string, passkeyVerificationToken?: string): Promise<void> {
    const response = await this.transport.request(`/users/me/identities/${encodeURIComponent(identityId)}`, {
      method: 'DELETE',
      headers: {
        ...(passkeyVerificationToken ? { 'x-passkey-verification-token': passkeyVerificationToken } : {}),
      },
    }, token);

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to unlink identity: ${response.status}`);
    }
  }

  async revokeAuthenticator(authenticatorId: string, token?: string): Promise<void> {
    const response = await this.transport.request(`/users/me/authenticators/${authenticatorId}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to revoke authenticator: ${response.status}`);
    }
  }

  async updateAuthenticatorNickname(authenticatorId: string, nickname?: string, token?: string): Promise<CurrentUser> {
    const response = await this.transport.request(`/users/me/authenticators/${authenticatorId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ nickname }),
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to update authenticator nickname: ${response.status}`);
    }

    return await response.json();
  }

  async addEmailSignInMethod(email: string, password: string, token?: string): Promise<void> {
    const response = await this.transport.request('/users/me/email-sign-in-method', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to add email sign-in method: ${response.status}`);
    }
  }

  async changePassword(currentPassword: string, newPassword: string, token?: string): Promise<{ message: string }> {
    const response = await this.transport.request('/users/me/password/change', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ currentPassword, newPassword }),
    }, token);

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to change password: ${response.status}`);
    }

    return await response.json();
  }

  async updateProfileName(name: string, token?: string): Promise<CurrentUser> {
    const response = await this.transport.request('/users/me/profile', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name }),
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to update profile: ${response.status}`);
    }

    return await response.json();
  }

  
  async getApiKeys() {
    const response = await this.transport.request('/users/me/api-keys', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to fetch API keys: ${response.status} ${error.error}`);
    }

    return await response.json();
  }

  async createApiKey(name: string) {
    const response = await this.transport.request('/users/me/api-keys', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to create API key: ${response.status} ${error.error}`);
    }

    return await response.json();
  }

  async revokeApiKey(id: string): Promise<void> {
    const response = await this.transport.request(`/users/me/api-keys/${id}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to revoke API key: ${response.status} ${error.error}`);
    }
  }

  private parseSseEvent(rawEvent: string): {
    event?: string;
    data?: unknown;
    sequence?: number;
  } {
    const lines = rawEvent.split('\n');
    let event: string | undefined;
    let data = '';
    let sequence: number | undefined;

    for (const line of lines) {
      if (line.startsWith(':') || !line.trim()) {
        continue;
      }

      if (line.startsWith('event:')) {
        event = line.slice('event:'.length).trim();
        continue;
      }

      if (line.startsWith('id:')) {
        const parsedSequence = Number(line.slice('id:'.length).trim());
        if (Number.isFinite(parsedSequence)) {
          sequence = parsedSequence;
        }
        continue;
      }

      if (line.startsWith('data:')) {
        data += line.slice('data:'.length).trim();
      }
    }

    if (!data) {
      return { event, sequence };
    }

    return {
      event,
      sequence,
      data: JSON.parse(data),
    };
  }
}

export { UsersClient as UserService };
