import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

const supported = process.platform === 'linux' && process.getuid?.() === 0;
const moduleUrl = new URL('./MachineCapacityNativeInstallation.js', import.meta.url).href;
// Restrictive umask lives in an isolated child, never in the test runner or product process.
const setup = `
import assert from 'node:assert/strict';
import { mkdtemp, readFile, lstat, rm, writeFile, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOriginalNativeInstallationFile, createOriginalNativeInstallationDirectory, closeOriginalNativeInstallationFile } from ${JSON.stringify(moduleUrl)};
process.umask(0o077);
const root = await mkdtemp(join(tmpdir(), 'gaia-native-creation-'));
const owners = [];
const owner = () => {
  const value = { opened: [], acquisitions: [], commands: [], deadline: performance.now() + 10000,
    expired: false, firstError: undefined, failed: false, entered: false, initialStateClosed: false };
  owners.push(value); return value;
};
try {
`;
const close = `
  assert.equal(process.umask(), 0o077);
} finally {
  for (const value of owners) for (const held of [...value.opened].reverse()) await closeOriginalNativeInstallationFile(held);
  await rm(root, { recursive: true, force: true });
}
`;
function run(body: string): void {
  const child = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: setup + body + close, encoding: 'utf8', timeout: 15000,
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  assert.equal(child.status, 0, child.stderr || child.stdout);
}

test('native preparation creates exact private/public file and drop-in modes under umask077', { skip: !supported }, () => {
  run(String.raw`
  const held = owner();
  const records = [
    [join(root, 'entered.json'), 0o600, Buffer.from('private entered record\n')],
    [join(root, 'gaiaworkloads.slice'), 0o644, Buffer.from('[Slice]\n')],
  ];
  for (const [path, mode, bytes] of records) await createOriginalNativeInstallationFile(held, path, bytes, mode);
  const directory = join(root, 'gaiaworkloads.slice.d');
  await createOriginalNativeInstallationDirectory(held, directory, 0o755);
  assert.equal((await lstat(directory)).mode & 0o7777, 0o755);
  records.push([join(directory, '10-native-total.conf'), 0o644, Buffer.from('[Slice]\nMemoryMax=2147483648\n')]);
  await createOriginalNativeInstallationFile(held, records[2][0], records[2][2], records[2][1]);
  for (const [path, mode, bytes] of records) {
    const info = await lstat(path);
    assert(info.isFile()); assert.equal(info.uid, 0); assert.equal(info.nlink, 1);
    assert.equal(info.mode & 0o7777, mode); assert.deepEqual(await readFile(path), bytes);
  }
  `);
});

test('native preparation never adopts or chmods an existing file, directory or symlink', { skip: !supported }, () => {
  run(String.raw`
  const existing = join(root, 'retained');
  await writeFile(existing, 'original', { mode: 0o600 });
  const before = await lstat(existing);
  await assert.rejects(createOriginalNativeInstallationFile(owner(), existing, Buffer.from('replacement'), 0o644));
  assert.equal((await lstat(existing)).ino, before.ino);
  assert.equal((await lstat(existing)).mode & 0o7777, 0o600);
  assert.equal(await readFile(existing, 'utf8'), 'original');
  const alias = join(root, 'alias'); await symlink(existing, alias);
  await assert.rejects(createOriginalNativeInstallationFile(owner(), alias, Buffer.from('replacement'), 0o644));
  assert((await lstat(alias)).isSymbolicLink());
  const directory = join(root, 'retained-directory'); await mkdir(directory, { mode: 0o700 });
  await assert.rejects(createOriginalNativeInstallationDirectory(owner(), directory, 0o755));
  assert.equal((await lstat(directory)).mode & 0o7777, 0o700);
  `);
});
