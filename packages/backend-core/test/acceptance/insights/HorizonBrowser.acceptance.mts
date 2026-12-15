import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn, logout, web, api as fixtureUrl } from './BrowserFixture.mjs';
import { api, root } from './DisposableInsightsOwner.mts';

// Use a fresh Insights.local fixture with --disposable-owner. Never reuse a personal profile.
const read = () => api(root + '/continuity');
async function prepareGoal() {
  const p = await api(root + '/preferences');
  const item = (await api(root)).items.find((i: { kind: string }) => i.kind === 'commitment');
  assert.ok(item && !(await read()).goals.length, 'Expected a fresh fixture with one active commitment');
  const save = async (body: object) =>
    api(root + '/continuity', { revision: (await read()).revision, ...body });
  await api(
    root + '/preferences',
    {
      revision: p.revision,
      personalize: true,
      voice: true,
      level: 'proactive',
      reliability: {
        ...p.reliability,
        learnBehavior: true,
        learnOutcomes: true,
        planning: true,
        predictiveAlerts: true,
      },
    },
    'PATCH',
  );
  await save({ action: 'settings', spokenBriefings: false });
  const { goals } = await save({
    action: 'save_goal',
    title: 'Observatory briefing',
    state: 'active',
    targetAt: new Date(Date.now() + 9 * 86400000).toISOString(),
    steps: [
      { label: 'Prepare slides', done: false, minutes: 120 },
      { label: 'Practice briefing', done: false, minutes: 60 },
    ],
  });
  return save({ action: 'situation_link', decision: 'confirm', id: goals[0].id, itemId: item.id });
}

const current = await prepareGoal();
assert.ok(current.goals[0]?.targetAt && current.evaluation && current.situations[0].outlook);
const browser = await puppeteer.launch({ headless: true });
const context = await browser.createBrowserContext();
const page = await context.newPage();
page.setDefaultTimeout(30000);
const errors: string[] = [];
page.on('pageerror', (error) => errors.push(String(error)));
const forecast = '.goal-forecast';
const click = async (selector: string, name: string) => {
  await page.waitForFunction(
    (sel, text) => {
      const node = Array.from(document.querySelectorAll<HTMLElement>(sel)).find(
        (el) => el.textContent?.trim() === text && !el.matches(':disabled'),
      );
      if (!node) return false;
      node.click();
      return true;
    },
    {},
    selector,
    name,
  );
};
const editHours = () => click('.planning-hours button', 'Edit hours');
async function setClock(label: string, value: string) {
  await page.$eval(
    '.planning-hours input[aria-label="' + label + '"]',
    (el, v) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    },
    value,
  );
}
async function chooseZone(query: string, expected: string) {
  const input = '.insight-zone input';
  await page.click(input);
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.type(query);
  await page.waitForFunction(
    (expected) => document.querySelector('[role=option]')?.textContent === expected,
    {},
    expected,
  );
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    (expected) => document.querySelector<HTMLInputElement>('.insight-zone input')?.value === expected,
    {},
    expected,
  );
}

async function settingsTab() {
  const peer = await context.newPage();
  peer.on('pageerror', (error) => errors.push(String(error)));
  await peer.emulateTimezone('Pacific/Auckland');
  await peer.evaluateOnNewDocument((origin) => {
    Object.assign(window, { _env_: { VITE_API_BASE_URL: origin } });
  }, new URL(fixtureUrl).origin);
  await peer.goto(web.origin + '/insights?view=settings');
  const expectZone = (zone: string) =>
    peer.waitForFunction(
      (value) => document.querySelector<HTMLInputElement>('.insight-zone input')?.value === value,
      { polling: 100 },
      zone,
    );
  await expectZone('UTC');
  await page.bringToFront();
  return { peer, expectZone };
}

async function verifyLegacyZone() {
  // Only this guarded disposable SQLite owner can have an old value injected.
  const { db } = await import('./ControlsFixture.mts');
  try {
    const rows = await db('insight_accounts').select('userId', 'settings');
    assert.equal(rows.length, 1);
    const { userId, settings } = rows[0];
    const current = JSON.parse(settings);
    assert.equal(current.timeZone, 'UTC');
    assert.ok(current.sources.includes('recall'));
    const legacy = { ...current, timeZone: '+05:30' };
    assert.equal(
      await db('insight_accounts')
        .where({ userId, settings })
        .update({ settings: JSON.stringify(legacy) }),
      1,
    );
    assert.equal((await read()).situations[0].outlook.status, 'uncertain');
    await page.setViewport({ width: 1440, height: 1000 });
    await page.goto(web.origin + '/insights?view=settings');
    await page.waitForSelector('.insight-zone [role=alert]');
    await page.$eval('#grant-recall:checked', (el) => (el as HTMLInputElement).click());
    const save = async () => {
      const response = page.waitForResponse(
        (r) => r.request().method() === 'PATCH' && r.url() === fixtureUrl + root + '/preferences',
      );
      await click('.insight-save button', 'Save settings');
      const saved = await response;
      assert.equal(saved.status(), 200);
      await page.waitForSelector('.insight-save[data-changed=false]');
      return saved;
    };
    const revoked = await save();
    assert.ok(!('timeZone' in JSON.parse(revoked.request().postData()!)));
    const prefs = await api(root + '/preferences');
    assert.equal(prefs.timeZone, legacy.timeZone);
    assert.ok(!prefs.sources.includes('recall'));
    await chooseZone('UTC', 'UTC');
    await save();
    const restored = await read();
    assert.equal(restored.timeZone, 'UTC');
    assert.ok(restored.situations[0].outlook.startBy);
    console.log('PASS • revoked access with a legacy zone, then restored forecasting from Settings');
  } finally {
    await db.destroy();
  }
}

async function verifyHours() {
  const { peer, expectZone } = await settingsTab();
  const { workSchedule, revision, situations, timeZone } = await read();
  assert.equal(timeZone, 'UTC');
  for (const bad of ['+05:30', '-05:00', 'EST', 'Eastern Standard Time']) {
    await api(root + '/preferences', { revision, timeZone: bad }, 'PATCH', 400);
    await api(
      root + '/continuity',
      { action: 'settings', revision, timeZone: bad, workSchedule },
      'POST',
      400,
    );
  }
  assert.equal((await read()).revision, revision);
  assert.equal(workSchedule.length, 5);
  const before = situations[0].outlook;
  const settings = { action: 'settings', revision, workSchedule };
  await api(root + '/continuity', { ...settings, workSchedule: [] }, 'POST', 400);
  await api(
    root + '/continuity',
    { ...settings, workSchedule: [...workSchedule, { day: 7, start: '22:00', end: '09:30' }] },
    'POST',
    400,
  );
  await editHours();
  assert.match(await page.$eval('.insight-zone-hint', (el) => el.textContent!), /Los Angeles/);
  await click('.insight-zone-title button', 'Use device time zone');
  await page.waitForFunction(
    () => document.querySelector<HTMLInputElement>('.insight-zone input')?.value === 'America/Los Angeles',
  );
  assert.equal((await read()).timeZone, 'UTC');
  await chooseZone('tokyo', 'Asia/Tokyo');
  const toggles = await page.$$('.planning-hours input[type=checkbox]');
  assert.equal(toggles.length, 7);
  await toggles[6].click();
  await setClock('Sunday start', '21:30');
  await setClock('Sunday end', '10:00');
  await page.waitForSelector('.planning-hours [role=alert]');
  assert.ok(await page.$('.planning-hours .insight-primary:disabled'));
  await setClock('Sunday end', '04:30');
  await click('.planning-hours button', 'Save hours');
  await page.waitForSelector('.planning-hours form', { hidden: true });
  const updated = await read();
  assert.equal(updated.workSchedule.length, 6);
  assert.equal(updated.revision, revision + 1);
  assert.equal(updated.timeZone, 'Asia/Tokyo');
  await expectZone('Asia/Tokyo');
  // Changing the settings device zone is a local draft until explicitly saved.
  await peer.bringToFront();
  await peer.click('.insight-zone-title button');
  await expectZone('Pacific/Auckland');
  assert.equal((await read()).timeZone, 'Asia/Tokyo');
  await peer.click('.insight-save button[type=submit]');
  await page.waitForFunction(
    () => document.querySelector('.planning-hours small')?.textContent?.includes('Pacific/Auckland'),
    { polling: 100 },
  );
  assert.equal((await read()).goals[0].targetAt, before.targetAt);
  await peer.close();
  await page.bringToFront();
  await editHours();
  await chooseZone('tokyo', 'Asia/Tokyo');
  await click('.planning-hours button', 'Save hours');
  await page.waitForSelector('.planning-hours form', { hidden: true });
  console.log('PASS • settings and goals in separate tabs refreshed each other without reload');
  assert.equal((await api(root + '/preferences')).timeZone, 'Asia/Tokyo');
  assert.equal(updated.situations[0].outlook.targetAt, before.targetAt);
  assert.deepEqual(updated.workSchedule[5], { day: 7, start: '21:30', end: '04:30' });
  await api(root + '/continuity', settings, 'POST', 409);
  await page.emulateTimezone('Europe/Paris');
  await page.reload();
  await page.waitForSelector('.goal-forecast');
  await click('.goal-card button', 'Edit');
  assert.match(await page.$eval('.goal-editor', (el) => el.textContent!), /Asia\/Tokyo/);
  assert.match(await page.$eval('.goal-device-time', (el) => el.textContent!), /Europe\/Paris/);
  const shown = await page.$eval(
    '.goal-editor input[type=datetime-local]',
    (el) => (el as HTMLInputElement).value,
  );
  assert.equal(shown, new Date(Date.parse(before.targetAt) + 9 * 3600000).toISOString().slice(0, 16));
  await click('.goal-editor button', 'Cancel');
  await editHours();
  assert.equal(
    await page.$eval('input[aria-label="Sunday end"]', (el) => (el as HTMLInputElement).value),
    '04:30',
  );
  await click('.planning-hours button', 'Restore default');
  await setClock('Monday start', '05:45');
  await setClock('Monday end', '12:15');
  await click('.planning-hours button', 'Copy Monday to selected days');
  await click('.planning-hours button', 'Save hours');
  await page.waitForSelector('.planning-hours form', { hidden: true });
  const moved = await read();
  assert.ok(
    moved.workSchedule.every((s: { start: string; end: string }) => s.start === '05:45' && s.end === '12:15'),
  );
  assert.notEqual(moved.situations[0].outlook.startBy, before.startBy);
  assert.equal(moved.situations[0].outlook.targetAt, before.targetAt);
  await editHours();
  await click('.planning-hours button', 'Restore default');
  await chooseZone('UTC', 'UTC');
  await click('.planning-hours button', 'Save hours');
  await page.waitForSelector('.planning-hours form', { hidden: true });
  assert.equal((await read()).situations[0].outlook.startBy, before.startBy);
  assert.equal((await api(root + '/preferences')).timeZone, 'UTC');
  console.log(
    'PASS • rejected offsets, one atomic zone and hours revision, device change, target conversion and UTC restore',
  );
  console.log(
    'PASS • personal hours, overnight and overlap checks, stale update, reload, recalculation and restore',
  );
}
try {
  await page.emulateTimezone('America/Los_Angeles');
  await signIn(page);
  await page.goto(web.origin + '/insights?view=goals');
  await page.waitForSelector(forecast);
  await verifyHours();
  const first = await page.$eval('.goal-forecast p', (e) => e.textContent);
  await page.click('.goal-card input[type=checkbox]');
  await page.waitForFunction(
    (value) => document.querySelector('.goal-forecast p')?.textContent !== value,
    {},
    first,
  );
  await page.waitForSelector('.goal-card input[type=checkbox]:enabled:checked');
  assert.equal((await read()).situations[0].outlook.milestones.length, 1);
  await page.click('.goal-card input[type=checkbox]');
  await page.waitForFunction(
    (value) => document.querySelector('.goal-forecast p')?.textContent === value,
    {},
    first,
  );
  await click('.goal-card button', 'Edit');
  await page.click('.goal-editor details summary');
  await page.click('.goal-duration input');
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.type('180');
  await page.waitForFunction(
    () => document.querySelector<HTMLInputElement>('.goal-duration input')?.value === '180',
  );
  await click('.goal-editor button', 'Save goal');
  await page.waitForSelector(forecast);
  assert.equal((await read()).goals[0].steps[0].minutes, 180);
  await click('.goal-settings label', 'Spoken briefings');
  await page.waitForSelector('.goal-limit select option[value=detailed]');
  await page.waitForSelector('.goal-limit select:enabled:has(option[value=detailed])');
  await page.select('.goal-limit select:has(option[value=detailed])', 'detailed');
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLSelectElement>('.goal-limit select:has(option[value=detailed])')?.value ===
      'detailed',
  );
  assert.equal((await read()).briefingLength, 'detailed');
  await click('.goal-settings label', 'Spoken briefings');
  await page.waitForSelector('.goal-limit select option[value=detailed]', { hidden: true });
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => {
      const current = JSON.parse(localStorage.getItem('userSettings') ?? '{}');
      localStorage.setItem('userSettings', JSON.stringify({ ...current, theme: t }));
    }, theme);
    await page.reload();
    await page.waitForSelector('.insights-page.' + theme + ' .goal-forecast');
    await click('.goal-forecast summary', 'Estimated schedule');
    await click('.goal-forecast summary', 'Evidence and assumptions');
    await page.click('.goal-review summary');
    for (const width of [1440, 390]) {
      await page.setViewport({ width, height: 1000 });
      await page.evaluate(() =>
        document.querySelector('.goal-forecast')?.scrollIntoView({ block: 'center' }),
      );
      await new Promise((r) => setTimeout(r, 300));
      const overflow = await page.$$eval('.goal-forecast,.goal-review,.goal-layout', (nodes) =>
        nodes.filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className),
      );
      assert.deepEqual(overflow, []);
      if (process.env.GAIA_INSIGHTS_CAPTURE)
        await page.screenshot({
          path: join(process.env.GAIA_INSIGHTS_CAPTURE, theme + '-' + width + '.png') as `${string}.png`,
        });
    }
    await editHours();
    for (const width of [1440, 390]) {
      await page.setViewport({ width, height: width < 500 ? 1320 : 1100 });
      await page.evaluate(() =>
        document.querySelector('.planning-hours')?.scrollIntoView({ block: 'center' }),
      );
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(
        await page.$$eval('.planning-hours, .work-times, .work-shift', (nodes) =>
          nodes.filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className),
        ),
        [],
      );
      if (process.env.GAIA_INSIGHTS_CAPTURE)
        await page.screenshot({
          path: join(
            process.env.GAIA_INSIGHTS_CAPTURE,
            'hours-' + theme + '-' + width + '.png',
          ) as `${string}.png`,
        });
    }
    await click('.planning-hours button', 'Cancel');
  }
  await verifyLegacyZone();
  assert.deepEqual(errors, []);
  console.log(
    'PASS • goal edits, two replans, spoken settings, evidence and feedback in both themes at 390px and 1440px',
  );
} finally {
  await logout(page).finally(() => browser.close());
}
