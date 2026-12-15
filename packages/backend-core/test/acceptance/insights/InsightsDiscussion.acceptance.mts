import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer';
import knex from 'knex';
import { fixture } from './DisposableInsightsOwner.mts';
import { api, authorization, signIn, web } from './BrowserFixture.mjs';

assert.ok(process.argv.includes('--disposable-owner'), 'Only run against a disposable local test account');

async function request(path: string, body?: object, expected = 200) {
  const res = await fetch(api + path, {
    method: body ? 'PATCH' : 'GET',
    headers: { authorization, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
  });
  assert.equal(res.status, expected, path);
  return res.json();
}
const prefs = '/me/insights/preferences';
const before = await request(prefs);
const status = await request('/me/insights/status');
assert.ok(status.modelRequestCeiling > 0);
assert.equal((await fetch(api + prefs)).status, 401);
for (const invalid of [-1, 1.1, 1001, null, '0'])
  await request(prefs, { revision: before.revision, dailyModelLimit: invalid }, 400);
const capped = await request(prefs, { revision: before.revision, dailyModelLimit: 1000 });
assert.equal(capped.dailyModelLimit, status.modelRequestCeiling);
const zero = await request(prefs, { revision: capped.revision, dailyModelLimit: 0 });
assert.equal(zero.dailyModelLimit, 0);
await request(prefs, { revision: before.revision, dailyModelLimit: 1 }, 409);
const legacy = await request(prefs, { revision: zero.revision, level: zero.level });
assert.equal(legacy.dailyModelLimit, 0);
console.log('PASS budget validation, authentication, stale writes and legacy PATCH');

const browser = await puppeteer.launch({ headless: true });
try {
  const page = await browser.newPage();
  await signIn(page);
  await page.evaluateOnNewDocument(() => localStorage.setItem('defaultModel', 'openai/gpt-5.4-mini'));
  await page.setViewport({ width: 1440, height: 940 });
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST') posts.push(new URL(r.url()).pathname);
  });
  const count = (key: string) => posts.filter((path) => path === '/api/v1/' + key).length;
  const click = (name: string) =>
    page.locator('.insights-page ::-p-aria([name="' + name + '"][role="button"])').click();
  await page.goto(web.origin + '/insights?view=settings', { timeout: 60000 });
  const limit = 'input[aria-describedby=insight-model-budget]';
  await page.waitForSelector(limit, { timeout: 60000 });
  assert.equal(await page.$eval(limit, (el) => (el as HTMLInputElement).value), '0');
  await page.click('#insight-enabled');
  await click('Cancel');
  await page.click('#insight-push');
  await click('Use inbox only');
  assert.deepEqual(await request(prefs), legacy);
  await page.locator(limit).fill('1');
  await click('Save settings');
  await page.waitForSelector('.insight-save[data-changed=false]');
  const saved = await request(prefs);
  assert.equal(saved.dailyModelLimit, 1);
  assert.equal(saved.push, false);
  assert.deepEqual(saved.sources, before.sources);
  console.log('PASS cancel disable, inbox only, sources and budget persisted');
  await click('Inbox');
  await click('Discuss with GAIA');
  await click('Cancel');
  assert.equal(count('conversations'), 0);
  await click('Discuss with GAIA');
  const editor = '.insight-discussion textarea';
  const text = await page.$eval(editor, (el) => (el as HTMLTextAreaElement).value);
  assert.match(text, /observatory briefing/);
  const edited = text.replace(
    'What should I check next?',
    'Suggest one next step in a single sentence. Do not use tools.',
  );
  await page.locator(editor).fill(edited);
  await click('Open new chat');
  await page.waitForFunction(
    () =>
      location.pathname.startsWith('/conversations/') &&
      Array.from(document.querySelectorAll('textarea')).some((t) => t.value.includes('one next step')),
  );
  assert.equal(count('conversations'), 1);
  assert.equal(count('runs'), 0);
  const chat = await request(new URL(page.url()).pathname);
  assert.equal(chat.fresh, false);
  assert.ok(!chat.projectId && !chat.assistantId);
  assert.equal(
    await page.evaluate(() => Array.from(document.querySelectorAll('textarea')).find((t) => t.value)?.value),
    edited,
  );
  console.log('PASS explicit new chat, exact draft and no automatic send');
  if (process.argv.includes('--send')) {
    const posted = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/runs' && r.request().method() === 'POST',
    );
    await page.locator('button[aria-label="Send message"]').click();
    const run = await (await posted).json();
    assert.ok(run.runId);
    for (let i = 0; i < 90; i++) {
      const state = await request('/runs/' + run.runId);
      const phase = state.status ?? state.run?.status;
      if (phase === 'completed') break;
      assert.ok(!['failed', 'cancelled'].includes(phase) && i < 89, 'Discussion did not finish');
      await sleep(1000);
    }
    assert.equal(count('runs'), 1);
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: fixture.filename, options: { readonly: true } },
      useNullAsDefault: true,
    });
    try {
      assert.ok(chat.id);
      assert.ok(await db('memory_learning').where({ enabled: true }).first());
      assert.equal(await db('memory_sources').where({ conversationId: chat.id }).first(), undefined);
    } finally {
      await db.destroy();
    }
    console.log('PASS one explicit Send, one completed Run, no quoted context in learning');
  }
} finally {
  await browser.close();
}
