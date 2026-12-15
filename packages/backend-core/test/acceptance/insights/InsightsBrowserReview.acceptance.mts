import assert from 'node:assert/strict';
import knex from 'knex';
import puppeteer from 'puppeteer';
import { api, root, fixture, waitFor } from './DisposableInsightsOwner.mts';
import { signIn, web } from './BrowserFixture.mjs';

const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename },
  useNullAsDefault: true,
});
const browser = await puppeteer.launch({ headless: true });
const statement = 'I will check the film archive inventory.';
let id: string | undefined;
try {
  assert.ok(!(await db('memories').where({ content: statement }).first()));
  await api('/memories', { memory: statement });
  const row = await db('memories').where({ content: statement }).first('id');
  assert.ok(row);
  id = row.id;
  await db('memories')
    .where({ id })
    .update({ createdAt: Date.now() - 3 * 86400000 });
  const page = await browser.newPage();
  await signIn(page);
  const button = (name: string) =>
    page.locator('.insights-page ::-p-aria([name="' + name + '"][role="button"])').setTimeout(30000);
  await page.setViewport({ width: 1280, height: 915 });
  await page.goto(web.origin + '/insights?view=history');
  await button('Review past commitments').click();
  await page.waitForSelector('.insight-past input', { visible: true });
  assert.equal(await page.$$eval('.insight-past input:checked', (items) => items.length), 0);
  await button('Cancel').click();
  await button('Review past commitments').click();
  await page
    .locator('.insight-past label')
    .filter((el) => Boolean(el.textContent?.includes('film archive inventory')))
    .click();
  await button('Add to inbox (1)').click();
  await page.waitForFunction(() =>
    document.querySelector('.insights-page')?.textContent?.includes('Added 1 to the inbox'),
  );
  const item = await waitFor(
    async () => (await api(root)).items.find((c: { summary: string }) => c.summary === statement),
    'import',
  );
  assert.deepEqual((item as { actions: string[] }).actions, []);
  await button('Settings').click();
  await button('Check activity').click();
  await page.waitForSelector('.insight-activity time');
  await page.waitForSelector('#insight-semantic');
  await page.click('#insight-semantic');
  assert.ok(await page.$eval('#insight-semantic', (el) => (el as HTMLInputElement).checked));
  await page.setViewport({ width: 395, height: 844 });
  await page.waitForSelector('.insight-view-select select', { visible: true });
  assert.ok(await page.$eval('#insight-semantic', (el) => (el as HTMLInputElement).checked));
  assert.equal(await page.$eval('.insights-page', (el) => el.scrollWidth - el.clientWidth), 0);
  console.log(
    'PASS React history preview, cancel, explicit import, diagnostics, semantic control and narrow layout',
  );
} finally {
  await browser.close();
  if (id) await api('/memories/' + id, {}, 'DELETE');
  await db.destroy();
}
