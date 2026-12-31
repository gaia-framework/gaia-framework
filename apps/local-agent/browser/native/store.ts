import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { chatPackage } from './chat-package.ts';

// Reuse the repository's pinned ZIP tooling only on the build machine.
const backend = createRequire(new URL('../../../../packages/backend-core/package.json', import.meta.url));
const { zipSync } = backend('fflate');

async function build() {
  const [output, ...extra] = process.argv.slice(2);
  if (!output?.toLowerCase().endsWith('.zip') || extra.length) {
    throw new Error('Usage: node apps/local-agent/browser/native/store.ts <new-file.zip>');
  }
  const files = await chatPackage();
  // ZIP stores a local calendar time. Use the same wall time in every time zone.
  const zip = zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) });
  await writeFile(resolve(output), zip, { flag: 'wx', mode: 0o600 });
  const { name, version } = JSON.parse(files['manifest.json'].toString('utf8'));
  console.log(name, version, '·', Object.keys(files).length, 'files ·', zip.length, 'bytes');
  console.log('SHA-256', createHash('sha256').update(zip).digest('hex'));
}

await build().catch((error) => {
  if (error.code === 'EEXIST') console.error('Choose a new ZIP name. The existing path was left untouched.');
  else console.error('Could not build the store package.', error.message);
  process.exitCode = 1;
});
