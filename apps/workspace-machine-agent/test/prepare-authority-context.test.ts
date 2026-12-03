import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const prepare = fileURLToPath(new URL('./prepare-authority-context.ts', import.meta.url));

async function privateTemp(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-authority-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const builds = join(directory, 'builds');
  await mkdir(builds);
  const env = { ...process.env, TMPDIR: builds, TMP: builds, TEMP: builds };
  return { directory, builds, env };
}

test('prepares the authority build from another working directory', async (t) => {
  const { directory, builds, env } = await privateTemp(t);
  const { stdout } = await exec(process.execPath, [prepare], { cwd: directory, env });
  const context = JSON.parse(stdout).directory as string;

  assert.equal(dirname(context), builds);
  assert.deepEqual(await readdir(builds), [basename(context)]);
  assert.ok((await stat(join(context, 'protocol.tgz'))).size > 0);
  const dockerfile = await readFile(join(context, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /authorityFixture\.acceptance\.js/);
});

test('removes a partial authority context after a missing build input', async (t) => {
  const { directory, builds, env } = await privateTemp(t);
  const fixture = join(directory, 'apps', 'workspace-machine-agent', 'test');
  await mkdir(fixture, { recursive: true });
  const script = join(fixture, 'prepare-authority-context.ts');
  await copyFile(prepare, script);
  await copyFile(new URL('./authority.Dockerfile', import.meta.url), join(fixture, 'authority.Dockerfile'));

  await assert.rejects(
    exec(process.execPath, [script], { cwd: directory, env }),
    (error: Error) => error.message.includes('ENOENT') && error.message.includes('yarn-4.12.0.cjs'),
  );
  assert.deepEqual(await readdir(builds), []);
});
