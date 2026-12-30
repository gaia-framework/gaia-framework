import { test, expect } from 'vitest';
import { codeLink } from './handoff';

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
