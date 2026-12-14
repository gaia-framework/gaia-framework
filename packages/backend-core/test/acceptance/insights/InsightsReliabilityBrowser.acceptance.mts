import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { logout, signIn, web, api as origin } from './BrowserFixture.mjs';
import { api, root, fixture, waitFor } from './DisposableInsightsOwner.mts';
import { seed, db } from './ControlsFixture.mts';
import type { Insight, InsightPreferences } from '@gaia-framework/core-sdk';

const settings = root + '/preferences';
const before: InsightPreferences = await api(settings);
const url = web.origin + '/insights';
const shots = process.env.GAIA_INSIGHTS_SHOTS;
const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
page.setDefaultTimeout(45000);
const errors: string[] = [];
let signedIn = false;
page.on('pageerror', (error) => errors.push(String(error).slice(0, 100)));
const click = (name: string) =>
  page.locator('.insights-page ::-p-aria([name="' + name + '"][role="button"])').click();
const screen = async (name: string, selector: string) => {
  await page.waitForSelector(selector);
  await page.$eval(selector, (el) => el.scrollIntoView({ block: 'center' }));
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  assert(
    await page.$eval('.insights-page', (el) => el.scrollWidth <= el.clientWidth + 1),
    'Page overflows at ' + name,
  );
  if (shots) await page.screenshot({ path: join(shots, name + '.png') as `${string}.png` });
};
async function jumpTo(section: string, title: string, compact: boolean) {
  if (compact) await page.select('.insight-settings-nav select', section);
  else await page.locator('.insight-settings-nav ::-p-aria([name="' + title + '"][role="button"])').click();
  await page.waitForFunction(
    (id) => document.activeElement?.getAttribute('data-section') === id,
    {},
    section,
  );
  const position = await page.evaluate(() => {
    const viewport = document.querySelector('.insights-page')!.getBoundingClientRect();
    const nav = document.querySelector('.insight-settings-nav')!;
    const top = nav.querySelector('select')!.offsetHeight ? nav.getBoundingClientRect().bottom : viewport.top;
    const panel = document.activeElement!.getBoundingClientRect();
    return { top, bottom: viewport.bottom, section: panel.top };
  });
  assert(
    position.section >= position.top - 1 && position.section < position.bottom,
    JSON.stringify(position),
  );
}
const write = async (path: string, trigger: () => Promise<unknown>) => {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url() === origin + path && ['PATCH', 'POST'].includes(r.request().method()),
    ),
    trigger(),
  ]);
  assert.equal(response.status(), 200, path);
};
try {
  assert.ok(
    before.enabled &&
      before.reliability &&
      !before.reliability.autoReminders &&
      !before.toast &&
      !before.push &&
      !before.voice,
  );
  const { id } = await db('users').where({ email: fixture.email }).first('id');
  const stamp = new Date(Math.floor(Date.now() / 60000 + 80) * 60000).toISOString();
  const quote =
    'I will review release notes on ' + stamp.slice(0, 10) + ' at ' + stamp.slice(11, 16) + ' UTC.';
  await seed(id, false, quote);
  const item: Insight = await waitFor(
    async () => (await api(root)).items.find((i: Insight) => i.summary === quote),
    'deadline',
  );
  const path = root + '/' + item.id;
  await signIn(page);
  signedIn = true;
  await page.setViewport({ width: 1440, height: 1000 });
  await page.goto(url + '?view=settings');
  await page.waitForSelector('#policy-planning');
  if (!before.personalize) await page.locator('#insight-personalize').click();
  await jumpTo('priorities', 'Priorities', false);
  await page.locator('.alert-policy textarea').fill('Production failures\nDeadlines');
  for (const key of ['planning', 'predictiveAlerts', 'bypassCooldown', 'learnOutcomes', 'learnBehavior'])
    await page.locator('#policy-' + key).click();
  await write(settings, () => click('Save settings'));
  const saved = await api(settings);
  assert.deepEqual(saved.reliability.priorities, ['Production failures', 'Deadlines']);
  assert.ok(saved.reliability.learnBehavior && saved.reliability.predictiveAlerts);
  assert.ok(
    saved.reliability.planning && saved.reliability.learnOutcomes && saved.reliability.bypassCooldown,
  );
  assert.equal(saved.reliability.autoReminders, false);
  for (const [theme, width] of [
    ['dark', 1440],
    ['light', 390],
  ] as const) {
    await page.evaluate(
      (theme) =>
        localStorage.setItem(
          'userSettings',
          JSON.stringify({ ...JSON.parse(localStorage.getItem('userSettings') ?? '{}'), theme }),
        ),
      theme,
    );
    await page.setViewport({ width, height: width === 390 ? 844 : 1000, isMobile: width === 390 });
    await page.goto(url + '?view=settings');
    await page.waitForSelector('.insights-page.' + theme + ' #policy-learnOutcomes:checked');
    if (shots) await page.screenshot({ path: join(shots, 'settings-' + theme + '.png') as `${string}.png` });
    for (const [section, title] of [
      ['priorities', 'Priorities'],
      ['escalation', 'Escalation'],
      ['permissions', 'Learning & actions'],
    ]) {
      await jumpTo(section, title, width === 390);
      assert(await page.$eval('.insights-page', (el) => el.scrollWidth <= el.clientWidth + 1), section);
      if (shots)
        await page.screenshot({ path: join(shots, section + '-' + theme + '.png') as `${string}.png` });
    }
    await page.goto(url + '/' + item.id);
    await page.waitForSelector('.alert-protection button');
    if (shots) await page.screenshot({ path: join(shots, 'deadline-' + theme + '.png') as `${string}.png` });
  }
  await page.goto(url + '/' + item.id);
  await click('Always remind me');
  await screen('protect-light', '.alert-protection .insight-review');
  await write(path + '/response', () => click('Protect deadline'));
  await page.waitForSelector('.alert-priority[data-high=true]');
  await write(path + '/response', () => page.select('.alert-rating select', 'useful'));
  await page.waitForSelector('.alert-rating option[value="useful"]:checked');
  await write(path + '/response', () => click('Acknowledge'));
  await page.waitForSelector('.alert-protection [role="status"]');
  await page.locator('details:has(.delivery-log) > summary').click();
  await screen('acknowledged-light', '.delivery-log');
  const times = await page.$$eval('.delivery-log time', (elements) =>
    elements.map((el) => Date.parse(el.getAttribute('datetime')!)),
  );
  assert.deepEqual(
    times,
    [...times].sort((a, b) => a - b),
  );
  const final: Insight = await api(path);
  assert.ok(
    final.delivery?.protected &&
      final.delivery.acknowledged &&
      final.read &&
      final.delivery.outcome === 'useful',
  );
  const other: Insight = (await api(root)).items.find(
    (i: Insight) => i.id !== item.id && i.kind === 'commitment',
  );
  assert.ok(other);
  await page.goto(url + '/' + other.id);
  await page.waitForSelector('.alert-rating select');
  await write(root + '/' + other.id + '/response', () => page.select('.alert-rating select', 'useful'));
  await page.goto(url + '?view=goals');
  const continuity = root + '/continuity';
  await screen('proposal-light', '.goal-side .insight-actions button');
  await write(continuity, () => click('Accept'));
  await page.waitForFunction(() => document.body.innerText.includes('Restore ranking'));
  assert.equal((await api(continuity)).suggestions[0].undo, true);
  await write(continuity, () => click('Restore ranking'));
  await write(continuity, () => click('Dismiss'));
  assert.deepEqual((await api(continuity)).suggestions, []);
  const second = quote.replace('review release notes', 'organize deployment notes');
  await seed(id, false, second);
  const related: Insight = await waitFor(
    async () => (await api(root)).items.find((i: Insight) => i.summary === second),
    'second learned deadline',
  );
  const changeRating = async (action: string) => {
    for (const entry of [item, related]) {
      const endpoint = root + '/' + entry.id;
      await api(endpoint + '/response', { revision: (await api(endpoint)).revision, action });
    }
    await page.goto(url + '?view=goals');
  };
  await changeRating('prefer_voice');
  await screen('channel-advice-light', '.goal-side .insight-actions button');
  await click('Review delivery settings');
  await page.waitForSelector('[data-section="channels"]:focus');
  assert.equal((await api(settings)).voice, false);
  await api(settings, { revision: (await api(settings)).revision, briefingTime: '15:30' }, 'PATCH');
  await changeRating('bad_timing');
  await write(continuity, () => click('Use briefing'));
  await page.waitForFunction(() => document.body.innerText.includes('Restore timing'));
  await write(continuity, () => click('Restore timing'));
  assert.equal((await api(continuity)).suggestions[0].undo, false);
  console.log('PASS opt-in behavior, predictive planning, channel advice, owner-approved briefing and undo');
  assert.deepEqual(errors, []);
  console.log(
    'PASS React policies, save and reload, scoped protection, helpful rating, acknowledged timeline and both layouts',
  );
} finally {
  try {
    try {
      if (signedIn) await logout(page);
    } finally {
      await browser.close();
    }
    await api(
      settings,
      {
        revision: (await api(settings)).revision,
        personalize: before.personalize,
        briefingTime: before.briefingTime,
        reliability: before.reliability,
      },
      'PATCH',
    );
  } finally {
    await db.destroy();
  }
}
