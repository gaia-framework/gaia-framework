import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chatPackage } from './chat-package.mjs';

async function prepare() {
  const [folder, ...extra] = process.argv.slice(2);
  if (!folder?.trim() || extra.length) {
    throw new Error('Usage: node apps/local-agent/browser/native/prepare.mjs <new-folder>');
  }

  // Read the entire allowlist before creating a new, private directory. Never
  // reuse an existing directory, which could contain unrelated extension code.
  const files = await chatPackage();
  const path = resolve(folder);
  await mkdir(path, { mode: 0o700 });
  const exclusive = { flag: 'wx', mode: 0o600 };
  for (const [name, bytes] of Object.entries(files)) {
    await writeFile(join(path, name), bytes, exclusive);
  }

  console.log('Prepared the optional GAIA Code extension in', path);
  console.log('In chrome://extensions, enable Developer mode and choose Load unpacked.');
  console.log('Open Extension options for desktop setup. Both sharing methods start off.');
}

prepare().catch((error) => {
  if (error.code === 'EEXIST') console.error('Choose a new folder. The existing path was left untouched.');
  else console.error('Could not prepare the extension.', error.message);
  process.exitCode = 1;
});
