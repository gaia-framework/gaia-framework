import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const backend = createRequire(new URL('../../../../../packages/backend-core/package.json', import.meta.url));
const { unzipSync }: typeof import('fflate') = backend('fflate');
const store = fileURLToPath(new URL('../../native/store.ts', import.meta.url));
const prepare = fileURLToPath(new URL('../../native/prepare.ts', import.meta.url));

async function temporary(t: import('node:test').TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-store-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function build(directory: string, timezone: string) {
  const output = join(directory, timezone + ' extension.zip');
  const log = execFileSync(process.execPath, [store, output], {
    cwd: directory,
    env: { ...process.env, TZ: timezone },
    encoding: 'utf8',
  });
  const bytes = await readFile(output);
  assert.ok(log.includes(createHash('sha256').update(bytes).digest('hex')));
  return bytes;
}

test('store and unpacked builds match exactly, across time zones and unrelated neighboring files', async (t) => {
  const directory = await temporary(t);
  const unpacked = join(directory, 'Chat extension');
  execFileSync(process.execPath, [prepare, unpacked]);
  const zip = await build(directory, 'UTC');
  await writeFile(join(directory, 'bridge.json'), 'synthetic private material');
  assert.deepEqual(zip, await build(directory, 'EST'));
  const files = unzipSync(zip);
  assert.deepEqual(Object.keys(files).sort(), (await readdir(unpacked)).sort());
  for (const [name, bytes] of Object.entries(files)) {
    assert.match(name, /^[a-z0-9]+\.(?:js|css|html|png|json)$/);
    assert.deepEqual(Buffer.from(bytes), await readFile(join(unpacked, name)));
  }

  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.minimum_chrome_version, '116');
  assert.deepEqual(manifest.background, { service_worker: 'share.js', type: 'module' });
  assert.deepEqual(manifest.permissions, [
    'activeTab',
    'tabCapture',
    'tabGroups',
    'offscreen',
    'scripting',
    'nativeMessaging',
    'debugger',
    'storage',
    'alarms',
  ]);
  for (const key of ['key', 'update_url', 'externally_connectable', 'web_accessible_resources']) {
    assert.equal(manifest[key], undefined);
  }
  assert.deepEqual(manifest.action.default_icon, manifest.icons);
  for (const size of [16, 32, 48, 128]) {
    const png = Buffer.from(files[manifest.icons[size]]);
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});

test('store builds refuse invalid output names and never overwrite an existing package', async (t) => {
  const directory = await temporary(t);
  const existing = join(directory, 'prior.zip');
  await writeFile(existing, 'prior release');
  for (const args of [[], [join(directory, 'not-a-zip')], [existing, '--force'], [existing]]) {
    const result = spawnSync(process.execPath, [store, ...args]);
    assert.equal(result.status, 1);
  }
  assert.equal(await readFile(existing, 'utf8'), 'prior release');
  assert.deepEqual(await readdir(directory), ['prior.zip']);
});

test('Chrome for Testing accepts the archived MV3 service worker with sharing disabled', async (t) => {
  const directory = await temporary(t);
  const files = unzipSync(await build(directory, 'UTC'));
  const unpacked = join(directory, 'archive');
  await mkdir(unpacked);
  for (const [name, bytes] of Object.entries(files)) {
    assert.match(name, /^[a-z0-9]+\.[a-z]+$/);
    await writeFile(join(unpacked, name), bytes, { flag: 'wx' });
  }
  const { default: puppeteer }: typeof import('puppeteer') = await import(
    pathToFileURL(backend.resolve('puppeteer')).href
  );
  const browser = await puppeteer.launch({ headless: true, pipe: true, enableExtensions: true });
  try {
    const id = await browser.installExtension(unpacked);
    const origin = 'chrome-extension://' + id + '/';
    await browser.waitForTarget((target) => target.url() === origin + 'share.js', { timeout: 10000 });
    const target = await browser.waitForTarget((item) => item.url() === origin + 'options.html', {
      timeout: 10000,
    });
    const page = await target.page();
    assert.ok(page);
    await page.waitForSelector('#connect:enabled', { timeout: 5000 });
    await page.waitForSelector('#toolbar:enabled', { timeout: 5000 });
    assert.deepEqual(await page.$$eval('[role=switch]', (items) => items.map((el) => el.ariaChecked)), [
      'false',
      'false',
    ]);
    await page.click('#toolbar');
    await page.waitForSelector('#toolbar:enabled[aria-checked="true"]', { timeout: 5000 });
    await page.reload();
    await page.waitForSelector('#toolbar:enabled', { timeout: 5000 });
    assert.equal(await page.$eval('#toolbar', (el) => el.ariaChecked), 'true');
    assert.deepEqual(await page.evaluate(async () => (await chrome.permissions.getAll()).origins), []);
  } finally {
    await browser.close();
  }
});
