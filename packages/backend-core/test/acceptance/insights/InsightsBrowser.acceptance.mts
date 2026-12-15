import assert from 'node:assert/strict';
import puppeteer, { type Page } from 'puppeteer';
import { signIn, web } from './BrowserFixture.mjs';

function button(page: Page, name: string, region = '.insights-page') {
  return page.locator(region + ' ::-p-aria([name="' + name + '"][role="button"])').setTimeout(30000);
}

const browser = await puppeteer.launch({ headless: true });
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error instanceof Error ? error.name : 'pageerror'));
  await signIn(page);
  await page.setViewport({ width: 1440, height: 904 });
  await page.goto(web.origin + '/insights');
  const summary = '.insight-panel .insight-evidence summary';
  await page.waitForSelector(summary, { timeout: 60000 });
  await page.click(summary);
  await page.waitForSelector('.insight-evidence[open] li p', { visible: true });
  await button(page, 'Prepare a draft').click();
  await button(page, 'Confirm').click();
  await page.waitForFunction(() =>
    document.querySelector('.insights-page')?.textContent?.includes('Draft for review'),
  );
  for (const tab of ['Briefing', 'History', 'Settings']) {
    await button(page, tab, '.insight-toolbar').click();
    await page.waitForFunction(
      (value) => document.querySelector('.insight-toolbar [aria-pressed="true"]')?.textContent === value,
      {},
      tab,
    );
  }
  await button(page, 'Save settings').wait();
  await page.setViewport({ width: 395, height: 844 });
  await page.waitForSelector('.insight-view-select select', { visible: true });
  assert.equal(
    await page.$eval('.insight-view-select select', (el) => (el as HTMLSelectElement).value),
    'settings',
  );
  const overflow = await page.$eval('.insights-page', (el) => el.scrollWidth - el.clientWidth);
  assert.equal(overflow, 0);
  assert.deepEqual(errors, []);
  console.log('PASS React evidence, draft, confirmation, briefing, history and phone layout');
} finally {
  await browser.close();
}
