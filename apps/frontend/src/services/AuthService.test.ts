import { describe, expect, it, vi } from 'vitest';
import { ApiClientError, AuthService } from './AuthService';
import { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';

describe('AuthService', () => {
  it.beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('synchronizes the shared client before a protected mutation after another tab signs in', async () => {
    let csrfToken = 'old-session';
    const tokens: Array<string | null> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/session')) return Response.json({ csrfToken, expiresIn: 900 });
      expect(url).toBe('https://api.example.test/v1/auth/sessions/other-session');
      const actual = new Headers(init?.headers).get('X-GAIA-CSRF');
      tokens.push(actual);
      return new Response(null, { status: actual === csrfToken ? 204 : 403 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = new GaiaFrameworkClient({ endpoint: 'https://api.example.test/v1', auth: { session: { mode: 'cookies', clientId: 'gaia-web' } } });
    const service = new AuthService(client);
    try {
      await service.revokeSession('other-session');
      csrfToken = 'new-tab-session';

      await service.synchronizeBrowserSession();
      await service.revokeSession('other-session');

      expect(tokens).toEqual(['old-session', 'new-tab-session']);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      client.clearAuth();
    }
  });

  it('treats 403 logout responses as an already-invalid session', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({ csrfToken: 'csrf-token', expiresIn: 900 }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: vi.fn().mockResolvedValue({ error: 'Account is unavailable because deletion is pending or completed' }),
      }));

    const service = new AuthService();

    await expect(service.logout()).resolves.toBeUndefined();
  });

  it('treats a missing browser session during CSRF bootstrap as already logged out', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: vi.fn().mockResolvedValue({ error: 'Unauthorized' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new AuthService();

    await expect(service.logout()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/auth/session'),
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('still throws on non-auth logout failures', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({ csrfToken: 'csrf-token', expiresIn: 900 }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: vi.fn().mockResolvedValue({ error: 'Internal server error' }),
      }));

    const service = new AuthService();

    await expect(service.logout()).rejects.toThrow('Error during logout: 500 Internal server error');
  });

  it('surfaces backend auth messages for Microsoft login failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: vi.fn().mockResolvedValue({ error: 'This account is scheduled for deletion. Use the recovery link sent to your email to restore access.' }),
    }));

    const service = new AuthService();

    await expect(service.loginWithMsal('msal-access-token')).rejects.toThrow(
      'This account is scheduled for deletion. Use the recovery link sent to your email to restore access.'
    );
  });

  it('preserves Turnstile challenge metadata for forgot-password failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: vi.fn().mockResolvedValue({
        message: 'Additional verification is required before another password reset email can be sent.',
        code: 'turnstile_required',
        details: {
          provider: 'turnstile',
          siteKey: 'site-key',
          action: 'forgot_password',
        },
      }),
    }));

    const service = new AuthService();

    try {
      await service.forgotPassword('user@example.com');
      throw new Error('Expected forgotPassword to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiClientError);
      expect((error as ApiClientError).code).toBe('turnstile_required');
      expect((error as ApiClientError).details).toEqual({
        provider: 'turnstile',
        siteKey: 'site-key',
        action: 'forgot_password',
      });
    }
  });

  it('consumes a Google redirect result without bootstrapping a browser session', async () => {
    const result = {
      kind: 'error' as const,
      code: 'google_account_not_allowed',
      message: 'This Google account is not allowed for this GAIA deployment.',
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue(result),
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new AuthService();

    await expect(service.consumeGoogleRedirectResult()).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/auth/google/redirect-result'),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      }),
    );
  });

  it('completes CLI OAuth authorization with the active bearer token', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({ csrfToken: 'csrf-token', expiresIn: 900 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({ redirectTo: 'http://127.0.0.1:49152/callback?code=code&state=state' }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const service = new AuthService();
    const result = await service.completeCliOAuthAuthorization({
      client_id: 'gaia-cli',
      response_type: 'code',
      redirect_uri: 'http://127.0.0.1:49152/callback',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
      scope: 'cli',
      state: 'state',
    }, 'access-token');

    expect(result.redirectTo).toBe('http://127.0.0.1:49152/callback?code=code&state=state');
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('/auth/session'),
      expect.objectContaining({ credentials: 'include' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/oauth/authorize/complete'),
      expect.objectContaining({
        method: 'POST',
      }),
    );
    const headers = new Headers(fetchMock.mock.calls[1][1].headers);
    expect(headers.get('Authorization')).toBe('Bearer access-token');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('X-GAIA-CSRF')).toBe('csrf-token');
  });
});
