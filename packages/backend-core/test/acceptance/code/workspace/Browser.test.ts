import assert from 'node:assert/strict';
import { test } from 'node:test';
import puppeteer from 'puppeteer';

const port = Number(process.env.GAIA_CODE_PREVIEW_PORT);

test(
  'desktop and narrow review survive reconnect and a reload during a real rerun',
  {
    skip: !port || process.env.GAIA_RUN_WORKSPACE_DOCKER_ACCEPTANCE !== 'true',
    timeout: 150_000,
  },
  async () => {
    assert(Number.isInteger(port) && port >= 1024 && port <= 65535);
    const browser = await puppeteer.launch({ headless: true });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      const home = 'http://127.0.0.1:' + port;
      const read = () =>
        page.evaluate(async () => {
          const response = await fetch('/api/v1/code/sessions', { headers: { 'X-Code-Preview': '1' } });
          const { sessions } = (await response.json()) as {
            sessions: Array<{ id: string; state: string; version: number; repository: string }>;
          };
          return sessions[0];
        });
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(home);
      await page.waitForSelector('.summary');
      const first = await read();
      assert.equal(first.repository, 'Calendar');
      assert.equal(first.state, 'review');
      await page.click('.right header button:nth-child(3)');
      await page.waitForSelector('#note:not([readonly])');
      await page.type('#note', 'Review the winter and summer cases.');
      await page.click('.notes button');
      await page.waitForFunction(
        () => document.querySelector('.notes [role=status]')?.textContent === 'Saved on this device',
      );
      await page.reload();
      await page.waitForSelector('.summary');
      await page.click('.right header button:nth-child(3)');
      await page.waitForSelector('#note:not([readonly])');
      assert.equal(
        await page.$eval('#note', (node) => (node as HTMLTextAreaElement).value),
        'Review the winter and summer cases.',
      );
      await page.click('[title="Light theme"]');
      await page.setViewport({ width: 375, height: 740 });
      await page.reload();
      await page.waitForSelector('.light .summary');
      await page.click('.summary button:first-child');
      await page.waitForSelector('.diff');
      assert(await page.evaluate('document.body.scrollWidth <= window.innerWidth'));
      await page.click('[title="Close review"]');
      await page.setOfflineMode(true);
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      await page.waitForSelector('[role=alert]');
      await page.setOfflineMode(false);
      await page.waitForSelector('.actions button:enabled');
      await page.click('.actions button');
      await page.waitForSelector('.actions button:disabled');
      await page.waitForSelector('.summary', { hidden: true });
      await page.reload();
      await page.waitForSelector('.actions button:enabled');
      const final = await read();
      assert.equal(final.id, first.id);
      assert.equal(final.version, first.version + 2);
      assert.equal(final.state, 'review');
      await page.click('.summary button:last-child');
      await page.waitForSelector('.right pre');
      assert.match(await page.$eval('.right pre', (element) => element.textContent ?? ''), /CHECK=passed/);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
