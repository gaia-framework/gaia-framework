import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const origin = new URL(process.env.DOCS_URL);

async function get(path) {
  const response = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 200, path);
  return response;
}

const pages = [
  ['/docs/category/getting-started', 'Getting Started'],
  ['/docs/intro/', 'GAIA Framework'],
  ['/docs/using-gaia/gaia-code/', 'GAIA Code'],
  ['/docs/using-gaia/gaia-code-chrome/', 'Connect Chrome'],
  ['/docs/using-gaia/gaia-code-server/', 'Configure a GAIA Code server'],
  ['/docs/using-gaia/gaia-code-workspace/', 'Workspace operations'],
  ['/docs/using-gaia/gaia-code-speech/', 'GAIA Code speech and voice delegation'],
  ['/api-reference/', 'GAIA HTTP API reference'],
];
await Promise.all(pages.map(async ([path, expected]) => {
  const response = await get(path);
  assert.ok((await response.text()).includes(expected), path);
}));

for (const path of ['/docs/intro/index.md', '/docs/category/getting-started/index.md']) {
  const response = await get(path);
  assert.match(response.headers.get('content-type') ?? '', /^text\/(?:markdown|plain)\b/i, path);
  assert.match(await response.text(), /^# .+/u, path);
}

const manifest = await (await get('/api-reference/openapi-manifest.json')).json();
if (process.env.GITHUB_SHA) assert.equal(manifest.revision, process.env.GITHUB_SHA);

const services = [
  'openapi',
  'voice-media-worker',
  'code-tasks',
  'code-worker',
  'worker-health',
  'cold-recovery-authority',
  'cold-recovery-blob',
  'fcm-preflight',
  'mcp-gateway',
  'cli-loopback',
  'browser-startup',
];
for (const service of services) {
  for (const extension of ['json', 'yaml']) {
    const filename = service + '.' + extension;
    assert.ok(manifest.files.some(file => file.name === filename), filename);
  }
}

await Promise.all(manifest.files.map(async ({ name, sha256 }) => {
  assert.match(name, /^[a-z0-9-]+\.(json|yaml)$/);
  const response = await get('/api-reference/' + name);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, name);
  if (name === 'openapi.json') {
    const api = JSON.parse(bytes);
    assert.ok(api.paths['/api/v1/models'], name);
  }
}));
console.log('Verified deployed Docs deep links and OpenAPI downloads.');
