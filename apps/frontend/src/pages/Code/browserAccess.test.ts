import { describe, expect, it } from 'vitest';
import { accessMessage, trustedCodeOrigin } from '@gaia-framework/code-preview-client';

describe('GAIA Code sign-in', () => {
  it('accepts exact browser origins and limits plaintext to loopback', () => {
    expect(trustedCodeOrigin('https://code.example.test/')).toBe('https://code.example.test');
    expect(trustedCodeOrigin('http://127.0.0.1:3322')).toBe('http://127.0.0.1:3322');
    for (const invalid of [
      'http://remote.test',
      'null',
      '*',
      'file:///workspace',
      'https://user@example.test',
      'https://example.test/foreign',
      'https://example.test/#access',
      'https://example.test?redirect',
    ]) {
      expect(trustedCodeOrigin(invalid)).toBeUndefined();
    }
  });
  it('requires the expected window, origin, state and message type', () => {
    const origin = 'https://code.example.test',
      type = 'gaia.code.request',
      state = 'e319a06a-19b9-41df-aa13-75e7b62c48ec';
    const event = new MessageEvent('message', { source: window, origin, data: { type, state } });
    expect(accessMessage(event, window, origin, type)).toBe(state);
    expect(accessMessage(event, window, origin, 'gaia.code.response')).toBeUndefined();
    expect(accessMessage(event, window, 'https://other.test', type)).toBeUndefined();
    expect(accessMessage(event, null, origin, type)).toBeUndefined();
    expect(
      accessMessage(
        new MessageEvent('message', { source: window, origin, data: { type, state: 'bad' } }),
        window,
        origin,
        type,
      ),
    ).toBeUndefined();
  });
});
