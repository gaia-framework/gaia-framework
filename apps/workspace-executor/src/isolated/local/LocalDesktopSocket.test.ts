import assert from 'node:assert/strict';
import { once } from 'node:events';
import { lstat, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareLocalDesktopSocket } from './LocalDesktopSocket.js';

test('a Local Docker desktop restart reuses only a stale action socket', { skip: process.platform !== 'linux' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-local-desktop-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const socket = join(root, 'action.sock');
  await prepareLocalDesktopSocket(socket);
  const fixture = createServer(peer => peer.end());
  fixture.listen(socket);
  await once(fixture, 'listening');
  const stale = join(root, 'stale.sock');
  try {
    await assert.rejects(prepareLocalDesktopSocket(socket), /already running/);
    assert((await lstat(socket)).isSocket());
    // Preserve a listener's filesystem entry after close, as on abrupt process death.
    await rename(socket, stale);
  } finally {
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
  await rename(stale, socket);
  await prepareLocalDesktopSocket(socket);
  await assert.rejects(lstat(socket), { code: 'ENOENT' });
  fixture.listen(socket);
  await once(fixture, 'listening');
  await new Promise<void>(resolve => fixture.close(() => resolve()));

  await writeFile(socket, 'unchanged');
  await assert.rejects(prepareLocalDesktopSocket(socket), /Unexpected/);
  const link = join(root, 'link');
  await symlink(socket, link);
  await assert.rejects(prepareLocalDesktopSocket(link), /Unexpected/);
  assert.equal(await readFile(socket, 'utf8'), 'unchanged');
  assert((await lstat(link)).isSymbolicLink());
});
