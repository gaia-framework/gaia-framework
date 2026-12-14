import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { api, authorization, signIn, web } from './BrowserFixture.mjs';

export async function verifyDrafts(projectId: string, assistantId: string) {
  const browser = await puppeteer.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await signIn(page);
    await page.evaluateOnNewDocument(() => localStorage.setItem('defaultModel', 'openai/gpt-5.4-mini'));
    await page.setViewport({ width: 1240, height: 910 });
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') writes.push(new URL(r.url()).pathname);
    });
    const click = (name: string) =>
      page.locator('.insights-page ::-p-aria([name="' + name + '"][role="button"])').click();
    for (const scope of [
      { projectId, assistantId: null },
      { assistantId, projectId: null },
    ]) {
      const query = scope.projectId ? 'projectId=' + scope.projectId : 'assistantId=' + scope.assistantId;
      await page.goto(web.origin + '/insights?' + query, { timeout: 60000 });
      await click('Discuss with GAIA');
      await page.waitForSelector('.insight-discussion textarea');
      await click('Open new chat');
      await page.waitForFunction(
        () =>
          location.pathname.startsWith('/conversations/') &&
          Array.from(document.querySelectorAll('textarea')).some((t) => t.value.includes('Quoted context')),
      );
      const chat = await fetch(api + new URL(page.url()).pathname, { headers: { authorization } }).then((r) =>
        r.json(),
      );
      assert.equal(chat.fresh, false);
      assert.equal(chat.projectId ?? null, scope.projectId);
      assert.equal(chat.assistantId ?? null, scope.assistantId);
    }
    assert.equal(writes.filter((path) => path === '/api/v1/conversations').length, 2);
    assert.ok(!writes.includes('/api/v1/runs'));
    console.log('PASS opt-in drafts kept project-only and named assistant scope, no automatic Runs');
  } finally {
    await browser.close();
  }
}
