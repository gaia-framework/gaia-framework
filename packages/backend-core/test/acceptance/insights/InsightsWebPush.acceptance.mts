// Chromium only, no push subscription or external endpoint needed. Use a disposable owner.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { logout, signIn, web } from './BrowserFixture.mjs';
import { api, root } from './DisposableInsightsOwner.mts';

const { items } = await api(root);
const item = items.find((entry: { summary: string }) => entry.summary.includes('observatory briefing'));
assert.ok(item, 'Seed a saved commitment on the disposable server');
const browser = await puppeteer.launch({ headless: true });
const context = await browser.createBrowserContext();
const edit = await context.newPage();
const inbox = await context.newPage();
for (const page of [edit, inbox]) page.setDefaultTimeout(60000);
const route = '/insights/' + item.id;
const settings = web.origin + '/insights?view=settings';

async function checkDraft() {
  assert.equal(edit.url(), settings);
  assert.ok(await edit.$('.insight-save[data-changed="true"]'));
}

async function setup() {
  await context.overridePermissions(web.origin, ['notifications']);
  await signIn(edit);
  await signIn(inbox);
  await edit.bringToFront();
  await edit.setViewport({ width: 1440, height: 980 });
  await edit.goto(settings);
  await edit.waitForSelector('.insight-setup button');
  await edit.click('.insight-setup button');
  assert.equal(await edit.evaluate(() => document.activeElement?.getAttribute('data-section')), 'sources');
  for (const width of [1440, 390]) {
    await edit.setViewport({ width, height: width > 500 ? 980 : 844 });
    await edit.evaluate(() => {
      document.querySelector('.insights-page')!.scrollTop = 0;
    });
    await edit.waitForFunction(() => {
      const setup = document.querySelector('.insight-setup')!;
      return setup.scrollWidth <= setup.clientWidth + 1;
    });
    if (process.env.GAIA_INSIGHTS_SHOTS)
      await edit.screenshot({
        path: join(process.env.GAIA_INSIGHTS_SHOTS, 'setup-' + width + '.png') as `${string}.png`,
      });
  }
  if (process.env.GAIA_INSIGHTS_SHOTS) {
    await edit.evaluate(() => document.querySelector('.insight-setup')?.scrollIntoView({ block: 'center' }));
    await edit.screenshot({
      path: join(process.env.GAIA_INSIGHTS_SHOTS, 'setup-choices.png') as `${string}.png`,
    });
  }
  await edit.click('#insight-push');
  await checkDraft();
  await inbox.bringToFront();
  await inbox.goto(web.origin + '/insights');
  await inbox.waitForSelector('.insights-page article');
  console.log('PASS responsive setup and automatic source shortcut');
}

async function deliver() {
  const cdp = await inbox.createCDPSession();
  let registrationId = '';
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    const match = registrations.find((r) => r.scopeURL === web.origin + '/' && !r.isDeleted);
    if (match) registrationId = match.registrationId;
  });
  await cdp.send('ServiceWorker.enable');
  await inbox.evaluate(async () => {
    await navigator.serviceWorker.register('/push-sw.js');
    await navigator.serviceWorker.ready;
  });
  assert.ok(registrationId);
  await inbox.reload();
  await inbox.waitForSelector('.insights-page article');
  const push = (id: string) =>
    cdp.send('ServiceWorker.deliverPushMessage', {
      origin: web.origin,
      registrationId,
      data: JSON.stringify({
        title: 'private title',
        body: 'private summary',
        data: { notificationType: 'insight.available', notificationId: id, url: route + '?private=true' },
      }),
    });
  await push('insight-a');
  await inbox.waitForFunction(
    async () => (await (await navigator.serviceWorker.ready).getNotifications()).length === 1,
  );
  await push('insight-a');
  await push('insight-b');
  const target = await browser.waitForTarget(
    (t) => t.type() === 'service_worker' && t.url() === web.origin + '/push-sw.js',
  );
  const worker = await target.worker();
  assert.ok(worker);
  await inbox.waitForFunction(
    async () => (await (await navigator.serviceWorker.ready).getNotifications()).length === 2,
  );
  const visible = await inbox.evaluate(async () =>
    (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({
      title: n.title,
      body: n.body,
      tag: n.tag,
      data: n.data,
    })),
  );
  assert.deepEqual(visible.map((n) => n.tag).sort(), ['insight-a', 'insight-b']);
  assert.ok(!JSON.stringify(visible).includes('private'));
  assert.ok(visible.every((n) => n.title === 'GAIA Insights' && n.data.url === route));
  console.log('PASS distinct and redacted worker notification payloads');
  // Dispatch a local click and wait for the asynchronous work that the OS normally owns.
  await worker.evaluate(`(async () => {
    const [notification] = await self.registration.getNotifications({tag:'insight-a'});
    const event = new NotificationEvent('notificationclick', { notification });
    let task;
    event.waitUntil = promise => { task = promise; };
    self.dispatchEvent(event);
    await task;
  })()`);
  await inbox.waitForFunction(
    (path) =>
      location.pathname === path &&
      document.querySelector('.insights-page article')?.textContent?.includes('observatory briefing'),
    { timeout: 15000 },
    route,
  );
  await checkDraft();
  console.log(
    'PASS Chromium worker, redaction, duplicate and distinct alerts, authenticated detail and preserved draft',
  );
}

async function conflict() {
  await inbox.goto(settings);
  await inbox.waitForSelector('#insight-toast');
  await inbox.click('#insight-toast');
  await inbox.click('.insight-save button[type=submit]');
  await edit.bringToFront();
  await edit.waitForFunction(() =>
    document.querySelector('.insight-save')?.textContent?.includes('changed elsewhere'),
  );
  await checkDraft();
  assert.ok(await edit.$('.insight-save button[type=submit]:disabled'));
  await edit.click('.insight-save button[type=button]');
  await edit.waitForSelector('.insight-save[data-changed="false"]');
  const current = await api(root + '/preferences');
  assert.equal(await edit.$eval('#insight-toast', (n) => (n as HTMLInputElement).checked), current.toast);
  assert.equal(await edit.$eval('#insight-push', (n) => (n as HTMLInputElement).checked), current.push);
  console.log(
    'PASS two live tabs, conflicting preferences, overwrite blocked, discard to latest saved choices',
  );
}

try {
  await setup();
  await deliver();
  await conflict();
  await logout(edit);
} finally {
  await browser.close();
}
