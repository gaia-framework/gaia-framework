import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

// The package unit suite runs every file excluded from Mocha in Node's isolated test
// processes. File-scoped mocks stay there, and an unfinished or failing native test
// cannot be hidden by the Mocha process exiting.
const root = new URL('../', import.meta.url);
const { ignore: files }: { ignore?: unknown } = JSON.parse(readFileSync(new URL('.mocharc.json', root), 'utf8'));
if (!Array.isArray(files) || !files.length || !files.every((file) => typeof file === 'string'))
  throw new Error('Missing native unit test files');
const result = spawnSync(
  process.execPath,
  ['--require', 'dotenv/config', '--import', 'tsx', '--test', '--test-concurrency=1', ...files],
  { cwd: fileURLToPath(root), stdio: 'inherit' },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
