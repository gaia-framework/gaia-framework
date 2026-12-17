import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { api as base, logout, signIn, web } from './BrowserFixture.mjs';
import { api, root } from './DisposableInsightsOwner.mts';

const url = web.origin + '/insights?view=goals';
const route = root + '/continuity';
const initial = await api(route);
assert.equal(initial.goals.length, 1, 'Seed a disposable goal and a suggested link');
const browser = await puppeteer.launch({ headless: true });
const context = await browser.createBrowserContext();
const page = await context.newPage();
const errors: string[] = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.setDefaultTimeout(60000);
async function toggle(label: string) {
  const locator = page.locator('.situation-details summary').filter((el) => !!el.textContent);
  await locator.wait();
  const handle = await page.waitForFunction(
    (text) =>
      Array.from(document.querySelectorAll('.situation-details summary')).find((s) =>
        s.textContent?.includes(text),
      ),
    {},
    label,
  );
  await handle.evaluate((el) => (el as HTMLElement).click());
}
async function change(label: string, kind: string) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === base + route && r.request().method() === 'POST'),
    page.locator('::-p-aria([name="' + label + '"][role="button"])').click(),
  ]);
  assert.equal(response.status(), 200);
  const current = await api(route);
  assert.equal(current.situations[0].links[0].relationship, kind);
  await page.reload();
  await page.waitForSelector('.situation-details');
}
try {
  await signIn(page);
  await page.setViewport({ width: 1450, height: 1060 });
  await page.goto(url);
  await page.waitForSelector('.situation-details');
  await toggle('Manage links');
  const typed = initial.situations[0].links[0].itemRevision !== undefined;
  if (typed) await page.select('.situation-link select', 'blocks');
  await change('Link to goal', 'confirmed');
  if (typed) {
    assert.equal((await api(route)).situations[0].links[0].relation, 'blocks');
    await toggle('Linked updates');
    await page.select('.situation-link select', 'supports');
    await change('Save relationship', 'confirmed');
    assert.equal((await api(route)).situations[0].links[0].relation, 'supports');
  }
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => {
      const settings = JSON.parse(localStorage.getItem('userSettings') ?? '{}');
      localStorage.setItem('userSettings', JSON.stringify({ ...settings, theme: t }));
    }, theme);
    await page.goto(url);
    await page.waitForSelector('.insights-page.' + theme + ' .situation-details');
    await toggle('Linked updates');
    await toggle('History');
    for (const width of [1450, 390]) {
      await page.setViewport({ width, height: width > 500 ? 1060 : 844 });
      await page.evaluate(() =>
        document.querySelector('.situation-details')?.scrollIntoView({ block: 'center' }),
      );
      await new Promise((resolve) => setTimeout(resolve, 350));
      assert(
        await page.evaluate(() =>
          Array.from(document.querySelectorAll('.situation-details')).every(
            (e) => e.scrollWidth <= e.clientWidth + 1,
          ),
        ),
      );
      if (process.env.GAIA_INSIGHTS_SHOTS)
        await page.screenshot({
          path: join(
            process.env.GAIA_INSIGHTS_SHOTS,
            'situation-' + theme + '-' + width + '.png',
          ) as `${string}.png`,
        });
    }
  }
  await change('Exclude from goal', 'excluded');
  await toggle('Manage links');
  await change('Restore matching', 'suggested');
  assert.deepEqual(errors, []);
  console.log('PASS React links, persistence, history, both themes and widths');
} catch (error) {
  console.error(
    errors.slice(-4),
    page.url().split('?')[0],
    await page.evaluate(() => document.body.innerText.slice(-310)),
  );
  throw error;
} finally {
  try {
    await logout(page);
  } finally {
    await browser.close();
  }
}
