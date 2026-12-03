import { describe, expect, it, vi } from 'vitest';
import {
  createNativeAccountAccessResultUrl,
  isValidNativeAccountAccessReturn,
  replaceNativeAccountAccessLocation,
} from './nativeAccountAccessReturn';

describe('nativeAccountAccessReturn', () => {
  it('keeps the confirmed page available when automatic navigation requires a gesture', () => {
    const replace = vi.fn(() => { throw new DOMException('User gesture required', 'SecurityError'); });
    vi.stubGlobal('window', { location: { replace } });
    try {
      const target = 'com.gaiaframework.gaia:/account-access/callback?client_state=' + 'a'.repeat(43);
      expect(() => replaceNativeAccountAccessLocation(target)).not.toThrow();
      expect(replace).toHaveBeenCalledWith(target);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('accepts exact WinUI and same-origin Android callbacks', () => {
    expect(isValidNativeAccountAccessReturn(
      `http://127.0.0.1:54321/account-access/callback?client_state=${'a'.repeat(43)}`,
      'https://app.example.test',
    )).toBe(true);
    expect(isValidNativeAccountAccessReturn(
      'https://app.example.test/account-access/native/android/callback',
      'https://app.example.test',
    )).toBe(true);
  });

  it('rejects callback substitution and unsafe URL components', () => {
    for (const value of [
      'https://evil.example/account-access/native/android/callback',
      'http://app.example.test/account-access/native/android/callback',
      'https://app.example.test:444/account-access/native/android/callback',
      'https://app.example.test/account-access/native/android/callback?next=evil',
      'gaia://account-access',
    ]) {
      expect(isValidNativeAccountAccessReturn(value, 'https://app.example.test')).toBe(false);
    }
  });

  it('preserves the Apple transaction when returning from a hosted identity link', () => {
    const target = `com.gaiaframework.gaia:/account-access/callback?client_state=${'a'.repeat(43)}`;
    expect(isValidNativeAccountAccessReturn(target)).toBe(true);
    expect(createNativeAccountAccessResultUrl(target, 'google', 'success')).toBe(
      target + '&linkProvider=google&linkStatus=success',
    );
    for (const invalid of [target + '&next=x', target + '#x', target.slice(0, -1)]) {
      expect(isValidNativeAccountAccessReturn(invalid)).toBe(false);
    }
  });

  const state = 'a'.repeat(43);
  const hostedOrigin = 'https://web.example.test';
  const correlation = `client_state=${state}&native_mode=self_hosted`;

  it.each([
    'http://127.0.0.1:54321/account-access/callback',
    'https://connect.gaiaframework.com/account-access/native/android/callback',
  ])('preserves self-hosted correlation for %s', (base) => {
    const callback = `${base}?${correlation}`;
    const result = createNativeAccountAccessResultUrl(callback, 'google', 'success', undefined, undefined, hostedOrigin);
    expect(result).toBe(callback + '&linkProvider=google&linkStatus=success');
    for (const invalid of [callback + '&other=1', callback + '&client_state=' + state,
      callback + '&native_mode=self_hosted', callback.replace(state, 'bad')]) {
      expect(isValidNativeAccountAccessReturn(invalid, hostedOrigin)).toBe(false);
    }
    expect(isValidNativeAccountAccessReturn(hostedOrigin + '/account-access/native/android/callback?' + correlation, hostedOrigin)).toBe(false);
    expect(isValidNativeAccountAccessReturn('https://other.test/account-access/native/android/callback?' + correlation, hostedOrigin)).toBe(false);
  });

  it('adds only bounded result fields after validating the callback', () => {
    expect(createNativeAccountAccessResultUrl(
      'https://app.example.test/account-access/native/android/callback',
      'google',
      'success',
      undefined,
      undefined,
      'https://app.example.test',
    )).toBe('https://app.example.test/account-access/native/android/callback?linkProvider=google&linkStatus=success');
  });
});

it('returns verified iOS Account Access results to the signed callback with its original state', () => {
  const state = 's'.repeat(43);
  const base = 'https://chat.gaiaframework.com/account-access/native/ios/callback';
  const target = base + '?client_state=' + state;
  const site = 'https://self-hosted.example';
  expect(isValidNativeAccountAccessReturn(target, site)).toBe(true);
  expect(new URL(createNativeAccountAccessResultUrl(target, 'msentra', 'success', undefined, undefined, site)).searchParams.get('client_state')).toBe(state);
  for (const invalid of [target.replace('chat.gaiaframework.com', 'other.example'), target.replace('account-access', 'oauth'),
    target + '&client_state=' + state, target + '#fragment', target.replace(state, 'short')]) {
    expect(isValidNativeAccountAccessReturn(invalid, site)).toBe(false);
  }
});
