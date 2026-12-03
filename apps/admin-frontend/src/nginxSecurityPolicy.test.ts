import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

function readContentSecurityPolicy(): Map<string, string[]> {
  const template = readFileSync(resolve(process.cwd(), 'docker/nginx/frontend.conf.template'), 'utf8');
  const policy = template.match(/add_header Content-Security-Policy "([^"]+)" always;/)?.[1];
  expect(policy).toBeDefined();

  return new Map(
    policy!.split(';').map((directive) => {
      const [name, ...values] = directive.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

describe('admin frontend nginx Content-Security-Policy', () => {
  it('allows Cloudflare Turnstile scripts and challenge frames', () => {
    const directives = readContentSecurityPolicy();

    expect(directives.get('script-src')).toContain(TURNSTILE_ORIGIN);
    expect(directives.get('frame-src')).toContain(TURNSTILE_ORIGIN);
  });
});
