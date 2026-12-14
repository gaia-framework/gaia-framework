import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer, { type Page } from 'puppeteer';
import type { InsightContinuity, InsightLearning, InsightPreferences } from '@gaia-framework/core-sdk';
import { api as apiOrigin, logout, signIn, web } from './BrowserFixture.mjs';
import { api, root } from './DisposableInsightsOwner.mts';

const path = root + '/continuity';
const preferences = root + '/preferences';
const goalsUrl = web.origin + '/insights?view=goals';
const title = 'Prepare the next release';
const editedTitle = 'Prepare the July release';
const steps = 'Review the release notes\nConfirm the rollout plan\npr example/desktop#42';
const keys = ['smartCatchUp', 'rememberFeedback', 'reviewBehavior', 'backgroundInvestigations'] as const;
const read = (): Promise<InsightContinuity> => api(path);
const readPreferences = (): Promise<InsightPreferences> => api(preferences);
const changes = (data: InsightLearning) => Object.fromEntries(keys.map((key) => [key, data[key]]));

function button(page: Page, name: string, parent = '.goal-layout') {
  return page.locator(parent + ' ::-p-aria([name="' + name + '"][role="button"])');
}

async function write(page: Page, click: () => Promise<void>): Promise<InsightContinuity> {
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url() === apiOrigin + path && res.request().method() === 'POST'),
    click(),
  ]);
  assert.equal(response.status(), 200, 'Continuity command failed');
  await page.waitForSelector('.goal-main > .goal-heading button:enabled');
  return read();
}

async function controls(page: Page) {
  for (const key of keys) {
    const selector = '.goal-settings input[id$="' + key + '"]';
    const next = !(await page.$eval(selector, (input) => (input as HTMLInputElement).checked));
    const result = await write(page, () => page.locator(selector).click());
    assert.equal(result[key], next);
    await page.waitForSelector(selector + (next ? ':checked' : ':not(:checked)'));
  }
}

async function limits(page: Page) {
  const current = await read();
  assert(current.backgroundInvestigations);
  assert.equal(current.investigationLimit, 6);
  for (const value of [0, 12, 6]) {
    const result = await write(page, async () => {
      await page.select('.goal-limit select', String(value));
    });
    assert.equal(result.investigationLimit, value);
    assert(result.backgroundInvestigations);
    await page.reload();
    await page.waitForSelector('.goal-limit select:enabled');
    assert.equal(
      await page.$eval('.goal-limit select', (el) => (el as HTMLSelectElement).value),
      String(value),
    );
  }
}

async function edit(page: Page) {
  await button(page, 'New goal').click();
  await page.locator('.goal-editor input').fill(title);
  const lines = page.locator('.goal-editor textarea');
  await lines.fill('Check notes\nCheck notes');
  await page.waitForSelector('.goal-editor [role="alert"]');
  assert.ok(await page.$('.goal-editor button.insight-primary:disabled'));
  await lines.fill('npm @scope/example@2.0.0');
  await page.waitForFunction(() =>
    document.querySelector('.goal-editor [role="status"]')?.textContent?.includes('public npm'),
  );
  // Only a synthetic, unconnected repository is saved. Public package checks are never submitted.
  await lines.fill(steps);
  const created = await write(page, () => button(page, 'Save goal').click());
  assert.equal(created.goals.length, 1);
  assert.equal(created.goals[0].title, title);
  await page.waitForSelector('.goal-auto');
  assert.equal((await page.$$('.goal-card input[type=checkbox]')).length, 2);
  const checked = await write(page, () => page.locator('.goal-card input[type=checkbox]').click());
  assert.ok(checked.goals[0].steps[0].done && !checked.goals[0].steps[2].done);
  await button(page, 'Edit', '.goal-card').click();
  await page.locator('.goal-editor input').fill(editedTitle);
  await lines.fill(steps.replace('Confirm the rollout plan', 'Approve the rollout plan'));
  const saved = await write(page, () => button(page, 'Save goal').click());
  const goal = saved.goals[0];
  assert.equal(goal.id, created.goals[0].id);
  assert.equal(goal.title, editedTitle);
  assert.ok(goal.steps[0].done && goal.steps[1].label === 'Approve the rollout plan');
  await page.waitForSelector('.goal-card progress[value="1"]');
}

async function evidence(page: Page) {
  const group = (await read()).groups.find((row) => row.itemIds.length);
  assert.ok(group, 'Seed a fresh, active insight before testing the recap');
  const id = group.itemIds[0];
  const link = '.goal-group [data-insight-detail="' + id + '"]';
  const previous = await api(root + '/' + id);
  await page.locator(link).click();
  await page.waitForSelector('.insight-evidence summary');
  assert.equal(new URL(page.url()).pathname, '/insights/' + id);
  await page.click('.insight-evidence summary');
  await page.waitForSelector('.insight-evidence[open]');
  await page.locator('::-p-aria([name="Back to Goals & learning"][role="link"])').click();
  await page.waitForSelector(link);
  assert.equal((await api(root + '/' + id)).read, previous.read);
}

async function lifecycle(page: Page) {
  for (const [label, state] of [
    ['Pause', 'paused'],
    ['Resume', 'active'],
    ['Mark complete', 'completed'],
    ['Reopen', 'active'],
  ]) {
    const saved = await write(page, () => button(page, label, '.goal-card').click());
    assert.equal(saved.goals[0].state, state);
    const disabled = state !== 'active';
    await page.waitForSelector('.goal-card input' + (disabled ? ':disabled' : ':enabled'));
  }
  await button(page, 'Delete', '.goal-card').click();
  await button(page, 'Cancel', '.goal-card').click();
  assert.equal((await read()).goals.length, 1);
  await button(page, 'Delete', '.goal-card').click();
  const removed = await write(page, () => button(page, 'Delete goal', '.goal-card').click());
  assert.equal(removed.goals.length, 0);
  await page.waitForSelector('.goal-main .insight-empty');
}

async function layouts(page: Page) {
  const directory = process.env.GAIA_INSIGHTS_SHOTS;
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => {
      const settings = JSON.parse(localStorage.getItem('userSettings') ?? '{}');
      localStorage.setItem('userSettings', JSON.stringify({ ...settings, theme: value }));
    }, theme);
    await page.goto(goalsUrl);
    await page.waitForSelector('.insights-page.' + theme + ' .goal-group');
    await page.waitForSelector('.goal-card progress[value="1"]');
    for (const width of [1440, 390]) {
      await page.setViewport({ width, height: width > 1000 ? 1050 : 844 });
      await page.evaluate(async () => {
        await document.fonts.ready;
        document.querySelector('.insights-page')?.scrollTo(0, 0);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const overflow = await page.$eval('.insights-page', (el) => el.scrollWidth - el.clientWidth);
      assert.ok(overflow <= 1, 'Horizontal overflow at ' + width);
      if (directory) {
        const capture = async (part: string) =>
          page.screenshot({
            path: join(directory, part + '-' + theme + '-' + width + '.png') as `${string}.png`,
          });
        await capture('goals');
        if (width < 1000) {
          await page.$eval('.goal-settings', (el) => el.scrollIntoView({ block: 'start' }));
          await capture('learning');
        }
      }
    }
  }
}

async function restore(initial: InsightContinuity, prefs: InsightPreferences) {
  let current = await read();
  const owned = current.goals.find((g) => [title, editedTitle].includes(g.title));
  if (owned) current = await api(path, { revision: current.revision, action: 'delete_goal', id: owned.id });
  if (keys.some((key) => initial[key] !== current[key])) {
    await api(path, { revision: current.revision, action: 'settings', ...changes(initial) });
  }
  const latest = await readPreferences();
  if (latest.revision !== prefs.revision) {
    await api(
      preferences,
      {
        revision: latest.revision,
        personalize: prefs.personalize,
        investigate: prefs.investigate,
        sources: prefs.sources,
        reflectOnFeedback: prefs.reflectOnFeedback,
      },
      'PATCH',
    );
  }
  const restored = await read();
  assert.deepEqual(changes(restored), changes(initial));
  assert.equal(restored.goals.length, 0);
  const after = await readPreferences();
  assert.deepEqual({ ...after, revision: prefs.revision }, prefs);
}

const before = await read();
const prefs = await readPreferences();
assert.ok(before.goals.length === 0 && keys.every((key) => !before[key]), 'Use a fresh disposable owner');
assert.ok(
  prefs.sources.every((source) => !source.includes('github')),
  'Use an unconnected fixture',
);
const browser = await puppeteer.launch({ headless: true });
try {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error instanceof Error ? error.name : 'Page error'));
  const responses: string[] = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin !== new URL(apiOrigin).origin) return;
    const route = ['auth/session', 'insights/status', 'insights/preferences', 'insights/continuity'].find(
      (suffix) => url.pathname.endsWith(suffix),
    );
    if (route) responses.push(route + ' ' + response.status());
  });
  await signIn(page);
  try {
    await page.setViewport({ width: 1440, height: 1050 });
    await page.goto(web.origin + '/insights');
    await page.waitForSelector('.insights-page');
    await page.locator('.insight-view-goals').click();
    await page.waitForSelector('.goal-main .insight-empty');
    if (!prefs.personalize) assert.ok(await page.$('.goal-settings input[id$="rememberFeedback"]:disabled'));
    await api(
      preferences,
      {
        revision: prefs.revision,
        personalize: true,
        investigate: true,
        reflectOnFeedback: true,
        sources: [...new Set([...prefs.sources, 'identity', 'learned'])],
      },
      'PATCH',
    );
    await page.goto(goalsUrl);
    await page.waitForSelector('.goal-settings input[id$="reviewBehavior"]:enabled');
    await controls(page);
    await limits(page);
    await edit(page);
    await evidence(page);
    await layouts(page);
    await lifecycle(page);
    assert.deepEqual(errors, []);
  } catch (failure) {
    console.error('Browser progress', {
      loaded: !!(await page.$('.insights-page')),
      goals: !!(await page.$('.goal-layout')),
      responses: responses.slice(-8),
      errors,
    });
    throw failure;
  } finally {
    try {
      await logout(page);
    } finally {
      await context.close();
    }
  }
} finally {
  try {
    await browser.close();
  } finally {
    await restore(before, prefs);
  }
}
console.log(
  'PASS React account options, goal lifecycle, manual and tracked steps, recap, evidence, both themes, mobile and desktop, logout and restoration.',
);
