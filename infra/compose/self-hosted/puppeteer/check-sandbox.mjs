// Pass on stdin to the backend image so Node resolves the packaged Puppeteer.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';

assert.equal(process.env.GAIA_CONFIG_tools_puppeteer_requireSandbox, 'true', 'Apply the Chromium sandbox overlay first.');
assert.notEqual(process.getuid(), 0, 'Chromium must run as a non-root user.');
const browser = await puppeteer.launch({
  headless: true,
  pipe: true,
  env: { HOME: process.env.HOME, PATH: process.env.PATH, LANG: 'C' },
});
try {
  const page = await browser.newPage();
  await page.goto('chrome://sandbox/');
  const status = await page.evaluate(() => document.body.innerText);
  console.log(status);
  assert.match(status, /PID namespaces\s+Yes/);
  assert.match(status, /Network namespaces\s+Yes/);
  assert.match(status, /Seccomp-BPF sandbox\s+Yes/);
} finally {
  await browser.close();
}
