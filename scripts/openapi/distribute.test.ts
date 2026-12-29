import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { load } from 'js-yaml';
import { AVAILABLE_CLIENTS } from '@scalar/types/snippetz';

const root = fileURLToPath(new URL('../../', import.meta.url));
const site = join(root, 'docs/generated/api-reference');
const release = join(root, 'artifacts/openapi/release');

const names = ['openapi', 'voice-media-worker', 'code-tasks', 'code-worker', 'worker-health', 'cold-recovery-authority', 'cold-recovery-blob', 'fcm-preflight', 'mcp-gateway', 'cli-loopback', 'browser-startup'];

test('site and release contain identical, self-contained contracts with verifiable checksums', () => {
  const manifest = JSON.parse(readFileSync(join(release, 'openapi-manifest.json'), 'utf8'));
  assert.match(manifest.revision, /^[a-f0-9]{40}$/);
  assert.equal(manifest.files.length, names.length * 2);
  assert.deepEqual(manifest.files.map((file: { name: string }) => file.name).sort(),
    names.flatMap(name => [`${name}.json`, `${name}.yaml`]).sort());
  const sums: string[] = [];

  for (const file of manifest.files) {
    const bytes = readFileSync(join(release, file.name));
    assert.deepEqual(readFileSync(join(site, file.name)), bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256);
    sums.push(`${file.sha256}  ${file.name}\n`);
    const document = load(bytes.toString('utf8')) as { info: { version: string }; openapi: string };
    assert.equal(document.openapi, /^(browser-startup|cold-recovery-authority|cold-recovery-blob)\./.test(file.name) ? '3.1.0' : '3.1.1');
    if (file.name.startsWith('browser-startup.')) {
      assert.deepEqual(bytes, readFileSync(join(root, 'apps/workspace-executor/build/openapi', file.name)));
    }
    assert.equal(document.info.version, file.version);
    const references = [...JSON.stringify(document).matchAll(/"\$ref":"([^"]+)"/g)];
    assert(references.every((reference) => reference[1].startsWith('#/')));

    if (file.name.endsWith('.yaml')) {
      assert.deepEqual(document, JSON.parse(readFileSync(join(release, file.name.replace('.yaml', '.json')), 'utf8')));
    }
  }

  assert.equal(readFileSync(join(release, 'openapi-SHA256SUMS.txt'), 'utf8'), sums.join(''));
});

test('hosted reference uses local assets, all services and no request execution or stored credentials', () => {
  let configuration: Record<string, unknown> | undefined;

  runInNewContext(readFileSync(join(site, 'config.js'), 'utf8'), {
    Scalar: {
      createApiReference(selector: string, value: Record<string, unknown>) {
        assert.equal(selector, '#app');
        configuration = value;
      },
    },
  });

  assert(configuration);
  assert.equal(configuration.persistAuth, false);
  assert.equal(configuration.telemetry, false);
  assert.equal(configuration.proxyUrl, '');
  assert.equal(configuration.hideTestRequestButton, true);
  assert.equal(configuration.showDeveloperTools, 'never');
  const hidden = configuration.hiddenClients as string[];
  assert.deepEqual(AVAILABLE_CLIENTS.filter(client => !hidden.includes(client)).sort(), [
    'go/native', 'js/fetch', 'python/requests', 'shell/curl',
  ]);
  const servers = configuration.servers as Array<{ url: string }>;
  assert.equal(servers[0].url, 'https://gaia.example.com');
  const sources = configuration.sources as Array<{ url: string }>;
  assert.equal(sources.length, names.length);
  assert.deepEqual(Array.from(sources, source => source.url).sort(),
    names.map(name => `./${name}.json`).sort());

  for (const source of sources) {
    assert.match(source.url, /^\.\/[a-z-]+\.json$/);
    assert(readFileSync(join(site, source.url)).length > 0);
  }

  const html = readFileSync(join(site, 'index.html'), 'utf8');
  assert(html.includes("connect-src 'self'"));
  assert(html.includes('href="../docs/intro/"'));
  assert(html.includes('href="../docs/sdks/"'));
  assert(html.includes('src="./scalar.js"'));
  assert(html.includes('src="./config.js"'));
  assert(!html.includes('<script src="https://'));
  assert(readFileSync(join(site, 'SCALAR-LICENSE')).length > 0);
});
