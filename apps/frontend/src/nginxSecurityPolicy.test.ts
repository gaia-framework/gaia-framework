import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

function readNginxTemplate(): string {
  return readFileSync(resolve(process.cwd(), 'docker/nginx/frontend.conf.template'), 'utf8');
}

function readContentSecurityPolicy(): Map<string, string[]> {
  const template = readNginxTemplate();
  const policy = template.match(/add_header Content-Security-Policy "([^"]+)" always;/)?.[1];
  expect(policy).toBeDefined();

  return new Map(
    policy!.split(';').map((directive) => {
      const [name, ...values] = directive.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

describe('frontend nginx Content-Security-Policy', () => {
  it('permits WebAssembly only on the fingerprinted companion worker', () => {
    const template = readNginxTemplate();
    const map = template.match(/map \$uri \$companion_worker_wasm\s*\{\s*default "";\s*~(\S+) " 'wasm-unsafe-eval'";\s*\}/);
    expect(map).toBeTruthy();
    const worker = new RegExp(map![1]);
    expect(worker.test('/assets/renderer.worker-CEsZlj_V-1.js')).toBe(true);
    for (const path of ['/', '/index.html', '/assets/main.js', '/assets/renderer.worker.js',
      '/assets/renderer.worker-abc.js.map', '/assets/rendererXworker-abc.js', '/other/renderer.worker-abc.js']) {
      expect(worker.test(path)).toBe(false);
    }
    expect(template.match(/'wasm-unsafe-eval'/g)).toHaveLength(1);
    expect(template).not.toContain("'unsafe-eval'");
    expect(readContentSecurityPolicy().get('script-src')).toContain("'self'$companion_worker_wasm");
  });

  it('allows Cloudflare Turnstile scripts and challenge frames', () => {
    const directives = readContentSecurityPolicy();

    expect(directives.get('script-src')).toContain(TURNSTILE_ORIGIN);
    expect(directives.get('frame-src')).toContain(TURNSTILE_ORIGIN);
  });
});

describe('frontend nginx asset delivery', () => {
  it('keeps Android callback queries out of referrers and cached HTML', () => {
    const template = readNginxTemplate();

    expect(template).toContain('map $request_uri $android_return_referrer_policy');
    expect(template).toContain('no-referrer "no-store";');
    expect(template).toContain('add_header Referrer-Policy $android_return_referrer_policy always;');
  });

  it('compresses text assets and caches only fingerprinted build assets immutably', () => {
    const template = readNginxTemplate();

    expect(template).toMatch(/\bgzip on;/);
    expect(template).toMatch(/\bgzip_vary on;/);
    expect(template).toContain('~^/assets/ "public, max-age=31536000, immutable";');
    expect(template).toContain('/index.html "no-cache";');
    expect(template).toContain('/env-config.js "no-store";');
    expect(template).toContain('add_header Cache-Control $frontend_cache_control always;');
  });
});

describe('authentication traffic in proxy access logs', () => {
  it.each([
    '../admin-frontend/docker/nginx/frontend.conf.template',
    '../../infra/compose/distributed/nginx.conf',
  ])('records only request metadata in %s', file => {
    const config = readFileSync(resolve(process.cwd(), file), 'utf8');
    const format = config.match(/^\s*log_format\s+(\w+)\s+([^;]+);/m);
    expect(format).toBeTruthy();
    const [, name, fields] = format!;
    expect(fields.match(/\$\w+/g)).toEqual([
      '$remote_addr', '$time_local', '$request_method', '$server_protocol',
      '$status', '$body_bytes_sent', '$request_time',
    ]);
    const enabledLogs = Array.from(config.matchAll(/^\s*access_log\s+([^;]+);/gm), match => match[1])
      .filter(directive => directive !== 'off');
    expect(enabledLogs).toEqual([`/var/log/nginx/access.log ${name}`]);
  });
});

describe('frontend nginx access logging', () => {
  it('logs signed media as a route label and only includes safe request fields', () => {
    const template = readNginxTemplate();
    expect(template).toMatch(/map \$uri \$frontend_log_path\s*\{\s*default "-";\s*~\*\/media\/content\/ "\/media\/content\/\[redacted\]";\s*\}/);
    const format = template.match(/log_format frontend_access '([^']+)';/)?.[1];
    expect(format?.match(/\$\w+/g)).toEqual([
      '$remote_addr', '$time_local', '$request_method', '$frontend_log_path',
      '$server_protocol', '$status', '$body_bytes_sent', '$request_time',
    ]);
    expect(template).toContain('access_log /var/log/nginx/access.log frontend_access;');
  });
});

describe('frontend nginx WebSocket delivery', () => {
  it('forwards client session and device upgrades on a shared UI/API origin', () => {
    const block = readNginxTemplate().split('    location ').find(value => value.includes('proxy_set_header Upgrade'));
    expect(block).toBeDefined();
    const pattern = new RegExp(block!.split(' ')[1]);
    for (const path of ['/session', '/local-agent', '/bot', '/runner', '/live', '/realtime/transcriptions']) {
      expect(pattern.test(path)).toBe(true);
    }
    expect(pattern.test('/sessions')).toBe(false);
    expect(block).toContain('proxy_set_header Connection "upgrade";');
  });
});
