import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { OperatorConfigurationFiles } from './OperatorConfigurationFiles.js';

const nativeRoot = process.platform === 'linux' && process.getuid?.() === 0;

test('root-only fixed inputs reject aliases and public permissions and consume enrollment after authorization', { skip: !nativeRoot }, async () => {
  const root = await mkdtemp('/run/gaia-machine-config-test-');
  try {
    const files = new OperatorConfigurationFiles(root), config = join(root, 'config.json'), token = join(root, 'enrollment-token');
    await writeFile(config, '{"version":1}', { mode: 0o600 });
    assert.equal(await files.configuration(), '{"version":1}');
    const value = 'ENROLLMENT_SENTINEL_'.repeat(3); await writeFile(token, value, { mode: 0o600 });
    assert.equal(await files.enrollmentToken(), value);
    await files.removeEnrollmentToken(); assert.equal(await files.enrollmentToken(), undefined);
    await files.removeEnrollmentToken();
    await chmod(config, 0o644); await assert.rejects(files.configuration(), /unsafe/); await chmod(config, 0o600);
    await chmod(root, 0o755); await assert.rejects(files.configuration(), /unsafe/); await chmod(root, 0o700);
    const target = join(root, 'target'); await writeFile(target, 'DO_NOT_DELETE', { mode: 0o600 });
    await symlink(target, token); await assert.rejects(files.removeEnrollmentToken());
    assert.equal(await readFile(target, 'utf8'), 'DO_NOT_DELETE');
    const alias = join(root, 'alias'); await symlink(root, alias);
    await assert.rejects(new OperatorConfigurationFiles(alias).configuration(), /unsafe/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an operator configuration under a writable ancestor is refused', { skip: !nativeRoot }, async () => {
  const root = await mkdtemp('/run/gaia-machine-config-parent-');
  try {
    const child = join(root, 'private'); await mkdir(child, { mode: 0o700 });
    await writeFile(join(child, 'config.json'), '{}', { mode: 0o600 }); await chmod(root, 0o777);
    await assert.rejects(new OperatorConfigurationFiles(child).configuration(), /unsafe/);
  } finally { await chmod(root, 0o700); await rm(root, { recursive: true, force: true }); }
});
