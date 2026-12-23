import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';

export const root = '/me/insights';
const fixtureSchema = z.object({
  GAIA_INSIGHTS_FIXTURE_API: z.string().regex(/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/),
  GAIA_INSIGHTS_FIXTURE_TOKEN: z.string().min(1),
  directory: z.string(),
  email: z.literal('insights-test@example.invalid'),
});

async function isolatedFixture() {
  const file = process.env.GAIA_INSIGHTS_FIXTURE_FILE;
  assert.ok(
    file && process.argv.includes('--disposable-owner'),
    'Run against a separate disposable Insights owner.',
  );
  const parsed = fixtureSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
  assert.ok(parsed.success, 'Expected a local Insights acceptance fixture.');
  const directory = await realpath(parsed.data.directory);
  assert.equal(dirname(directory), await realpath(tmpdir()));
  assert.match(basename(directory), /^gaia-insights-acceptance-[\w-]+$/);
  const filename = join(directory, 'test.sqlite');
  assert.equal(await realpath(filename), filename);
  return { ...parsed.data, filename };
}

export const fixture = await isolatedFixture();

function fixtureUrl(path: string): URL {
  // Route data must never select the origin that receives the fixture token.
  const target = new URL(fixture.GAIA_INSIGHTS_FIXTURE_API);
  const separator = path.indexOf('?');
  const route = separator < 0 ? path : path.slice(0, separator);
  assert(route.startsWith('/') && !route.startsWith('//'), 'Expected a fixture API path');

  target.pathname += route;
  target.search = separator < 0 ? '' : path.slice(separator);
  assert(target.pathname.startsWith('/api/v1/'), 'Expected a route within the fixture API');
  return target;
}

export async function api(path: string, body?: object, method = body ? 'POST' : 'GET', expected?: number) {
  const result = await fetch(fixtureUrl(path), {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: {
      authorization: 'Bearer ' + fixture.GAIA_INSIGHTS_FIXTURE_TOKEN,
      'content-type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  assert.ok(
    expected ? result.status === expected : result.ok,
    method + ' ' + path + ' returned ' + result.status,
  );
  return result.status === 204 ? {} : result.json();
}

const planningState = z.object({
  revision: z.int().nonnegative(),
  goals: z.array(z.object({
    title: z.string(),
    steps: z.array(z.object({ label: z.string(), done: z.boolean() })),
  })),
  situations: z.array(z.object({ summary: z.string() })),
});

export async function readPlanningState() {
  return planningState.parse(await api(root + '/continuity'));
}

export async function waitFor<T>(read: () => Promise<T | undefined>, name: string): Promise<T> {
  for (let attempt = 0; attempt < 90; attempt++) {
    const value = await read();
    if (value !== undefined) return value;
    await sleep(1000);
  }
  throw new Error('Timed out waiting for ' + name);
}
