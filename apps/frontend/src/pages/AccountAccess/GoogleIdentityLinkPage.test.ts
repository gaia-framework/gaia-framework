import { describe, expect, it } from 'vitest';
import { isValidLoopbackReturn } from './GoogleIdentityLinkPage';

describe('GoogleIdentityLinkPage loopback return validation', () => {
  const clientState = 'a'.repeat(43);

  it('accepts the exact WinUI Account Access callback with correlation state', () => {
    expect(isValidLoopbackReturn(
      `http://127.0.0.1:54321/account-access/callback?client_state=${clientState}`,
    )).toBe(true);
  });

  it.each([
    'http://localhost:54321/account-access/callback?client_state=' + clientState,
    'http://127.0.0.1:54321/callback?client_state=' + clientState,
    'http://127.0.0.1:54321/account-access/callback',
    `http://127.0.0.1:54321/account-access/callback?client_state=${clientState}&extra=1`,
    `https://127.0.0.1:54321/account-access/callback?client_state=${clientState}`,
  ])('rejects an unregistered callback: %s', value => {
    expect(isValidLoopbackReturn(value)).toBe(false);
  });
});
