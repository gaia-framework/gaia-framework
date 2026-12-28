import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const backend = createRequire(new URL('../../../../packages/backend-core/package.json', import.meta.url));
const { default: puppeteer } = await import(pathToFileURL(backend.resolve('puppeteer')).href);
const origins = ['https://*/*', 'http://127.0.0.1/*'];
let browser;

before(async () => {
  browser = await puppeteer.launch({ headless: true });
});

after(async () => {
  await browser?.close();
});

// Mock the extension APIs, including the consent result. No real Chrome profile,
// permissions, native bridge or system clipboard is accessed in these tests.
async function fixture(t) {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.evaluateOnNewDocument((sites) => {
    const state = (window.qa = { accepted: true, stored: false, grants: [], calls: [] });
    Object.defineProperty(window.chrome, 'runtime', {
      value: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getManifest: () => ({ optional_host_permissions: sites }),
      },
    });
    window.chrome.storage = {
      local: {
        get: async () => ({ connectFromChat: state.stored }),
        set: async ({ connectFromChat }) => {
          if (state.failWrite && connectFromChat) throw new Error('Test write error');
          state.stored = connectFromChat;
          state.calls.push('stored ' + connectFromChat);
        },
      },
      onChanged: { addListener() {} },
    };
    window.chrome.permissions = {
      request: async ({ origins }) => {
        state.calls.push('request');
        if (state.accepted) state.grants = [...origins];
        return state.accepted;
      },
      contains: async ({ origins }) => origins.every((site) => state.grants.includes(site)),
      getAll: async () => ({ origins: state.grants }),
      remove: async ({ origins }) => {
        state.calls.push('remove');
        if (state.revocationFailed) {
          state.grants = state.grants.slice(0, 1);
          return false;
        }
        state.grants = state.grants.filter((site) => !origins.includes(site));
        return true;
      },
      onRemoved: {
        addListener(fn) {
          state.revoked = fn;
        },
      },
    };
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          state.copied = value;
        },
      },
    });
  }, origins);
  await page.goto(new URL('../chat/options.html', import.meta.url).href);
  await page.waitForSelector('#connect:enabled', { timeout: 3000 });
  return page;
}

test('requires an explicit gesture and clears both the local preference and site grants', async (t) => {
  const page = await fixture(t);
  assert.deepEqual(await page.evaluate(() => window.qa.calls), []);
  await page.focus('#connect');
  await page.keyboard.press('Space');
  assert.deepEqual(await page.evaluate(() => window.qa.grants), origins);
  assert.equal(await page.$eval('#connect', (el) => el.ariaChecked), 'true');
  await page.click('#connect');
  assert.equal(await page.$eval('#connect', (el) => el.ariaChecked), 'false');
  assert.deepEqual(await page.evaluate(() => window.qa.grants), []);
  assert.deepEqual(await page.evaluate(() => window.qa.calls), [
    'request',
    'stored true',
    'stored false',
    'remove',
  ]);
});

test('declined access and failed persistent consent leave chat disabled', async (t) => {
  const page = await fixture(t);
  for (const accepted of [false, true]) {
    await page.evaluate((allow) => {
      window.qa.accepted = allow;
      window.qa.failWrite = true;
    }, accepted);
    await page.click('#connect');
    assert.deepEqual(await page.evaluate(() => window.qa.grants), []);
    assert.equal(await page.evaluate(() => window.qa.stored), false);
    assert.equal(await page.$eval('#connect', (el) => el.ariaChecked), 'false');
  }
});

test('revoking one origin in Chrome turns off chat and removes the other', async (t) => {
  const page = await fixture(t);
  await page.click('#connect');
  await page.evaluate(() => {
    window.qa.grants.pop();
    window.qa.revoked();
  });
  assert.equal(await page.evaluate(() => window.qa.stored), false);
  assert.deepEqual(await page.evaluate(() => window.qa.grants), []);
  assert.equal(await page.$eval('#connect', (el) => el.ariaChecked), 'false');
});

test('an incomplete revocation leaves chat disabled and retries without reenabling', async (t) => {
  const page = await fixture(t);
  await page.click('#connect');
  await page.evaluate(() => {
    window.qa.revocationFailed = true;
  });
  await page.click('#connect');
  assert.equal(await page.evaluate(() => window.qa.stored), false);
  assert.equal(await page.$eval('#state', (el) => el.textContent), 'Check access');
  await page.evaluate(() => {
    window.qa.revocationFailed = false;
  });
  await page.click('#connect');
  assert.deepEqual(await page.evaluate(() => window.qa.grants), []);
  assert.equal(await page.$eval('#connect', (el) => el.ariaChecked), 'false');
  assert.equal(await page.evaluate(() => window.qa.calls.filter((event) => event === 'request').length), 1);
});

test('the extension ID can be copied and the controls fit compact windows', async (t) => {
  const page = await fixture(t);
  for (const width of [320, 420, 720, 1200]) {
    await page.setViewport({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.click('#copy');
  assert.equal(await page.evaluate(() => window.qa.copied), 'abcdefghijklmnopabcdefghijklmnop');
});
