import { describe, expect, it, vi } from 'vitest';

const initialize = vi.hoisted(() => vi.fn());

vi.mock('@azure/msal-browser', () => ({
  PublicClientApplication: class {
    initialize = initialize;
  },
}));

vi.mock('../../config/config', () => ({
  config: { clientId: 'client', scopes: ['api.access'] },
}));

import { ensureMsalInitialized, presentMicrosoftAuthenticationError } from './msalClient';

it('shares initialization and starts a fresh attempt after a failed one', async () => {
  initialize.mockRejectedValueOnce(new Error('init failed')).mockResolvedValueOnce(undefined);
  const first = ensureMsalInitialized();
  expect(ensureMsalInitialized()).toBe(first);
  await expect(first).rejects.toThrow('init failed');
  await ensureMsalInitialized();
  await ensureMsalInitialized();
  expect(initialize).toHaveBeenCalledTimes(2);
});

describe('presentMicrosoftAuthenticationError', () => {
  it('classifies cancellation without exposing provider diagnostics', () => {
    expect(presentMicrosoftAuthenticationError({ errorCode: 'user_cancelled', message: 'provider detail' }))
      .toEqual({ code: 'authentication_canceled', message: 'Microsoft sign-in was canceled.' });
  });

  it('classifies administrator consent without echoing AADSTS text', () => {
    const result = presentMicrosoftAuthenticationError(new Error('AADSTS65001 sensitive provider response'));
    expect(result.code).toBe('msentra_admin_consent_required');
    expect(result.message).not.toContain('AADSTS');
  });

  it('uses a bounded generic message for unknown failures', () => {
    const result = presentMicrosoftAuthenticationError(new Error('raw provider failure'));
    expect(result).toEqual({
      code: 'msentra_invalid_credential',
      message: 'Microsoft could not complete authentication. Try again or contact your GAIA administrator.',
    });
  });
});
