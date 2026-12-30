import { createHash } from 'node:crypto';
import { AVAILABLE_CLIENTS } from '@scalar/types/snippetz';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveExecutable } from '../lib/resolve-executable.js';
import './generate.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const site = join(root, 'docs/generated/api-reference');
const release = join(root, 'artifacts/openapi/release');
const revision = execFileSync(resolveExecutable('GIT_BINARY', 'git'), ['rev-parse', 'HEAD'], {
  cwd: root,
  shell: false,
  encoding: 'utf8',
}).trim();
const services = [
  { name: 'openapi', directory: 'packages/backend-core', label: 'Backend API' },
  { name: 'voice-media-worker', directory: 'packages/backend-core', label: 'Voice media worker (internal)' },
  { name: 'code-tasks', directory: 'packages/backend-core', label: 'GAIA Code tasks' },
  { name: 'code-worker', directory: 'packages/backend-core', label: 'GAIA Code worker (internal)' },
  { name: 'worker-health', directory: 'packages/backend-core', label: 'Worker health (internal)' },
  { name: 'cold-recovery-authority', directory: 'packages/backend-core', label: 'Cold recovery authority (private)' },
  { name: 'cold-recovery-blob', directory: 'packages/backend-core', label: 'Cold recovery Blob proxy (private)' },
  { name: 'fcm-preflight', directory: 'apps/backend', label: 'FCM preflight (operational)' },
  { name: 'mcp-gateway', directory: 'apps/mcp-gateway', label: 'MCP gateway (internal)' },
  { name: 'cli-loopback', directory: 'packages/cli-core', label: 'CLI loopback (local)' },
  { name: 'browser-startup', directory: 'apps/workspace-executor', label: 'Browser startup (instance-private loopback)' },
];

mkdirSync(site, { recursive: true });
mkdirSync(release, { recursive: true });

const files: Array<{ name: string; sha256: string; version: string }> = [];

for (const service of services) {
  const input = join(root, service.directory, 'build/openapi');
  const document = JSON.parse(readFileSync(join(input, `${service.name}.json`), 'utf8'));

  for (const extension of ['yaml', 'json']) {
    const name = `${service.name}.${extension}`;
    const bytes = readFileSync(join(input, name));

    for (const output of [site, release]) {
      writeFileSync(join(output, name), bytes);
    }

    files.push({ name, version: document.info.version, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
}

const manifest = `${JSON.stringify({ revision, files }, null, 2)}\n`;
const checksums = files.map((file) => `${file.sha256}  ${file.name}\n`).join('');

for (const output of [site, release]) {
  writeFileSync(join(output, 'openapi-manifest.json'), manifest);
  writeFileSync(join(output, 'openapi-SHA256SUMS.txt'), checksums);
}

for (const name of ['scalar.js', 'SCALAR-LICENSE']) {
  copyFileSync(join(root, 'packages/backend-core/build/openapi', name), join(site, name));
}

copyFileSync(join(root, 'docs/api-reference/index.html'), join(site, 'index.html'));

const exampleClients = new Set<string>(['shell/curl', 'js/fetch', 'python/requests', 'go/native']);
const configuration = {
  defaultHttpClient: { targetKey: 'shell', clientKey: 'curl' },
  hiddenClients: AVAILABLE_CLIENTS.filter(client => !exampleClients.has(client)),
  sources: services.map((service) => ({ url: `./${service.name}.json`, title: service.label, slug: service.name })),
  servers: [{ url: 'https://gaia.example.com', description: "Replace with this service's origin" }],
  persistAuth: false,
  telemetry: false,
  agent: { disabled: true },
  proxyUrl: '',
  hideTestRequestButton: true,
  hideClientButton: true,
  showDeveloperTools: 'never',
  showToolbar: 'never',
  withDefaultFonts: false,
};

writeFileSync(
  join(site, 'config.js'),
  `Scalar.createApiReference('#app', ${JSON.stringify(configuration, null, 2)});\n`,
);
console.log('Prepared the static API reference and release downloads from the generated service contracts.');
