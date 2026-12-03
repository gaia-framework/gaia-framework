import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('supervisor signals report shutdown failures without leaking their causes', { skip: process.platform !== 'linux' }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-supervisor-signals-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const entry = import.meta.url.endsWith('.ts') ? 'main.ts' : 'main.js';

  // Exercise the real entry point in a child process. Its collaborator delivers an OS signal and a failed drain.
  await Promise.all([
    copyFile(new URL(entry, import.meta.url), path.join(directory, entry)),
    writeFile(path.join(directory, 'package.json'), '{"type":"module"}'),
    writeFile(path.join(directory, 'SupervisorConfiguration.js'), 'export async function loadSupervisorConfiguration() { return {}; }'),
    writeFile(path.join(directory, 'IsolatedSupervisor.js'), `
      export class IsolatedSupervisor {
        start() {
          this.deadline = setTimeout(() => process.exit(77), 3000);
          process.kill(process.pid, process.argv[2]);
        }
        async stop() {
          clearTimeout(this.deadline);
          if (process.argv[3] === 'fail') throw new Error('private drain details');
        }
      }
    `),
  ]);

  for (const signal of ['SIGTERM', 'SIGINT']) {
    for (const outcome of ['success', 'fail']) {
      const result = spawnSync(process.execPath, ['--unhandled-rejections=strict', entry, signal, outcome], {
        cwd: directory, encoding: 'utf8', timeout: 5000, env: { ...process.env, GAIA_ISOLATED_SUPERVISOR: 'true' },
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.equal(result.status, outcome === 'fail' ? 1 : 0);
      assert.equal(result.stderr.trim(), outcome === 'fail' ? 'Isolated supervisor shutdown failed' : '');
    }
  }
});
