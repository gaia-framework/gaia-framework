import { beforeEach, describe, expect, it, vi } from 'vitest';

const microsoftConfig = vi.hoisted(() => ({
  clientId: 'client', scopes: ['api.access'], redirectUri: 'https://admin.example/auth/callback', authority: '',
}));

vi.mock('@azure/msal-browser', () => ({
  PublicClientApplication: class {
    initialize() { return Promise.resolve(); }
  },
}));

vi.mock('../../config/config', () => ({
  config: microsoftConfig,
}));

import { presentMicrosoftAuthenticationError, resolveMicrosoftAuthority } from './msalClient';

beforeEach(() => { microsoftConfig.authority = ''; });

describe('Admin Microsoft authority', () => {
  const tenant = 'https://login.microsoftonline.com/example-tenant';

  it('uses the backend authority when the Admin override is empty', () => {
    expect(resolveMicrosoftAuthority(tenant)).toBe(tenant);
  });

  it('accepts a matching configured tenant', () => {
    microsoftConfig.authority = `${tenant}/`;
    expect(resolveMicrosoftAuthority(tenant)).toBe(tenant);
  });

  it('retains the configured fallback when the backend authority is unavailable', () => {
    microsoftConfig.authority = tenant;
    expect(resolveMicrosoftAuthority()).toBe(tenant);
  });

  it('blocks a common-authority override against a tenant-restricted backend with setup guidance', () => {
    microsoftConfig.authority = 'https://login.microsoftonline.com/common';
    let failure: unknown;
    try { resolveMicrosoftAuthority(tenant); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    expect(presentMicrosoftAuthenticationError(failure)).toEqual({
      code: 'msentra_configuration_error',
      message: expect.stringContaining('Check VITE_AUTHORITY'),
    });
  });

  it('does not accept missing or untrusted Microsoft authorities', () => {
    expect(() => resolveMicrosoftAuthority()).toThrow('Admin Microsoft sign-in configuration');
    expect(() => resolveMicrosoftAuthority('https://untrusted.example/tenant')).toThrow('Admin Microsoft sign-in configuration');
  });
});

describe('presentMicrosoftAuthenticationError', () => {
  it('returns stable administrator-consent guidance', () => {
    const result = presentMicrosoftAuthenticationError({
      errorCode: 'consent_required',
      message: 'provider response',
    });
    expect(result).toEqual({
      code: 'msentra_admin_consent_required',
      message: 'Your Microsoft organization requires an administrator to approve GAIA before this account can be used.',
    });
  });
});
