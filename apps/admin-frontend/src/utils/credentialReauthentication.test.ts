import { describe, expect, it } from 'vitest';
import {
  ADMIN_CREDENTIAL_RETURN_ROUTE,
  createAdminCredentialReauthenticationUrl,
  getMicrosoftLoginPrompt,
  normalizeAdminPostLoginRedirect,
} from './credentialReauthentication';

describe('Admin credential reauthentication', () => {
  it('returns to API Keys without carrying a pending credential operation', () => {
    expect(ADMIN_CREDENTIAL_RETURN_ROUTE).toBe('/api-keys');
    expect(createAdminCredentialReauthenticationUrl()).toBe('/login?redirect=%2Fapi-keys&reauth=1');
  });

  it('supports an explicit Admin return route', () => {
    expect(createAdminCredentialReauthenticationUrl('/security')).toBe('/login?redirect=%2Fsecurity&reauth=1');
  });

  it('forces an interactive Microsoft login only for reauthentication', () => {
    expect(getMicrosoftLoginPrompt(new URLSearchParams('reauth=1'))).toBe('login');
    expect(getMicrosoftLoginPrompt(new URLSearchParams())).toBe('select_account');
  });

  it('accepts only local post-login routes', () => {
    expect(normalizeAdminPostLoginRedirect('/api-keys')).toBe('/api-keys');
    expect(normalizeAdminPostLoginRedirect('/api-keys?filter=bot#active')).toBe('/api-keys?filter=bot#active');
    expect(normalizeAdminPostLoginRedirect('//example.com/api-keys')).toBeNull();
    expect(normalizeAdminPostLoginRedirect('/\\\\evil.example/api-keys')).toBeNull();
    expect(normalizeAdminPostLoginRedirect('/api-keys\\settings')).toBeNull();
    expect(normalizeAdminPostLoginRedirect('https://example.com/api-keys')).toBeNull();
    expect(normalizeAdminPostLoginRedirect(null)).toBeNull();
  });
});
