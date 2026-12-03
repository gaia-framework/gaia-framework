import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, link, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { ExclusiveAgentProcessLock } from './ExclusiveAgentProcessLock.js';

const linux = process.platform === 'linux';

test('independent opens cannot acquire a retained lock; release permits a successor', { skip: !linux }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-machine-lock-'));
  try {
    const state = new ProtectedStateDirectory(root), first = await ExclusiveAgentProcessLock.acquire(state);
    try { await assert.rejects(ExclusiveAgentProcessLock.acquire(state), /Another machine agent/); }
    finally { await first.release(); }
    const successor = await ExclusiveAgentProcessLock.acquire(state);
    await successor.release();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a killed owning process releases the host lock without deleting its file', { skip: !linux, timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-machine-lock-kill-'));
  const lockModule = new URL('./ExclusiveAgentProcessLock.js', import.meta.url).href;
  const stateModule = new URL('../state/ProtectedStateDirectory.js', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import { ExclusiveAgentProcessLock } from ${JSON.stringify(lockModule)};
     import { ProtectedStateDirectory } from ${JSON.stringify(stateModule)};
     const lock = await ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory(${JSON.stringify(root)}));
     process.stdout.write('locked'); setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', bytes => bytes.toString() === 'locked' ? resolve() : reject(new Error('Unexpected lock child output')));
      child.once('error', reject); child.once('exit', () => reject(new Error('Lock child exited before readiness')));
    });
    await assert.rejects(ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory(root)), /Another machine agent/);
    const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended;
    const next = await ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory(root)); await next.release();
  } finally {
    if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended; }
    await rm(root, { recursive: true, force: true });
  }
});

test('refuses symbolic and hard-linked lock files', { skip: !linux }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-machine-lock-alias-'));
  try {
    const state = new ProtectedStateDirectory(root); await state.initialize();
    const directory = await state.directory('runtime'), target = join(root, 'other');
    await writeFile(target, '', { mode: 0o600 });
    const lock = join(directory, 'agent.lock');
    await symlink(target, lock); await assert.rejects(ExclusiveAgentProcessLock.acquire(state)); await rm(lock);
    await link(target, lock); await assert.rejects(ExclusiveAgentProcessLock.acquire(state), /unsafe/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
