import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { centerAuthDemoPassword } from './centerAuthDemoPassword.ts';
import { launch } from 'puppeteer';

// Serve the built React assets at the disposable API origin. API calls still reach the real backend.
export async function checkMcpBrowser(base: string, cookie: string, executablePath: string, issuer: string, anyPublic: boolean) {
  const browser = await launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    const build = new URL('../../../../../apps/frontend/build/', import.meta.url);
    await browser.setCookie(...cookie.split('; ').map(item => {
      const index = item.indexOf('=');
      return { name: item.slice(0, index), value: item.slice(index + 1), domain: new URL(base).hostname, path: '/' };
    }));
    await page.setRequestInterception(true);
    page.on('request', async req => {
      const url = new URL(req.url());
      if (url.origin !== base || url.pathname.startsWith('/api/')) { await req.continue(); return; }
      if (url.pathname === '/env-config.js') {
        await req.respond({ contentType: 'application/javascript', body: 'window._env_=' + JSON.stringify({ VITE_API_BASE_URL: base, VITE_GAIA_AUTH_EMAIL_ENABLED: 'true' }) });
        return;
      }
      const asset = /^\/assets\/[a-zA-Z0-9_.-]+$/.test(url.pathname);
      if (!asset && req.resourceType() !== 'document') { await req.continue(); return; }
      const filename = asset ? url.pathname.slice(1) : 'index.html';
      const types: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css' };
      const contentType = types[extname(filename)] ?? 'text/html';
      await req.respond({ contentType, body: await readFile(new URL(filename, build)) });
    });
    await page.goto(base + '/integrations', { waitUntil: 'domcontentloaded' });
    const search = page.locator('.integration-search input');
    await search.fill('no matching service');
    await page.locator('::-p-text(No integrations match)').wait();
    await search.fill('profiles');
    await page.locator('#manage-mcp-integration').click();
    await page.locator('::-p-text(Add remote server)').click();
    assert.equal(page.url(), base + '/integrations/mcp');
    await page.locator('#mcp-label').fill('Browser proof');
    if (anyPublic) {
      assert.equal(await page.$('#mcp-origin'), null);
      await page.locator('#mcp-url').fill('https://learn.microsoft.com/api/mcp');
    } else {
      assert.equal(await page.$('#mcp-url'), null);
      assert(await page.$('#mcp-origin option:checked[value=""]'));
      assert(await page.$('#mcp-origin option[value="https://example.org"]'));
      assert.deepEqual(await page.select('#mcp-origin', 'https://learn.microsoft.com'), ['https://learn.microsoft.com']);
      await page.locator('#mcp-path').fill('/api/mcp');
    }
    await page.locator('#mcp-tools').fill('microsoft_docs_search');
    await page.locator('::-p-text(Save connection)').click();
    await page.locator('::-p-text(https://learn.microsoft.com/api/mcp)').wait();
    await page.locator('[aria-label="Remove Browser proof"]').click();
    await page.waitForSelector('[aria-label="Remove Browser proof"]', { hidden: true });
    await page.locator('::-p-text(Connect account)').click();
    await page.waitForSelector('form #email');
    assert.equal(new URL(page.url()).origin, issuer);
    await page.locator('#email').fill('alice@example.com');
    await page.locator('#password').fill(centerAuthDemoPassword(await page.content(), 'alice'));
    await page.locator('button[value="allow"]').click();
    await page.locator('::-p-text(Disconnect)').click();
    await page.locator('::-p-text(Connect account)').wait();
    assert.equal(page.url(), base + '/integrations/mcp');
    await page.locator('[aria-label="Back to integrations"]').click();
    await page.locator('#manage-mcp-integration').wait();
    console.log('Browser completed CenterAuth consent, returned to MCP servers, disconnected and navigated back.');
    console.log('A signed-in browser added and removed a personal MCP endpoint in the built React app.');
  } finally { await browser.close(); }
}
