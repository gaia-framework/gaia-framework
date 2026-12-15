import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Page } from 'puppeteer';

const fixture = JSON.parse(await readFile(process.env.GAIA_INSIGHTS_FIXTURE_FILE!, 'utf8'));
const api = fixture.GAIA_INSIGHTS_FIXTURE_API as string;
const web = new URL(process.env.GAIA_INSIGHTS_WEB_URL!);
const base = new URL(api);
assert(
  base.hostname === '127.0.0.1' && web.hostname === base.hostname,
  'Use isolated loopback fixtures only.',
);
export { api, web };
export const authorization = 'Bearer ' + fixture.GAIA_INSIGHTS_FIXTURE_TOKEN;

export async function signIn(page: Page) {
  const login = await fetch(api + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify({ email: fixture.email, password: fixture.password }),
    redirect: 'error',
  });
  assert.equal(login.status, 200);
  for (const header of login.headers.getSetCookie()) {
    const pair = header.split(';')[0];
    const index = pair.indexOf('=');
    await page.browserContext().setCookie({
      name: pair.slice(0, index),
      value: pair.slice(index + 1),
      domain: base.hostname,
      path: '/',
    });
  }
  await page.evaluateOnNewDocument(`window._env_ = { VITE_API_BASE_URL: ${JSON.stringify(base.origin)} };`);
}

export async function logout(page: Page) {
  const cookie = (await page.browserContext().cookies())
    .map(({ name, value }) => name + '=' + value)
    .join('; ');
  const headers = { cookie, origin: web.origin, 'x-gaia-client': 'gaia-web' };
  const session = await fetch(api + '/auth/session', { headers, redirect: 'error' });
  assert.ok(session.ok, 'Read disposable browser session');
  const { csrfToken } = await session.json();
  const result = await fetch(api + '/auth/logout', {
    method: 'POST',
    headers: { ...headers, 'x-gaia-csrf': csrfToken },
    redirect: 'error',
  });
  assert.ok(result.ok, 'Log out disposable browser session');
}
