import assert from 'node:assert/strict';
import puppeteer, { type Page } from 'puppeteer';
import { signIn, web } from './BrowserFixture.mjs';

const browser = await puppeteer.launch({ headless: true });
const label = 'observatory briefing';
const card = '.insights-page article';

function button(page: Page, name: string) {
  return page.locator('.insights-page ::-p-aria([name="' + name + '"][role="button"])');
}

async function open(page: Page, view: string) {
  await signIn(page);
  await page.goto(web.origin + '/insights?view=' + view);
  await page.waitForSelector('.insights-page .insight-toolbar');
}

async function visible(page: Page, expected: boolean) {
  await page.waitForFunction(
    (selector, fragment, show) => {
      const found = Array.from(document.querySelectorAll(selector)).some((el) =>
        el.textContent?.includes(fragment),
      );
      return found === show;
    },
    { polling: 'mutation', timeout: 15000 },
    card,
    label,
    expected,
  );
}

try {
  const inbox = await browser.newPage();
  const actions = await browser.newPage();
  await inbox.bringToFront();
  await open(inbox, 'inbox');
  await visible(inbox, true);
  await actions.bringToFront();
  await open(actions, 'inbox');
  await visible(actions, true);
  const target = await actions.evaluateHandle(
    (selector, fragment) =>
      Array.from(document.querySelectorAll(selector)).find((e) => e.textContent?.includes(fragment)),
    card,
    label,
  );
  const element = target.asElement();
  assert.ok(element);
  const options = await element.$('select[aria-label="More actions"]');
  assert.ok(options);
  await options.select('snooze:5');
  await visible(inbox, false);
  await button(actions, 'History').click();
  await visible(actions, true);
  await button(actions, 'Undo').click();
  await visible(inbox, true);
  console.log('PASS two tabs, five-minute snooze, History and Undo before the polling interval');
} finally {
  await browser.close();
}
