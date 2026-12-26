// Optional browser leg of tls-mfa.mjs. Uses only a synthetic owner and an ephemeral test certificate.
import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import puppeteer from 'puppeteer';

function serveAssistant(api, cert, key, directory) {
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

async function clickButton(page, label) {
  const button = await page.waitForFunction(
    (text) =>
      [...document.querySelectorAll('button')].find(
        (element) => element.innerText === text && !element.disabled && element.getClientRects().length,
      ),
    {},
    label,
  );
  await button.asElement().click();
  await button.dispose();
}

async function signIn(page, web, password, otp) {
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

async function pairAndDisconnect(page, web, api, call) {
  await page.goto(web + '/code', { waitUntil: 'domcontentloaded' });
  await clickButton(page, 'Pair GAIA Code');
  await page.waitForSelector('#code-pair-secret', { visible: true });
  assert.equal(await page.$eval('#code-pair-server', (input) => input.value), api + '/api/v1');
  assert.equal(await page.$eval('#code-pair-secret', (input) => input.type), 'password');
  const code = await page.$eval('#code-pair-secret', (input) => input.value);
  const { token } = (await call('/code/exchange', { code })).data;
  assert.ok(token);
  const device = { authorization: 'Bearer ' + token };
  assert.equal((await call('/code/capabilities', undefined, device)).status, 200);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.modal', { hidden: true });
  await clickButton(page, 'Paired sessions');
  await clickButton(page, 'Disconnect');
  await clickButton(page, 'Confirm disconnect');
  await page.waitForFunction(() => document.body.innerText.includes('No active pairings.'));
  assert.equal((await call('/code/capabilities', undefined, device)).status, 401);
}

export async function verifyBrowserMfa({ api, web, cert, key, password, otp, call }) {
  const directory = resolve('apps/frontend/build');
  await access(join(directory, 'index.html'));
  const server = serveAssistant(api, cert, key, directory);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    const ephemeralKey = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' });
    const pin = createHash('sha256').update(ephemeralKey).digest('base64');
    browser = await puppeteer.launch({
      headless: true,
      args: [
        '--ignore-certificate-errors-spki-list=' + pin,
        '--host-resolver-rules=MAP assistant.gaia.test:443 127.0.0.1:' +
          server.address().port +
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
    await pairAndDisconnect(page, web, api, call);
    console.log('PASS browser email sign-in, TOTP, pairing, device access and disconnect');
  } finally {
    await browser?.close();
    server.closeAllConnections();
    server.close();
  }
}
