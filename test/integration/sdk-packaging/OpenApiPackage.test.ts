import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { packWorkspace } from './packWorkspace.js';
import { load } from 'js-yaml';

const root = fileURLToPath(new URL('../../../', import.meta.url));

test(
  'packed OpenAPI entrypoint generates offline in a consumer without GAIA bootstrap',
  { timeout: 180_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-openapi-consumer-'));

    try {
      const archive = join(directory, 'backend-core.tgz');
      await packWorkspace(root, '@gaia-framework/backend-core', archive, 120_000);
      execFileSync('tar', ['-xzf', archive, '-C', directory], { windowsHide: true });

      const packed = join(directory, 'package');
      const reference = JSON.parse(await readFile(join(packed, 'build/openapi/openapi.json'), 'utf8'));
      assert.equal(reference.openapi, '3.1.1');
      assert((await readFile(join(packed, 'build/openapi/scalar.js'))).length > 100_000);
      assert.match(await readFile(join(packed, 'build/openapi/SCALAR-LICENSE'), 'utf8'), /MIT/);

      for (const name of ['openapi', 'voice-media-worker', 'code-tasks', 'code-worker', 'worker-health', 'cold-recovery-authority', 'cold-recovery-blob']) {
        await readFile(join(packed, `build/openapi/${name}.yaml`));
        await readFile(join(packed, `build/openapi/${name}.json`));
      }

      // Reuse installed locked dependencies offline; the backend itself is loaded only from its archive.
      await symlink(join(root, 'node_modules'), join(packed, 'node_modules'), 'junction');
      await mkdir(join(directory, 'node_modules/@gaia-framework'), { recursive: true });
      await symlink(packed, join(directory, 'node_modules/@gaia-framework/backend-core'), 'junction');
      await symlink(join(root, 'node_modules/zod'), join(directory, 'node_modules/zod'), 'junction');
      await writeFile(join(directory, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
      await writeFile(
        join(directory, 'consumer.js'),
        `
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';

const forbid = () => { throw new Error('Offline OpenAPI generation attempted network access'); };
net.Socket.prototype.connect = forbid;
http.request = forbid;
https.request = forbid;
globalThis.fetch = forbid;

const { z } = await import('zod');
const { createGaiaOpenApiDocument, jsonResponse, readSecurity, middlewareErrorResponses, writeOpenApiDocument } = await import('@gaia-framework/backend-core/openapi');
const document = createGaiaOpenApiDocument({
  apiBasePath: '/consumer/v2',
  info: { title: 'Consumer contract', version: '1.2.3' },
  extensions: [{
    id: 'widgets', mountPath: '/widgets',
    contract: { router: 'Widgets', paths: { '/': { get: {
      operationId: 'listConsumerWidgets', summary: 'List widgets', tags: ['Widgets'], security: readSecurity,
      responses: {
        200: jsonResponse(z.array(z.string()), 'Widgets', ['widget-1']),
        ...middlewareErrorResponses(400, 401, 500),
      },
    } } } },
  }],
});

assert.equal(document.openapi, '3.1.1');
assert.equal(document.info.version, '1.2.3');
assert(document.paths['/consumer/v2/models']);
assert.deepEqual(document.paths['/consumer/v2/widgets'].get.security, readSecurity);
assert.equal(document.paths['/consumer/v2/widgets'].get.responses[200].content['application/json'].schema.type, 'array');
assert(document.paths['/health/live']);
assert(document.paths['/consumer/v2/widgets'].get.responses[401].headers['WWW-Authenticate']);
writeOpenApiDocument('generated', 'consumer', document);
process.stdout.write(JSON.stringify({ title: document.info.title, paths: Object.keys(document.paths).length }));
`,
      );
      const output = execFileSync(process.execPath, ['consumer.js'], {
        cwd: directory,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 30_000,
        env: {
          ...process.env,
          GAIA_FRAMEWORK_CONFIG_DIR: join(directory, 'must-not-be-read'),
          GAIA_CONFIG: '{invalid config',
          NODE_ENV: 'production',
        },
      });
      assert.equal(JSON.parse(output).title, 'Consumer contract');
      const json = JSON.parse(await readFile(join(directory, 'generated/consumer.json'), 'utf8'));
      assert.deepEqual(load(await readFile(join(directory, 'generated/consumer.yaml'), 'utf8')), json);
      assert.equal(json.info.title, 'Consumer contract');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);


test('packed executor browser contract composes offline with its request codec', { timeout: 180_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-browser-openapi-consumer-'));
  try {
    const archive = join(directory, 'executor.tgz');
    await packWorkspace(root, '@gaia-framework/workspace-executor', archive, 120_000);
    execFileSync('tar', ['-xzf', archive, '-C', directory], { windowsHide: true, timeout: 30_000 });
    const packed = join(directory, 'package');
    const document = JSON.parse(await readFile(join(packed, 'build/openapi/browser-startup.json'), 'utf8'));
    assert.deepEqual(load(await readFile(join(packed, 'build/openapi/browser-startup.yaml'), 'utf8')), document);
    assert.deepEqual(document, JSON.parse(await readFile(join(root, 'apps/workspace-executor/build/openapi/browser-startup.json'), 'utf8')));
    await writeFile(join(directory, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    await writeFile(join(directory, 'consumer.js'), `
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import {readFileSync} from 'node:fs';
const forbid=()=>{throw new Error('Offline browser contract import started runtime or network access');};
net.Socket.prototype.connect=forbid;net.Server.prototype.listen=forbid;http.request=forbid;https.request=forbid;globalThis.fetch=forbid;
const {createBrowserStartupHttpDocument}=await import('./package/dist/isolated/workload/browser/BrowserStartupPage.openapi.js');
const codec=await import('./package/dist/isolated/workload/browser/requests/BrowserStartupAcknowledgement.js');
const document=createBrowserStartupHttpDocument();
assert.deepEqual(document,JSON.parse(readFileSync('./package/build/openapi/browser-startup.json','utf8')));
const example=document.paths['/ready/{nonce}'].post.requestBody.content['application/json'].example;
assert.equal(JSON.stringify(example),codec.BROWSER_STARTUP_ACKNOWLEDGEMENT_BYTES);
assert.deepEqual(codec.parseBrowserStartupAcknowledgement(Buffer.from(JSON.stringify(example))),example);
process.stdout.write(JSON.stringify(Object.keys(document.paths).sort()));
`);
    const output = execFileSync(process.execPath, ['consumer.js'], {
      cwd: directory, windowsHide: true, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, GAIA_FRAMEWORK_CONFIG_DIR: join(directory, 'must-not-be-read'), GAIA_CONFIG: '{invalid config' },
    });
    assert.deepEqual(JSON.parse(output), ['/ready/{nonce}', '/session/{nonce}']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
