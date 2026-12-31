import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fingerprint, folderTargets } from '../../tools/folderTargets.ts';

test('bind only the approved children and unlink without touching a missing checkout', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'code-folder-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'projects');
  const repository = join(folder, 'client');
  const config = join(root, 'grants.json');
  const keyFile = join(root, 'key');
  mkdirSync(repository, { recursive: true });
  writeFileSync(keyFile, Buffer.alloc(32));
  const grant = { folder, repository, keyFile, branch: 'develop', revision: 'v1' };
  const write = (path: string) => writeFileSync(config, JSON.stringify({ grants: {
    client: { ...grant, repository: path }, other: { ...grant, folder: undefined },
  } }));
  const args = ['calendar', config, folder, 'me', 'device', 'Studio PC'];
  const existing = { id: 'other', name: 'Other', branch: 'main' };
  write(repository);
  const preview = folderTargets([existing], 'link-folder', args);
  assert.equal(preview.apply, false);
  const { targets, apply } = folderTargets([existing], 'link-folder', [...args, '--apply']);
  assert.ok(apply);
  assert.deepEqual(targets, preview.targets);
  assert.equal(targets.length, 2);
  assert.equal(targets[1].repositoryGroup, 'calendar');
  assert.equal(targets[1].repositoryPathHash, fingerprint(repository));
  assert.equal(targets[1].github, undefined);
  assert.equal(folderTargets(targets, 'link-folder', [...args, '--apply']).apply, false);
  assert.throws(() => folderTargets([{ ...targets[1], branch: 'main' }], 'link-folder', args));
  write(root);
  assert.throws(() => folderTargets([], 'link-folder', args));
  renameSync(folder, join(root, 'moved'));
  assert.equal(folderTargets(targets, 'unlink-folder', args).apply, false);
  assert.deepEqual(folderTargets(targets, 'unlink-folder', [...args, '--apply']), { targets: [existing], apply: true });
});

test('normalize Windows aliases while preserving Unix case and rejecting incomplete requests', () => {
  assert.equal(fingerprint('D:\\Projects\\client'), fingerprint('d:/projects/client/'));
  assert.notEqual(fingerprint('/src/A'), fingerprint('/src/a'));
  assert.throws(() => folderTargets([], 'link-folder', ['calendar', 'grants.json']), /Use link-folder/);
});
