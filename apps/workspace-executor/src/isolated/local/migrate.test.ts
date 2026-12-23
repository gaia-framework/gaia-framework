import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { CommandJournal } from '../../runtime/CommandJournal.js';
import { migrateLocalJournal } from './migrate.js';

// The migration runs on Linux and requires directory fsync.
const linux = { skip: process.platform !== 'linux' };

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gaia-journal-migration-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previous = join(root, 'previous', 'commands');
  const destination = join(root, 'private', 'commands');
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  const original = new CommandJournal(previous);
  const journal = new CommandJournal(destination);
  const migrate = () => migrateLocalJournal(previous, destination, workspace);
  return { previous, destination, workspace, original, journal, migrate };
}

test('missing local journals need no migration and invalid sources are refused', async t => {
  const { previous, destination, migrate } = await fixture(t);
  await migrate();
  await assert.rejects(stat(destination), { code: 'ENOENT' });
  await mkdir(dirname(previous));
  await writeFile(previous, 'not a directory');
  await assert.rejects(migrate(), /Invalid prior command directory/);
  await assert.rejects(stat(destination), { code: 'ENOENT' });
});

test('migration preserves replay protection without trusting prior results or overwriting private receipts', linux, async t => {
  const { previous, destination, original, journal, migrate } = await fixture(t);
  const request = { id: 'prior-command', action: 'exec', payload: { command: 'sample' } };
  const retained = { ...request, id: 'already-private' };
  const response = { id: retained.id, action: retained.action, success: true, payload: 'trusted result' };
  for (const entry of [request, retained]) {
    await original.execute(entry, async () => ({ id: entry.id, action: entry.action, success: true, payload: 'old result' }));
  }
  await journal.execute(retained, async () => response);
  await writeFile(join(previous, 'unrelated.json'), '{}');
  const names = (await readdir(previous)).sort();
  const bytes = () => Promise.all(names.map(name => readFile(join(previous, name))));
  const before = await bytes();
  await migrate();
  await migrate();

  assert.deepEqual((await readdir(previous)).sort(), names);
  assert.deepEqual(await bytes(), before);
  assert.deepEqual((await readdir(destination)).sort(), names.filter(name => name !== 'unrelated.json'));
  assert.deepEqual(await journal.inspect(request.id), { commandId: request.id, status: 'outcome_unknown' });
  const mustNotRun = async () => assert.fail('Previous command executed again');
  assert.equal((await journal.execute(request, mustNotRun)).error, 'command_outcome_unknown');
  assert.deepEqual(await journal.execute(retained, mustNotRun), response);
});

test('migration restores the saved workspace directory without changing its contents', linux, async t => {
  const { workspace, original, journal, migrate } = await fixture(t);
  const cwd = join(workspace, 'nested', 'project files');
  await mkdir(cwd, { recursive: true });
  const file = join(cwd, 'retained.txt');
  await writeFile(file, 'existing file');
  await original.saveWorkingDirectory(cwd);
  await migrate();
  await migrate();
  assert.equal(await journal.loadWorkingDirectory(), cwd);
  assert.equal(await original.loadWorkingDirectory(), cwd);
  assert.equal(await readFile(file, 'utf8'), 'existing file');
});

test('migration leaves legacy filenames intact when the action protocol cannot represent the prior directory', linux, async t => {
  const { workspace, original, journal, migrate } = await fixture(t);
  for (const name of ['literal\\slash', 'a\tb']) {
    const cwd = join(workspace, name);
    await mkdir(cwd);
    await writeFile(join(cwd, 'untouched'), 'saved');
    await original.saveWorkingDirectory(cwd);
    await migrate();
    assert.equal(await journal.loadWorkingDirectory(), workspace);
    assert.equal(await original.loadWorkingDirectory(), cwd);
    assert.equal(await readFile(join(cwd, 'untouched'), 'utf8'), 'saved');
  }
});

test('migration falls back to the workspace root if the saved directory disappeared', linux, async t => {
  const { workspace, original, journal, migrate } = await fixture(t);
  const cwd = join(workspace, 'deleted');
  await mkdir(cwd);
  await original.saveWorkingDirectory(cwd);
  await rm(cwd, { recursive: true });
  await migrate();
  assert.equal(await journal.loadWorkingDirectory(), workspace);
  assert.equal(await original.loadWorkingDirectory(), cwd);
  await assert.rejects(stat(cwd), { code: 'ENOENT' });
});

test('migration refuses both a sibling path and an in-workspace link to that sibling', linux, async t => {
  const { workspace, original, journal, migrate } = await fixture(t);
  const sibling = workspace + '-other';
  await mkdir(sibling);
  await original.saveWorkingDirectory(sibling);
  await assert.rejects(migrate(), /Invalid prior working directory/);
  const link = join(workspace, 'external');
  await symlink(sibling, link);
  await original.saveWorkingDirectory(link);
  await assert.rejects(migrate(), /outside workspace storage/);
  assert.equal(await journal.loadWorkingDirectory(), undefined);
  assert.equal(await original.loadWorkingDirectory(), link);
});
