import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, rename, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import type { LLMResponseOptions } from '../../../../../src/core/domain/ports/ai/llm/LLMProvider.js';

/** Synthetic-only first provider boundary, after the real Run snapshot and request reservation. */
export async function pauseSubagentForStartupRecovery(options: LLMResponseOptions, text: string): Promise<void> {
  const directory = process.env.GAIA_SUBAGENT_STARTUP_RECOVERY_BARRIER;

  if (!directory) return;

  assert.equal(resolve(directory), resolve(process.cwd()));
  const role = options.toolExecutionContext?.subagentCoordination ? 'root' : 'child';

  if (role === 'root' ? !text.includes('Fixture pause before first response') : !options.toolExecutionContext?.subagentBudget) return;

  assert(options.runId && /^[a-f0-9-]+$/i.test(options.runId));

  try {
    await access(join(directory, 'startup-recovery-resumed'));

    return;
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error;
  }

  const marker = join(directory, `startup-recovery-${options.runId}.json`);
  const pendingMarker = `${marker}.${randomUUID()}.tmp`;

  // The reader treats a matching filename as a complete startup marker.
  await writeFile(pendingMarker, JSON.stringify({ runId: options.runId, role }), { flag: 'wx', mode: 0o600 });
  await rename(pendingMarker, marker);
  await new Promise<void>(done => options.abortSignal?.addEventListener('abort', () => done(), { once: true }));
}
