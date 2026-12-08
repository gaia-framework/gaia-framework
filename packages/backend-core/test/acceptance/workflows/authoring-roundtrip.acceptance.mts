import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { request as proxy } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import express from 'express';
import puppeteer, { type Page } from 'puppeteer';
import { GaiaFrameworkClient, type WorkflowDraftInput } from '@gaia-framework/node-sdk';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { chatLabel, designerLabel, workflowModel } from './WorkflowAuthoringFixture.ts';

type Backend = Awaited<ReturnType<typeof startSubagentBackendFixture>>;

const initialDraft: WorkflowDraftInput = {
  schemaVersion: 1,
  entry: 'input',
  nodes: [
    { id: 'input', kind: 'transform', label: 'Receive stock request', value: { from: 'input' } },
    { id: 'out', kind: 'output', label: 'Return stock', value: { from: 'step', nodeId: 'input' } },
  ],
  edges: [{ id: 'stock-result', from: 'input', outcome: 'success', to: 'out' }],
  layout: { input: { x: -24, y: 40 }, out: { x: 280, y: 40 } },
};

async function serveDesigner() {
  const dir = fileURLToPath(new URL('../../../../../apps/frontend/build/', import.meta.url));
  await access(join(dir, 'index.html'));
  let backendPort: number | undefined;
  const app = express();
  app.disable('x-powered-by');
  app.get('/env-config.js', (_request, response) => {
    const config = {
      VITE_GAIA_AUTH_EMAIL_ENABLED: 'true',
    };
    response.type('js').send('window._env_={...' + JSON.stringify(config) + ',VITE_API_BASE_URL:window.location.origin};');
  });
  app.use('/api/v1', (request, response) => {
    if (backendPort === undefined) {
      response.sendStatus(503);
      return;
    }
    const target = proxy({
      hostname: '127.0.0.1',
      port: backendPort,
      path: request.originalUrl,
      method: request.method,
      headers: request.headers,
    }, (upstream) => {
      response.writeHead(upstream.statusCode ?? 502, upstream.headers);
      upstream.pipe(response);
      response.on('close', () => upstream.destroy());
    });
    target.on('error', () => response.sendStatus(502));
    request.pipe(target);
  });
  app.get('/acceptance', (_request, response) => response.type('html').send('<title>Workflow acceptance</title>'));
  app.use(express.static(dir));
  app.get('/workflows/:id', (_request, response) => response.sendFile(join(dir, 'index.html')));
  const host = app.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const location = host.address();
  assert(location && typeof location === 'object');
  return {
    origin: 'http://127.0.0.1:' + location.port,
    pointAt(url: string) {
      const address = new URL(url);
      assert(address.hostname === '127.0.0.1' && address.protocol === 'http:' && address.port);
      backendPort = Number(address.port);
    },
    async close() {
      host.closeAllConnections();
      await new Promise<void>((resolve, reject) => host.close((error) => error ? reject(error) : resolve()));
    },
  };
}

async function sdkSession(fixture: Backend, origin: string) {
  const response = await fetch(fixture.base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web', origin },
    body: JSON.stringify(fixture.credentials),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  const { csrfToken } = await response.json();
  const client = new GaiaFrameworkClient({ endpoint: fixture.base + '/api/v1' });
  const headers = { cookie, 'x-gaia-csrf': csrfToken, 'x-gaia-client': 'gaia-web', origin };
  return { workflows: client.workflows, options: { headers } };
}

async function saveDesignerEdit(page: Page, fixture: Backend, origin: string, id: string) {
  await page.goto(origin + '/acceptance', { waitUntil: 'domcontentloaded' });
  const loginStatus = await page.evaluate(async (credentials) => {
    const response = await fetch('/api/v1/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
      body: JSON.stringify(credentials),
    });
    return response.status;
  }, fixture.credentials);
  assert.equal(loginStatus, 200);
  await page.goto(origin + '/workflows/' + id, { waitUntil: 'domcontentloaded' });
  const label = page.locator('::-p-aria(Step label[role="textbox"])').setTimeout(90_000);
  try {
    await label.fill(designerLabel);
  } catch (error) {
    const state = await page.evaluate(() => ({
      path: location.pathname,
      status: [...document.querySelectorAll('main,[role=status]')].map((e) => e.textContent?.slice(-250)),
      scripts: [...document.scripts].map((e) => new URL(e.src, location.href).pathname).slice(-5),
      headings: [...document.querySelectorAll('h1,h2,h3,[role=alert]')].map((e) => e.textContent?.slice(0, 150)),
      fields: [...document.querySelectorAll('label')].map((e) => e.textContent?.slice(0, 60)),
    }));
    throw new Error('The stock designer did not expose the step label: ' + JSON.stringify(state), { cause: error });
  }
  const saved = page.waitForResponse((r) => r.url().endsWith('/workflows/' + id + '/draft') && r.request().method() === 'PUT');
  await page.locator('::-p-aria(Save draft[role="button"])').click();
  return saved;
}

async function editInChat(fixture: Backend, id: string) {
  const chat = await fixture.request('/conversations', { title: 'Collaborative inventory draft', model: workflowModel });
  assert.equal(chat.status, 200);
  const run = await fixture.request('/runs', {
    conversationId: chat.value.id,
    model: workflowModel,
    tools: [{ name: 'get_workflow' }, { name: 'update_workflow' }],
    content: [{ type: 'text', text: 'Update workflow ' + id + ' after the designer save.' }],
    providerStreamingEnabled: true,
  });
  assert.ok([200, 202].includes(run.status));
  const runId = String(run.value.runId ?? run.value.id);
  const end = Date.now() + 90_000;
  while (Date.now() < end) {
    const { value } = await fixture.request('/runs/' + runId);
    if (value.status === 'completed') {
      const events = await fixture.readEvents(runId);
      assert.ok(events.includes('get_workflow') && events.includes('update_workflow'));
      return runId;
    }
    assert.ok(!['failed', 'cancelled'].includes(String(value.status)), 'Chat edit ended in ' + value.status);
    await delay(200);
  }
  throw new Error('Timed out waiting for the two registered chat tools');
}

async function qualify() {
  const site = await serveDesigner();
  let fixture: Backend | undefined;
  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
  try {
    fixture = await startSubagentBackendFixture({ workflowAuthoringQualification: true, frontendBaseUrl: site.origin });
    site.pointAt(fixture.base);
    const { workflows, options } = await sdkSession(fixture, site.origin);
    const created = await workflows.create({ name: 'Shared inventory draft', draft: initialDraft }, options);
    browser = await puppeteer.launch({
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH,
      headless: true,
      pipe: true,
      protocolTimeout: 30_000,
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 920 });
    page.setDefaultTimeout(20_000);
    page.on('pageerror', (error) => console.error('React runtime error:', error instanceof Error ? error.message : String(error)));
    page.on('requestfailed', (r) => console.error('Browser request failed:', new URL(r.url()).pathname, r.failure()?.errorText));
    page.on('response', (r) => {
      if (r.status() >= 400) console.error('Browser HTTP response:', r.status(), new URL(r.url()).pathname);
    });
    const saved = await saveDesignerEdit(page, fixture, site.origin, created.id);
    assert.equal(saved.status(), 200);
    assert.equal(saved.request().headers()['if-match'], '"' + created.revision + '"');
    const fromDesigner = await workflows.get(created.id, options);
    assert.equal(fromDesigner.revision, created.revision + 1);
    assert.equal(fromDesigner.draft.nodes.find((node) => node.id === 'input')?.label, designerLabel);
    const runId = await editInChat(fixture, created.id);
    const final = await workflows.get(created.id, options);
    assert.equal(final.revision, fromDesigner.revision + 1);
    assert.equal(final.publishedVersion, null);
    assert.deepEqual(final.draft, {
      ...fromDesigner.draft,
      nodes: fromDesigner.draft.nodes.map((node) => node.id === 'out' ? { ...node, label: chatLabel } : node),
    });
    assert.deepEqual(final.draft.layout, initialDraft.layout);
    assert.deepEqual(final.draft.edges, initialDraft.edges);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('::-p-text(' + chatLabel + ')').setTimeout(90_000).wait();
    const receipt = {
      workflowId: final.id,
      sdkRevision: created.revision,
      designerRevision: fromDesigner.revision,
      chatRevision: final.revision,
      runId,
      designerLabel,
      chatLabel,
      publishedVersion: final.publishedVersion,
      layoutPreserved: true,
      edgesPreserved: true,
      designerReadBack: true,
      tools: ['get_workflow', 'update_workflow'],
      provider: 'Deterministic local GAIA provider',
    };
    console.log(JSON.stringify(receipt));
  } finally {
    if (browser) {
      const owned = browser.process();
      const shutdown = setTimeout(() => owned?.kill(), 6_000);
      try {
        await browser.close();
      } finally {
        clearTimeout(shutdown);
      }
    }
    await fixture?.close();
    await site.close();
  }
}

await qualify();
