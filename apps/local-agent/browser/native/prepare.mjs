import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// Keep the ordinary, gesture-only installation independent of the chat permissions.
const sources = [
  'extension/share.js',
  'extension/page.js',
  'extension/groups.js',
  'extension/capture.html',
  'extension/capture.js',
  'extension/chat.js',
  'extension/access.js',
  'chat/approval.html',
  'chat/approval.js',
  'chat/options.html',
  'chat/options.css',
  'chat/options.js',
];

async function source(path) {
  const url = new URL('../' + path, import.meta.url);
  if (!(await lstat(url)).isFile()) throw new Error('Expected a regular source file at ' + path);
  return readFile(url);
}

async function prepare() {
  const [folder, ...extra] = process.argv.slice(2);
  if (!folder?.trim() || extra.length) {
    throw new Error('Usage: node apps/local-agent/browser/native/prepare.mjs <new-folder>');
  }

  const base = JSON.parse(await source('extension/manifest.json'));
  const manifest = {
    manifest_version: 3,
    name: 'GAIA Code · Connect from chat',
    version: '0.5.0',
    description:
      'Share selected tabs manually or opt in to connecting an approved tab for one GAIA Code turn.',
    minimum_chrome_version: base.minimum_chrome_version,
    permissions: [...base.permissions, 'debugger', 'storage', 'alarms'],
    optional_host_permissions: ['https://*/*', 'http://127.0.0.1/*'],
    background: { service_worker: 'share.js', type: 'module' },
    action: base.action,
    commands: base.commands,
    options_page: 'options.html',
  };

  // Read the entire allowlist before creating a new, private directory. Never
  // reuse an existing directory, which could contain unrelated extension code.
  const files = await Promise.all(sources.map(source));
  const path = resolve(folder);
  await mkdir(path, { mode: 0o700 });
  const exclusive = { flag: 'wx', mode: 0o600 };
  for (const [index, file] of sources.entries()) {
    await writeFile(join(path, file.split('/').at(-1)), files[index], exclusive);
  }
  await writeFile(join(path, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', exclusive);

  console.log('Prepared the optional GAIA Code extension in', path);
  console.log('In chrome://extensions, enable Developer mode and choose Load unpacked.');
  console.log('Select this folder, then open Extension options for desktop setup. Chat access starts off.');
}

prepare().catch((error) => {
  if (error.code === 'EEXIST') console.error('Choose a new folder. The existing path was left untouched.');
  else console.error('Could not prepare the extension.', error.message);
  process.exitCode = 1;
});
