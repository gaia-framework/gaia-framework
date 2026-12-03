import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, AuthService } from '../services/AuthService';
import { runAdminMutationWithPasskey } from './adminPasskeyVerification';

const { verifyFlow, supported } = vi.hoisted(() => ({ verifyFlow: vi.fn(), supported: vi.fn() }));
vi.mock('../services/AuthService', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/AuthService')>()), completePasskeyStepUpFlow: verifyFlow,
}));
vi.mock('../lib/auth/passkeys', () => ({ isPasskeySupported: supported, verifyWithPasskey: vi.fn() }));

describe('Admin mutation verification boundaries', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    supported.mockReturnValue(true);
    verifyFlow.mockResolvedValue({ verificationToken: 'proof' });
  });

  it.each([
    new Error('Ordinary server failure'),
    new ApiClientError('Different action', { code: 'assurance_required', details: { action: 'admin_credential_management' } }),
    new ApiClientError('API key disallowed', { code: 'assurance_required', details: { reason: 'api_key_disallowed' } }),
  ])('does not start verification for an unrelated or ineligible error: %s', async error => {
    const operation = vi.fn().mockRejectedValue(error);
    await expect(runAdminMutationWithPasskey(new AuthService(), 'admin_user_deletion', operation)).rejects.toBe(error);
    expect(operation).toHaveBeenCalledOnce();
    expect(verifyFlow).not.toHaveBeenCalled();
  });

  it('gives actionable guidance without retrying when the browser cannot verify passkeys', async () => {
    supported.mockReturnValue(false);
    const operation = vi.fn().mockRejectedValue(new ApiClientError('Verification required', { code: 'assurance_required' }));
    await expect(runAdminMutationWithPasskey(new AuthService(), 'admin_user_deletion', operation)).rejects.toThrow('Use a browser that supports passkeys');
    expect(operation).toHaveBeenCalledOnce();
    expect(verifyFlow).not.toHaveBeenCalled();
  });

  it('does not loop when the server rejects the verified retry', async () => {
    const error = new ApiClientError('Verification required', { code: 'assurance_required' });
    const operation = vi.fn().mockRejectedValue(error);
    await expect(runAdminMutationWithPasskey(new AuthService(), 'admin_user_deletion', operation)).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(2);
    expect(operation).toHaveBeenLastCalledWith('proof');
    expect(verifyFlow).toHaveBeenCalledOnce();
  });
});
