import { test, expect } from 'vitest';
import { nativeCodeLink } from '@gaia-framework/code-preview-client';
import { codeLink } from './handoff';

test('native session links contain only an opaque id', () => {
  expect(nativeCodeLink('a-b_C')).toBe('gaia-code://session/a-b_C');
  for (const id of ['', 'x/y', 'x?host=server', 'x#token', 'a'.repeat(129), 'a%2Fb']) {
    expect(nativeCodeLink(id)).toBeUndefined();
    expect(codeLink('https://code.example', id)).toBeUndefined();
  }
});

test('only hands off an opaque task identifier to a configured HTTPS or loopback origin', () => {
  expect(codeLink('https://code.example', 'job_1')).toBe('https://code.example/?session=job_1');
  expect(codeLink('http://127.0.0.1:24564', 'abc')).toBe('http://127.0.0.1:24564/?session=abc');
  for (const s of [
    '',
    'http://insecure.example',
    'https://user@example.com',
    'https://example.com/?key=1',
    'javascript:alert()',
    'ftp://localhost',
  ])
    expect(codeLink(s, 'job')).toBeUndefined();
  expect(codeLink('https://code.example', 'x&token=foo')).toBeUndefined();
});
