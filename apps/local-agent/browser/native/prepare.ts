import { mkdir, writeFile, lstat, readdir, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatPackage } from './chat-package.ts';

async function verifyToolbar(builtIn: string, files: Record<string, Buffer>) {
  for (const dir of [dirname(dirname(builtIn)), dirname(builtIn), builtIn]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory()) throw new Error('The build output must not be linked.');
  }
  for (const entry of await readdir(builtIn, { withFileTypes: true })) {
    if (!entry.isFile() || !Object.hasOwn(files, entry.name)) {
      throw new Error('Unexpected files in the toolbar build. Choose a fresh output directory.');
    }
  }
}

async function prepare() {
  const toolbar = process.argv[2] === '--toolbar';
  const [folder, ...extra] = process.argv.slice(toolbar ? 3 : 2);
  if (!folder?.trim() || extra.length) {
    throw new Error('Usage: node apps/local-agent/browser/native/prepare.ts [--toolbar] <new-folder>');
  }

  // Only refresh the fixed toolbar build directory. Never overwrite an
  // arbitrary folder or leave unrelated scripts in a generated extension.
  const files = await chatPackage(toolbar);
  const path = resolve(folder);
  const builtIn = fileURLToPath(new URL('../../dist/browser/extension', import.meta.url));
  const refresh = toolbar && path === builtIn;
  if (refresh) {
    await verifyToolbar(builtIn, files);
  } else {
    await mkdir(path, { mode: 0o700 });
  }
  const exclusive = { flag: 'wx', mode: 0o600 };
  for (const [name, bytes] of Object.entries(files)) {
    if (refresh) await rm(join(builtIn, name), { force: true });
    await writeFile(join(path, name), bytes, exclusive);
  }

  console.log('Prepared the optional GAIA Code extension in', path);
  console.log('In chrome://extensions, enable Developer mode and choose Load unpacked.');
  if (!toolbar) console.log('Open Extension options for desktop setup. Both sharing methods start off.');
}

await prepare().catch((error) => {
  if (error.code === 'EEXIST') console.error('Choose a new folder. The existing path was left untouched.');
  else console.error('Could not prepare the extension.', error.message);
  process.exitCode = 1;
});
