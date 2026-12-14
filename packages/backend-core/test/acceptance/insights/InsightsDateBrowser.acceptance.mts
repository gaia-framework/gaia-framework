import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn, web } from './BrowserFixture.mjs';
import { api, root, waitFor } from './DisposableInsightsOwner.mts';

const model = 'openai/gpt-5.4-mini';
const path = root + '/preferences';
const url = web.origin + '/insights?view=settings';
const shots = process.env.GAIA_INSIGHTS_SHOTS;
const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
page.setDefaultTimeout(60000);
const screen = async (name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + '.png') as `${string}.png` });
};
const selector = '#insight-clarifyDates';
async function showControl() {
  await page.waitForSelector(selector);
  await page.$eval(selector, (e) =>
    e.closest('fieldset')?.scrollIntoView({ block: 'center', behavior: 'instant' }),
  );
}
async function change(enabled: boolean) {
  await page.goto(url);
  await showControl();
  assert.equal(await page.$eval(selector, (e) => (e as HTMLInputElement).checked), !enabled);
  await page.click(selector);
  await page.locator('.insights-page ::-p-aria([name="Save settings"][role="button"])').click();
  await waitFor(
    async () => ((await api(path)).clarifyDates === enabled ? true : undefined),
    'saved date setting',
  );
  await page.reload();
  await showControl();
  assert.equal(await page.$eval(selector, (e) => (e as HTMLInputElement).checked), enabled);
}
async function send(text: string) {
  await page.waitForSelector('textarea', { visible: true });
  await page.locator('textarea').filter((el) => el.clientWidth > 0).click();
  await page.keyboard.type(text);
  await page.locator('button[aria-label="Send message"]').click();
}
try {
  await signIn(page);
  await page.evaluateOnNewDocument(() => localStorage.setItem('defaultModel', 'openai/gpt-5.4-mini'));
  await page.setViewport({ width: 1430, height: 980 });
  await change(true);
  await screen('01-question-setting');
  await page.setViewport({ width: 390, height: 844 });
  await showControl();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await screen('02-question-setting-phone');
  await page.setViewport({ width: 1430, height: 980 });
  console.log('PASS save, reload and narrow layout');
  const { id } = await api('/conversations', { model, title: 'Observatory briefing', fresh: false });
  await page.goto(web.origin + '/conversations/' + id);
  await send('I will send the observatory report at 5 PM.');
  await page.waitForFunction(() => document.body.innerText.includes('Which day do you mean?'));
  await page.waitForSelector('button[aria-label="Send message"]');
  await screen('03-chat-question');
  await send('Tomorrow.');
  await page.waitForFunction(() => document.body.innerText.includes('Tomorrow.'));
  await page.waitForSelector('button[aria-label="Send message"]');
  console.log('PASS both owner messages sent in the same React conversation');
  await api('/memories/organize', { projectId: null });
  const item = await waitFor(
    async () =>
      (await api(root)).items.find((i: { evidence: { conversationId: string }[] }) =>
        i.evidence.some((e) => e.conversationId === id),
      ),
    'a commitment',
  );
  await page.goto(web.origin + '/insights/' + item.id);
  await page.locator('article .insight-evidence summary').click();
  const links = await page.$$eval('.insight-evidence li a', (els) =>
    els.map((e) => (e as HTMLAnchorElement).href),
  );
  assert.equal(links.length, 2);
  assert.equal(new Set(links).size, 2);
  for (const link of links) assert.ok(link.includes('/conversations/' + id + '?messageId='));
  await screen('04-confirmed-date-evidence');
  await change(false);
  await waitFor(
    async () => !(await api(root)).items.some((i: { id: string }) => i.id === item.id) || undefined,
    'withdrawal',
  );
  console.log('PASS two evidence links and withdrawal from settings');
} catch (error) {
  await screen('diagnostic');
  throw error;
} finally {
  await browser.close();
  const current = await api(path);
  if (current.clarifyDates) await api(path, { revision: current.revision, clarifyDates: false }, 'PATCH');
}
