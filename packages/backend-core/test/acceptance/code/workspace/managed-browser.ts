// Run against a disposable local task with an uncommitted, multi-file review.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { createCodeTasksHttpDocument } from '../../../../src/infrastructure/code/openapi/CodeTasks.openapi.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';

declare global {
  interface Window {
    observedStates: string[];
    statusObserver: MutationObserver;
  }
}

const spec = createCodeTasksHttpDocument('test');
const ajv = new Ajv2020({ strict: false });
(addFormats as unknown as FormatsPlugin)(ajv);
const validators = new Map<string, ReturnType<typeof ajv.compile>>();
assert.ok(spec.paths);
for (const [route, methods] of Object.entries(spec.paths)) {
  for (const method of ['get', 'post'] as const) {
    const response = methods[method]?.responses?.['200'];
    if (!response || !('content' in response)) continue;
    const schema = response.content?.['application/json']?.schema;
    if (schema) {
      validators.set(
        method.toUpperCase() + ' ' + route,
        ajv.compile({ ...schema, components: spec.components }),
      );
    }
  }
}

function contractPath(pathname: string) {
  const path = pathname.slice('/api/v1/code'.length);
  return path
    .replace(/^\/sessions\/[\w-]+(?=\/|$)/, '/sessions/{id}')
    .replace(/\/activity\/[a-f0-9-]{36}$/, '/activity/{entryId}')
    .replace(/\/agents\/[a-f0-9-]{36}$/, '/agents/{agentId}')
    .replace(/\/attachments\/[a-f0-9-]{36}$/, '/attachments/{attachmentId}');
}

const { GAIA_CODE_QA_URL, GAIA_CODE_QA_SESSION: id, GAIA_CODE_QA_PAIR: pair } = process.env;
assert.ok(GAIA_CODE_QA_URL, 'Set GAIA_CODE_QA_URL');
const origin = new URL(GAIA_CODE_QA_URL);
assert.ok(
  ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) &&
    ['http:', 'https:'].includes(origin.protocol) &&
    origin.href === origin.origin + '/',
  'Use the exact loopback origin',
);
assert.ok(id && /^[\w-]+$/.test(id) && pair, 'A session and fresh pairing code are required');
delete process.env.GAIA_CODE_QA_PAIR;
const browser = await puppeteer.launch({ headless: true });
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  const checks: Promise<unknown>[] = [];
  let hasLastTurn;
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.startsWith('/api/v1/code/') || response.status() !== 200) return;
    const path = contractPath(pathname);
    const key = response.request().method() + ' ' + path;
    const validate = validators.get(key);
    if (!validate) {
      errors.push('Unrecognized Code response');
      return;
    }
    // Keep failure diagnostics free of credentials, prompts, paths and source.
    checks.push(
      response
        .json()
        .then((data) => {
          if (!validate(data)) errors.push('Contract mismatch ' + key);
          if (key === 'GET /sessions/{id}') hasLastTurn = data.hasLastTurn ?? data.history?.length !== 0;
        })
        .catch(() => errors.push('Unavailable response ' + key)),
    );
  });
  page.on('pageerror', (e) => errors.push(e instanceof Error ? e.name : 'Page error'));
  // No model requests or repository writes, even if the UI changes.
  let simulateAgentOutage = false;
  let simulatePages = false;
  let stale = false;
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (req.resourceType() === 'image' && req.url().startsWith('data:image/')) return void req.continue();
    const { origin: target, pathname } = new URL(req.url());
    const unexpected = () => {
      return (
        target !== origin.origin ||
        (!['GET', 'HEAD'].includes(req.method()) &&
          !['/api/v1/code/exchange', '/api/v1/code/logout'].includes(pathname))
      );
    };
    const respondWithPage = () => {
      const cursor = new URL(req.url()).searchParams.get('cursor');
      if (cursor && !stale) {
        stale = true;
        void req.respond({ status: 409, contentType: 'application/json', body: '{}' });
        return;
      }
      const first = stale ? 'fresh' : 'old';
      const label = cursor ? 'second' : first;
      const files = Array.from({ length: 250 }, (_, i) => label + i + '.ts');
      void req.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ files, next: cursor ? undefined : 'next.' + label }),
      });
    };
    if (unexpected()) {
      errors.push(
        'Unexpected ' + req.method() + ' ' + req.resourceType() + ' over ' + new URL(req.url()).protocol,
      );
      void req.abort();
    } else if (simulatePages && pathname.endsWith('/tree') && !new URL(req.url()).searchParams.get('q')) {
      respondWithPage();
    } else if (simulateAgentOutage && pathname.endsWith('/freshness')) {
      simulateAgentOutage = false;
      void req.respond({ status: 503, contentType: 'application/json', body: '{}' });
    } else void req.continue();
  });
  const show = (selector: string) => page.waitForSelector(selector, { visible: true, timeout: 20000 });
  const click = async (selector: string) => {
    await show(selector);
    await page.click(selector);
  };
  const button = async (label: string) => click('[title="' + label + '"]');
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(origin.href + '?session=' + id);
  await show('#pair');
  await page.type('#pair', pair);
  await click('.pair button:not([type="button"])');
  await show('.file-toggle');
  await page.waitForFunction(() => document.querySelectorAll('.file-toggle').length > 1);
  const local = process.env.GAIA_CODE_QA_LOCAL === 'true';
  if (local) {
    await click('article .local-status summary');
    await show('article .local-status code');
    await page.waitForFunction(() =>
      document.querySelector('article [role=status]')?.textContent.includes('Checks passed'),
    );
    const selection = 'select[aria-label="GAIA model"]';
    const alternatives = await page.$$eval(selection + ' option', (list) => list.map((o) => (o as HTMLOptionElement).value));
    if (alternatives.length > 1) {
      const original = await page.$eval(selection, (el) => el.value);
      const other = alternatives.find((v) => v !== original);
      assert.ok(other);
      await page.select(selection, other);
      await page.type('textarea[aria-label="Task description"]', 'An unsent draft');
      const checked = page.waitForResponse(
        (r) => new URL(r.url()).pathname.endsWith('/freshness') && r.status() === 200,
      );
      await page.evaluate(() => {
        const status = document.querySelector('.check-state');
        if (!status) throw new Error('Missing check state');
        window.observedStates = [];
        window.statusObserver = new MutationObserver(() => window.observedStates.push(status.textContent));
        window.statusObserver.observe(status, { childList: true, subtree: true, characterData: true });
        window.dispatchEvent(new Event('focus'));
      });
      await checked;
      await page.waitForFunction(() =>
        document.querySelector('.check-state')?.textContent.includes('Checks passed'),
      );
      assert.ok(
        await page.evaluate(() => {
          window.statusObserver.disconnect();
          return (
            window.observedStates.every((t) => t.includes('Checks passed')) &&
            document.querySelector<HTMLDetailsElement>('.local-status')?.open &&
            document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Task description"]')?.value === 'An unsent draft'
          );
        }),
      );
      assert.equal(await page.$eval(selection, (el) => el.value), other);
      // One unavailable response must withhold approval without losing edits. Retry against the live backend.
      simulateAgentOutage = true;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.waitForFunction(() =>
        document.querySelector('.check-state')?.textContent.includes('Agent offline'),
      );
      assert.equal(
        await page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLButtonElement>('article .ops button')).some(
            (b) => b.innerText.trim() === 'Commit',
          ),
        ),
        false,
      );
      await page.waitForFunction(() =>
        document.querySelector('.check-state')?.textContent.includes('Checks passed'),
      );
      assert.equal(await page.$eval(selection, (el) => el.value), other);
      await page.select(selection, original);
      await page.focus('textarea[aria-label="Task description"]');
      await page.keyboard.down('Control');
      await page.keyboard.press('a');
      await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
    }
    const divider = await page.$('.divider');
    assert.ok(divider);
    const box = await divider.boundingBox();
    assert.ok(box);
    const width = await page.$eval('.right', (el) => el.clientWidth);
    await page.mouse.move(box.x + box.width / 2, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x - 48, box.y + 20, { steps: 12 });
    await page.mouse.up();
    assert.ok((await page.$eval('.right', (el) => el.clientWidth)) > width + 35);
    await button('New tab');
    assert.equal(
      await page.evaluate(() =>
        Array.from(document.querySelectorAll('button')).some((b) => b.innerText.trim() === 'Terminal'),
      ),
      false,
    );
    simulatePages = true;
    await page.evaluate(() =>
      Array.from(document.querySelectorAll('button'))
        .find((b) => b.innerText.trim() === 'Files')
        ?.click(),
    );
    const first = (label: string) => show('.file-browser button[title="' + label + '0.ts"]:enabled');
    await first('old');
    await click('[aria-label="Next files"]');
    await first('fresh');
    await click('[aria-label="Next files"]');
    await first('second');
    await click('[aria-label="Previous files"]');
    await first('fresh');
    assert.ok(stale);
    simulatePages = false;
    const realTree = page.waitForResponse(
      (r) => new URL(r.url()).pathname.endsWith('/tree') && r.status() === 200,
    );
    await page.type('[aria-label="Filter files"]', 'md');
    await realTree;
    await show('.file-browser[aria-busy="false"]');
    await button('Close Files');
    await show('.file-toggle');
  }
  await button('Enter full view');
  await button('Show files');
  await show('.diff-body nav');
  if (await page.$('[title="Collapse all diffs"]')) await button('Collapse all diffs');
  await button('Expand all diffs');
  assert.equal(await page.$$eval('.file-toggle[aria-expanded="false"]', (b) => b.length), 0);
  const layouts = await page.$$eval('.source-lines', (sections) =>
    sections
      .map((section) => {
        const line = section.querySelector('.line');
        if (!line) return null;
        const gutter = line.firstElementChild;
        const code = line.querySelector('code');
        if (!gutter || !code) throw new Error('Missing source gutter or code');
        return {
          single: section.classList.contains('single-gutter'),
          columns: line.children.length,
          first: gutter.textContent.trim(),
          offset: code.getBoundingClientRect().left - line.getBoundingClientRect().left,
        };
      })
      .filter((row) => row !== null),
  );
  for (const row of layouts) {
    assert.equal(row.columns, row.single ? 3 : 4);
    if (row.single) assert.match(row.first, /^\d+$/);
  }
  const single = layouts.find((row) => row.single),
    mixed = layouts.find((row) => !row.single);
  if (local) assert.ok(single && mixed, 'Supply local evidence for an added file and a modified file');
  if (single && mixed) assert.ok(single.offset < mixed.offset);
  await button('Diff settings');
  if (local) await show('.diff-options a[download]');
  await page.evaluate(() =>
    Array.from(document.querySelectorAll('label'))
      .find((l) => l.textContent.trim() === 'Side by side')
      ?.click(),
  );
  await show('.pair-lines');
  await button('Diff settings');
  await button('Hide files');
  await button('Exit full view');
  await Promise.all(checks);
  assert.equal(typeof hasLastTurn, 'boolean');
  const lastDisabled = await page.$eval(
    '[aria-label="Compare changes"] option[value="last"]',
    (o) => o.disabled,
  );
  assert.equal(lastDisabled, !hasLastTurn);
  for (const scope of ['last', 'uncommitted', 'unstaged', 'staged', 'committed', 'branch']) {
    if (scope === 'last' && !hasLastTurn) continue;
    const response =
      scope === 'branch' ? undefined : page.waitForResponse((r) => r.url().endsWith('/diff?scope=' + scope));
    await page.select('[aria-label="Compare changes"]', scope);
    if (response) assert.equal((await response).status(), 200, 'Compare ' + scope);
  }
  await show('.file-toggle');
  await click('.patch-file [title^="Comment on "]');
  await show('dialog[open] textarea');
  assert.ok(await page.$eval('dialog[open] .primary', (el) => (el as HTMLButtonElement).disabled));
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { hidden: true });
  await button('Switch theme');
  for (const width of [768, 360]) {
    await page.setViewport({ width, height: 780 });
    await show('.file-toggle');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await button('Close panel');
  await button('Show sidebar');
  await button('Disconnect');
  await show('#pair');
  await Promise.all(checks);
  assert.ok(checks.length >= 9);
  assert.deepEqual(errors, []);
  console.log('Connected review passed. No checkout mutations.');
} finally {
  for (const open of await browser.pages()) await open.close().catch(() => {});
  await browser.close();
}
