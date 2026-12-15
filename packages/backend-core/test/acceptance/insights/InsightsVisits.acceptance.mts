import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { api, authorization, signIn, web } from './BrowserFixture.mjs';

async function review(path: string, body?: unknown, status = 200) {
  const response = await fetch(api + '/me/insights' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
  });
  assert.equal(response.status, status, path);
  return response.json();
}

const browser = await puppeteer.launch({ headless: true });
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await signIn(page);
  const button = (name: string) =>
    page.locator('.insights-page ::-p-aria([name="' + name + '"][role="button"])');
  async function screenshot(name: string) {
    const path = process.env.GAIA_INSIGHTS_SHOTS;
    if (path) await page.screenshot({ path: join(path, name + '.png') as `${string}.png` });
    assert.equal(await page.$eval('.insights-page', (el) => el.scrollWidth - el.clientWidth), 0);
  }
  async function header(path: string) {
    await page.goto(web.origin + '/' + path);
    await page.waitForSelector('.workspace-heading__icon', { timeout: 60_000 });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    return page.$eval('.workspace-heading__icon', (el) => {
      const { x, y } = el.getBoundingClientRect();
      return [x, y];
    });
  }
  await page.setViewport({ width: 1440, height: 940 });
  const baseline = await header('knowledge');
  const actual = await header('insights');
  console.log('Header icon position', baseline, actual);
  actual.forEach((value, i) => assert.ok(Math.abs(value - baseline[i]) < 1));
  const before = await review('/preferences');
  await button('Why was GAIA quiet?').click();
  await page.waitForSelector('.insight-simulator');
  await page.evaluate(() => {
    for (const field of document.querySelectorAll<HTMLInputElement>('.insight-simulator input[type=time]'))
      field.value = '00:00';
    const toast = document.querySelector<HTMLInputElement>('input[name=toast]')!;
    if (!toast.checked) toast.click();
  });
  await page.select('.insight-simulator select[name="level"]', 'proactive');
  await button('Preview changes').click();
  await page.waitForSelector('.insight-comparison');
  const counts = await page.$$eval('.insight-comparison tbody tr:first-child td', (cells) =>
    cells.map((cell) => cell.textContent),
  );
  assert.deepEqual(counts, ['0', '1']);
  assert.deepEqual(await review('/preferences'), before);
  await screenshot('Quiet');
  await page.setViewport({ width: 390, height: 844 });
  await page.waitForSelector('.insight-view-select select', { visible: true });
  await screenshot('Quiet-narrow');
  await page.setViewport({ width: 1440, height: 940 });
  await button('Since my last visit').click();
  await page.waitForSelector('.insight-visit');
  const changes = await review('/catch-up');
  assert.ok(changes.checkpoint, 'A new fixture with an unreviewed item is required');
  await button('Mark updates reviewed').wait();
  await screenshot('Updates');
  await page.click('.insight-evidence summary');
  await page.click('.insight-open-chat[href^="/insights/"]');
  await page.waitForSelector('.insight-revisions');
  await page.locator('::-p-aria([name="Back to updates"][role="link"])').click();
  await button('Mark updates reviewed').wait();
  assert.equal((await review('/catch-up')).checkpoint, changes.checkpoint);
  const item = await review('/' + changes.items[0].id);
  assert.ok(item.revisions.length > 0);
  const start = Date.now();
  const payload = { checkpoint: changes.checkpoint };
  await review('/catch-up/acknowledge', payload);
  await page.waitForFunction(
    () => document.querySelector('.insight-visit')?.textContent?.includes('caught up'),
    { timeout: 9000 },
  );
  console.log('External acknowledgement to visible update in ms', Date.now() - start);
  await review('/catch-up/acknowledge', payload, 409);
  const after = await review('/' + item.id);
  assert.equal(after.revision, item.revision);
  assert.equal(after.read, item.read);
  assert.equal((await review('/catch-up')).items.length, 0);
  await button('Inbox').click();
  await page.waitForSelector('.insight-evidence summary');
  await page.click('.insight-evidence summary');
  await page.click('.insight-open-chat[href^="/insights/"]');
  await page.waitForSelector('.insight-revisions');
  await page.click('.insight-evidence summary');
  await page.click('.insight-revisions summary');
  await screenshot('Evidence');
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('userSettings', JSON.stringify({ theme: 'light' }));
  });
  const light = await header('insights?view=quiet');
  light.forEach((n, i) => assert.ok(Math.abs(n - baseline[i]) < 1));
  await page.waitForSelector('.insights-page.light .insight-simulator');
  await screenshot('Light');
  assert.deepEqual(errors, []);
  console.log(
    'PASS header, quiet simulation, updates, external invalidation, stale page rejection, unchanged inbox and history',
  );
} finally {
  await browser.close();
}
