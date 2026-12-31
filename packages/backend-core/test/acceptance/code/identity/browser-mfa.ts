// Optional browser leg of tls-mfa.ts. Uses only a synthetic owner and an ephemeral test certificate.
import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import type { TOTP } from 'otpauth';
import puppeteer, { type Page } from 'puppeteer';

import type { SessionPayload } from './session-transport.ts';

type Credentials = { email: string; password: string };
type TlsCall = (
  path: string,
  body?: unknown,
  session?: Record<string, string>,
) => Promise<{ status: number; data: SessionPayload }>;
interface BrowserFixture {
  api: string;
  web: string;
  cert: Buffer;
  key: Buffer;
  password: Credentials;
  otp: TOTP;
  call: TlsCall;
}

function serveAssistant(api: string, cert: Buffer, key: Buffer, directory: string) {
  const app = express();
  app.get('/env-config.js', (_, response) => {
    const config = {
      VITE_API_BASE_URL: api,
      VITE_API_BASE_PATH: '/api/v1',
      VITE_GAIA_AUTH_EMAIL_ENABLED: 'true',
      VITE_GAIA_AUTH_TOTP_ENABLED: 'true',
      VITE_GAIA_CODE_PREVIEW: 'true',
    };
    response.type('js').send('window._env_ = ' + JSON.stringify(config));
  });
  app.use(express.static(directory));
  app.use((_, response) => response.sendFile('index.html', { root: directory }));
  return createServer({ cert, key }, app);
}

async function clickButton(page: Page, label: string) {
  const button = await page.waitForFunction(
    (text) =>
      Array.from(document.querySelectorAll('button')).find(
        (element) => element.innerText === text && !element.disabled && element.getClientRects().length,
      ),
    {},
    label,
  );
  try {
    assert.ok('click' in button, 'Expected a visible button');
    await button.click();
  } finally {
    await button.dispose();
  }
}

async function signIn(page: Page, web: string, password: Credentials, otp: TOTP) {
  await page.goto(web + '/code', { waitUntil: 'domcontentloaded' });
  await clickButton(page, 'Sign In with Email');
  await page.waitForSelector('input[type=email]', { visible: true });
  await page.type('input[type=email]', password.email);
  await page.type('input[type=password]', password.password);
  await page.click('.modal button[type=submit]');
  await page.waitForSelector('#login-totp-code', { visible: true });
  assert.equal(await page.$('#code-pair-secret'), null);
  // Enrollment already consumed a code. Avoid typing across a period boundary.
  const period = otp.period * 1000;
  await delay(period - (Date.now() % period) + 500);
  await page.type('#login-totp-code', otp.generate());
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/auth/totp/login/complete') && r.request().method() === 'POST',
    ),
    page.click('.modal:has(#login-totp-code) button[type=submit]'),
  ]);
  assert.equal(response.status(), 200);
  await page.waitForSelector('#login-totp-code', { hidden: true });
}

async function signOut(page: Page, api: string) {
  const loggedOut = await page.evaluate(async (origin) => {
    const headers = { 'x-gaia-client': 'gaia-web' };
    const session = await fetch(origin + '/api/v1/auth/session', { credentials: 'include', headers });
    if (!session.ok) return false;
    const { csrfToken } = await session.json();
    const response = await fetch(origin + '/api/v1/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { ...headers, 'x-gaia-csrf': csrfToken },
    });
    return response.ok;
  }, api);
  assert.ok(loggedOut, 'Expected the temporary browser session to sign out');
}

async function pairAndDisconnect(page: Page, web: string, api: string, call: TlsCall) {
  await page.goto(web + '/code', { waitUntil: 'domcontentloaded' });
  await clickButton(page, 'Devices');
  await clickButton(page, 'Pair GAIA Code');
  await page.waitForSelector('#code-pair-secret', { visible: true });
  assert.equal(
    await page.$eval('#code-pair-server', (input) => (input as HTMLInputElement).value),
    api + '/api/v1',
  );
  assert.equal(
    await page.$eval('#code-pair-secret', (input) => (input as HTMLInputElement).type),
    'password',
  );
  const code = await page.$eval('#code-pair-secret', (input) => (input as HTMLInputElement).value);
  const { token } = (await call('/code/exchange', { code })).data;
  assert.ok(token);
  const device = { authorization: 'Bearer ' + token };
  assert.equal((await call('/code/capabilities', undefined, device)).status, 200);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.code-pairing', { hidden: true });
  await clickButton(page, 'Paired sessions');
  await clickButton(page, 'Disconnect');
  await clickButton(page, 'Confirm disconnect');
  await page.waitForFunction(() => document.body.innerText.includes('No active pairings.'));
  assert.equal((await call('/code/capabilities', undefined, device)).status, 401);
}

export async function verifyBrowserMfa({ api, web, cert, key, password, otp, call }: BrowserFixture) {
  const directory = resolve('apps/frontend/build');
  await access(join(directory, 'index.html'));
  const server = serveAssistant(api, cert, key, directory);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const ephemeralKey = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' });
    const pin = createHash('sha256').update(ephemeralKey).digest('base64');
    browser = await puppeteer.launch({
      headless: true,
      args: [
        '--ignore-certificate-errors-spki-list=' + pin,
        '--host-resolver-rules=MAP assistant.gaia.test:443 127.0.0.1:' +
          address.port +
          ', MAP api.gaia.test 127.0.0.1',
      ],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 380, height: 710 });
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.origin === web || url.origin === api || url.protocol === 'data:') void req.continue();
      else void req.abort();
    });
    await signIn(page, web, password, otp);
    const errors: unknown[] = [];
    await pairAndDisconnect(page, web, api, call).catch((error) => errors.push(error));
    await signOut(page, api).catch((error) => errors.push(error));
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Browser pairing and logout failed');
    console.log('PASS browser email sign-in, TOTP, pairing, device access, disconnect and sign-out');
  } finally {
    await browser?.close();
    server.closeAllConnections();
    server.close();
  }
}
