import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from './AuthService';
import { AdminUserService } from './AdminUserService';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@gaia-framework/browser-sdk', async importOriginal => ({
  ...(await importOriginal<typeof import('@gaia-framework/browser-sdk')>()),
  BrowserTransport: class { request = request; },
}));

describe('Admin allowlist request verification', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it.each(['addAllowedUser', 'removeAllowedUser'] as const)('preserves typed assurance errors from %s', async method => {
    request.mockResolvedValue(new Response(JSON.stringify({
      error: 'Verification required', code: 'assurance_required', details: { action: 'admin_allowlist_write' },
    }), { status: 403 }));
    const operation = new AdminUserService()[method]('preview@example.test');
    await expect(operation).rejects.toBeInstanceOf(ApiClientError);
    await expect(operation).rejects.toMatchObject({ code: 'assurance_required', details: { action: 'admin_allowlist_write' } });
  });

  it.each(['addAllowedUser', 'removeAllowedUser'] as const)('sends the verification header and original email from %s', async method => {
    request.mockResolvedValue(new Response(null, { status: 200 }));
    await new AdminUserService()[method]('preview@example.test', 'verified-proof');
    if (method === 'addAllowedUser') {
      expect(request).toHaveBeenCalledWith('/admin/allowed-users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-passkey-verification-token': 'verified-proof' },
        body: JSON.stringify({ email: 'preview@example.test' }),
      });
    } else {
      expect(request).toHaveBeenCalledWith('/admin/allowed-users/preview%40example.test', {
        method: 'DELETE',
        headers: { 'x-passkey-verification-token': 'verified-proof' },
      });
    }
  });
});
