import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn, web } from './BrowserFixture.mjs';
import { db, seed } from './ControlsFixture.mts';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';

const path = root + '/preferences';
const url = web.origin + '/insights?view=settings';
const shots = process.env.GAIA_INSIGHTS_SHOTS;
const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
page.setDefaultTimeout(60000);
const screen = async (name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + '.png') as `${string}.png` });
};

const byName = (name: string) =>
  page.locator('.insights-page ::-p-aria([name="' + name + '"][role="button"])');
async function save(shadow: boolean) {
  await page.click('#insight-shadow');
  await byName('Save settings').click();
  await waitFor(async () => (await api(path)).shadow === shadow || undefined, 'shadow saved');
}
try {
  const { id: userId } = await db('users').where({ email: fixture.email }).first('id');
  const before = await api(path);
  await api(path, { revision: before.revision, model: true }, 'PATCH');
  await seed(userId);
  await waitFor(
    async () =>
      (await api(root)).items.find((item: { actions: string[] }) => item.actions.includes('create_reminder')),
    'timed card',
  );
  await signIn(page);
  await page.setViewport({ width: 1300, height: 970 });
  await page.goto(url);
  await page.waitForSelector('#insight-shadow');
  await page.click('#insight-respectAvailability');
  await byName('1 hour').click();
  await save(true);
  const p = await api(path);
  assert.ok(p.respectAvailability && Date.parse(p.focusUntil) > Date.now());
  assert.equal((await api(root)).items.length, 0);
  await page.reload();
  await page.waitForSelector('#insight-shadow:checked');
  await screen('settings');
  await byName('Resume alerts').click();
  await page.click('#insight-respectAvailability');
  await save(false);
  assert.equal((await api(path)).focusUntil, null);
  await page.goto(web.origin + '/insights');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.insight-additional')].some((e) =>
      e.textContent?.includes('Create reminder'),
    ),
  );
  await page.evaluate(() =>
    [...document.querySelectorAll('.insight-additional')]
      .find((e) => e.textContent?.includes('Create reminder'))
      ?.querySelector('summary')
      ?.click(),
  );
  await byName('Create reminder').click();
  await page.waitForSelector('.insight-reminder select');
  await page.select('.insight-reminder select', 'before_15m');
  await page.$eval('.insight-reminder', (el) => el.scrollIntoView({ block: 'center' }));
  await screen('reminder');
  await byName('Preview reminder').click();
  const item = (await api(root)).items.find((i: { confirmedDueAt?: string }) => !!i.confirmedDueAt);
  const when = new Date(Date.parse(item.confirmedDueAt) - 900000).toISOString();
  await page.waitForSelector('.insight-parameters summary', { visible: true });
  const terms = await page.$eval(
    '.insight-review:has(.insight-parameters)',
    (el) => (el as HTMLElement).innerText,
  );
  assert.match(terms, /UTC/);
  assert.match(terms, /review and approve/);
  assert.match(terms, /Provider charges may apply/);
  assert.ok(!terms.includes('commitmentMemoryId'));
  await screen('preview');
  await page.click('.insight-parameters summary');
  const parameters = await page.$eval('.insight-parameters pre', (el) => JSON.parse(el.textContent ?? ''));
  assert.equal(parameters.schedule.dueAt, when);
  await page.click('.insight-parameters summary');
  await byName('Cancel').click();
  await page.waitForFunction(() => document.activeElement?.textContent === 'Create reminder');
  console.log('PASS live React focus, shadow, restoration and dated preview');
} catch (error) {
  await screen('diagnostic');
  throw error;
} finally {
  await browser.close();
  await db.destroy();
  const current = await api(path);
  if (current.shadow || current.focusUntil || current.respectAvailability)
    await api(
      path,
      { revision: current.revision, shadow: false, focusUntil: null, respectAvailability: false },
      'PATCH',
    );
}
