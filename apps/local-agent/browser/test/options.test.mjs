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
async function fixture(t, preferences = {}) {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.evaluateOnNewDocument(
    (sites, initial) => {
      const state = (window.qa = { accepted: true, stored: false, grants: [], calls: [], ...initial });
      Object.defineProperty(window.chrome, 'runtime', {
        value: {
          id: 'abcdefghijklmnopabcdefghijklmnop',
          getManifest: () => ({ optional_host_permissions: sites }),
        },
      });
      window.chrome.storage = {
        local: {
          get: async () => ({
            connectFromChat: state.stored,
            accessMode: state.accessMode,
            allowedOrigins: state.allowedOrigins,
            toolbarSharing: state.toolbarSharing,
          }),
          set: async (changes) => {
            if (state.failWrite && changes.connectFromChat) throw new Error('Test write error');
            if ('connectFromChat' in changes) {
              state.stored = changes.connectFromChat;
              state.calls.push('stored ' + changes.connectFromChat);
            }
            if ('accessMode' in changes) state.accessMode = changes.accessMode;
            if ('allowedOrigins' in changes) state.allowedOrigins = changes.allowedOrigins;
            if ('toolbarSharing' in changes) {
              if (state.failToolbarWrite) throw new Error('Test write error');
              state.toolbarSharing = changes.toolbarSharing;
            }
          },
        },
        onChanged: {
          addListener(fn) {
            state.changed = fn;
          },
        },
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
    },
    origins,
    preferences,
  );
  await page.goto(new URL('../chat/options.html', import.meta.url).href);
  await page.waitForSelector('#connect:enabled', { timeout: 3000 });
  return page;
}

test('both methods disclose sharing and toolbar consent is independent of chat permissions', async (t) => {
  const page = await fixture(t);
  for (const selector of ['#connect', '#toolbar']) {
    assert.match(await page.$eval(selector, (el) => el.getAttribute('aria-describedby')), /disclosure/);
    assert.equal(await page.$eval(selector, (el) => el.ariaChecked), 'false');
  }
  const disclosure = await page.$eval('#disclosure', (el) => el.innerText);
  assert.match(disclosure, /off-screen text/);
  assert.match(disclosure, /model/);
  await page.click('#toolbar');
  assert.equal(await page.evaluate(() => window.qa.toolbarSharing), true);
  assert.deepEqual(await page.evaluate(() => window.qa.calls), []);
  await page.click('#connect');
  assert.equal(await page.$eval('#ask', (el) => el.checked), true);
  await page.click('#connect');
  assert.equal(await page.$eval('#toolbar', (el) => el.ariaChecked), 'true');
  await page.click('#toolbar');
  assert.equal(await page.evaluate(() => window.qa.toolbarSharing), false);
});

test('a failed toolbar change prompts a safe disable on retry', async (t) => {
  const page = await fixture(t, { toolbarSharing: true, failToolbarWrite: true });
  assert.equal(await page.$eval('#toolbar', (el) => el.ariaChecked), 'true');
  await page.click('#toolbar');
  assert.match(await page.$eval('#toolbar-status', (el) => el.textContent), /disable the extension/);
  await page.evaluate(() => {
    window.qa.failToolbarWrite = false;
  });
  await page.click('#toolbar');
  assert.equal(await page.evaluate(() => window.qa.toolbarSharing), false);
});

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

test('new profiles ask by default and users can opt into all sites and back', async (t) => {
  const page = await fixture(t);
  assert.equal(await page.$eval('#policy', (el) => el.hidden), true);
  await page.click('#connect');
  assert.equal(await page.$eval('#ask', (el) => el.checked), true);
  await page.click('#all');
  assert.equal(await page.evaluate(() => window.qa.accessMode), 'all');
  await page.focus('#all');
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(() => window.qa.accessMode), 'ask');
  assert.equal(await page.$eval('#ask', (el) => el.checked), true);
});

test('preserves previously enabled profiles and clears saved sites when turned off', async (t) => {
  const page = await fixture(t, { stored: true, grants: origins, allowedOrigins: ['https://example.org'] });
  assert.equal(await page.$eval('#all', (el) => el.checked), true);
  assert.deepEqual(await page.evaluate(() => window.qa.calls), []);
  await page.click('#connect');
  assert.deepEqual(await page.evaluate(() => window.qa.allowedOrigins), []);
  assert.equal(await page.evaluate(() => window.qa.accessMode), 'ask');
  assert.equal(await page.$eval('#policy', (el) => el.hidden), true);
});

test('shows only exact sites, responds to saved decisions and revokes one entry at a time', async (t) => {
  const page = await fixture(t, { stored: true, grants: origins, accessMode: 'ask' });
  await page.evaluate(() => {
    window.qa.allowedOrigins = [
      'https://example.org',
      'https://example.org/path',
      'https://sub.example.org',
      'https://example.org',
      'file:///secret',
      'http://127.0.0.1:3000',
    ];
    window.qa.changed({ allowedOrigins: {} }, 'local');
  });
  const entries = () => page.$$eval('#origins bdi', (items) => items.map((item) => item.textContent));
  assert.deepEqual(await entries(), [
    'http://127.0.0.1:3000',
    'https://example.org',
    'https://sub.example.org',
  ]);
  await page.click('button[aria-label="Remove https://example.org"]');
  assert.deepEqual(await entries(), ['http://127.0.0.1:3000', 'https://sub.example.org']);
  assert.deepEqual(await entries(), await page.evaluate(() => window.qa.allowedOrigins));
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

test('chat examples copy the chosen request without granting access', async (t) => {
  const page = await fixture(t);
  for (const format of ['plain', 'shortcut']) {
    await page.click('#' + format);
    assert.equal(await page.$eval('.format [aria-pressed="true"]', (el) => el.id), format);
    const rows = await page.$$('#prompts li');
    assert.equal(rows.length, 4);
    for (const row of rows) {
      const example = await row.$eval('span', (el) => el.textContent);
      assert.equal(example.startsWith('@chrome '), format === 'shortcut');
      await row.$eval('button', (el) => el.click());
      assert.equal(await page.evaluate(() => window.qa.copied), example);
      assert.equal(await page.$$eval('#prompts .copied', (buttons) => buttons.length), 1);
    }
  }
  assert.deepEqual(await page.evaluate(() => window.qa.calls), []);
  assert.deepEqual(await page.evaluate(() => window.qa.grants), []);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error('Clipboard unavailable');
    };
  });
  await page.click('#prompts button');
  assert.match(await page.$eval('#example-status', (el) => el.innerText), /copy it manually/);
  await page.click('#plain');
  assert.equal(await page.$eval('#example-status', (el) => el.textContent), '');
});

test('the extension ID can be copied and the controls fit compact windows', async (t) => {
  const page = await fixture(t);
  for (const width of [320, 420, 720, 849, 1200]) {
    await page.setViewport({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const columns = await page.evaluate(() => {
      const settings = document.querySelector('.controls').getBoundingClientRect();
      const guide = document.querySelector('.guide').getBoundingClientRect();
      return guide.left > settings.right;
    });
    assert.equal(columns, width > 848);
  }
  await page.click('#copy');
  assert.equal(await page.evaluate(() => window.qa.copied), 'abcdefghijklmnopabcdefghijklmnop');
});

async function popup(t, info, ok = true) {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.setViewport({ width: 454, height: 444 });
  await page.evaluateOnNewDocument(
    (details, accepted) => {
      window.qa = { closed: false, messages: [] };
      window.close = () => {
        window.qa.closed = true;
      };
      Object.defineProperty(window.chrome, 'runtime', {
        value: {
          async sendMessage(message) {
            window.qa.messages.push(message);
            if (message.type === 'chromeApprovalInfo') return details;
            return { ok: accepted };
          },
        },
      });
    },
    info,
    ok,
  );
  await page.goto(new URL('../chat/approval.html#turn%201', import.meta.url).href);
  return page;
}

test('a website decision applies once to the supplied request and renders titles as plain text', async (t) => {
  const info = { origin: 'https://calendar.example.org', title: '<img src=x onerror=alert(1)>' };
  const page = await popup(t, info);
  assert.equal(await page.$eval('#origin', (node) => node.textContent), info.origin);
  assert.equal(await page.$eval('#title', (node) => node.textContent), info.title);
  assert.equal(await page.$('#title img'), null);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await page.$eval('#choices', (node) => node.getBoundingClientRect().bottom <= innerHeight));
  assert.ok(await page.$eval('#scope-note', (node) => node.getBoundingClientRect().bottom <= innerHeight));
  await page.click('[data-decision="site"]');
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => window.qa), {
    closed: true,
    messages: [
      { type: 'chromeApprovalInfo', id: 'turn 1' },
      { type: 'chromeApprovalDecision', id: 'turn 1', decision: 'site' },
    ],
  });
});

test('tab listing offers one-time access or decline only and Escape declines', async (t) => {
  const page = await popup(t, { directory: true });
  const options = await page.$$eval('button:not([hidden])', (nodes) =>
    nodes.map((node) => node.dataset.decision),
  );
  assert.deepEqual(options, ['once', 'deny']);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.qa.messages.at(-1).decision), 'deny');
});

test('expired requests have no active permission buttons', async (t) => {
  for (const info of [null, { origin: 'https://calendar.example.org', title: 'Calendar' }]) {
    const page = await popup(t, info, false);
    if (info) await page.click('[data-decision="once"]');
    assert.equal(await page.$eval('#choices', (node) => node.hidden), true);
    assert.equal(await page.$eval('#dismiss', (node) => node.hidden), false);
    assert.equal(await page.evaluate(() => window.qa.closed), false);
  }
});
