import assert from 'node:assert/strict';
import { access, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** Holds actual synthetic child provider calls until the integration test releases them. */
export async function enterSubagentParallelBarrier(directory: string, runId: string, signal?: AbortSignal, timeoutMs = 30_000) {
  assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
  assert(basename(directory).startsWith('gaia-subagent-integration-'));
  assert(/^[0-9a-f-]{36}$/i.test(runId));
  assert(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 120_000);

  await writeFile(join(directory, `parallel-claim-${runId}`), '', { flag: 'wx' });
  const pendingEntry = join(directory, `parallel-pending-${runId}`);

  await writeFile(pendingEntry, JSON.stringify({
    runId,
    enteredAt: new Date().toISOString(),
    workerId: process.env.GAIA_SUBAGENT_FIXTURE_WORKER_ID ?? 'combined',
    pid: process.pid
  }), { flag: 'wx' });
  await rename(pendingEntry, join(directory, `parallel-enter-${runId}.json`));
  const deadline = performance.now() + timeoutMs;

  while (performance.now() < deadline) {
    signal?.throwIfAborted();

    try {
      await Promise.any([access(join(directory, 'parallel-release')), access(join(directory, `parallel-release-${runId}`))]);
      await writeFile(join(directory, `parallel-exit-${runId}.json`), JSON.stringify({ runId, exitedAt: new Date().toISOString() }), { flag: 'wx' });

      return;
    } catch (error) {
      if (!(error instanceof AggregateError)
        || !error.errors.every(item => item && typeof item === 'object' && 'code' in item && item.code === 'ENOENT')) throw error;
    }

    await delay(50);
  }

  throw new Error('Synthetic child provider did not receive its bounded parallel release');
}
