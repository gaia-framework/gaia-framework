import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Knex } from 'knex';
import type { authenticateMachineRunOwner } from '../MachineRunApi.ts';

/** An allowed opaque image must not turn an unsupported GUI request into a headless workspace. */
export async function runMachineGuiAdmissionJourney(input: {
  api: Awaited<ReturnType<typeof authenticateMachineRunOwner>>; db: Knex; directory: string; computerId: string;
  start(scenario: string, total: number): Promise<{ runId: string }>;
}): Promise<{ runId: string }> {
  const before = await input.db('workspace_runs').orderBy('id').select('id');
  const operationsBefore = await input.db('workspace_machine_operations').orderBy('id').select('id');
  const { runId } = await input.start('workspace-gui-denied', 1);
  await input.api.waitFor(runId, run => run.status === 'completed');
  assert.deepEqual(await input.db('workspace_runs').orderBy('id').select('id'), before, 'Unsupported GUI must fail before workspace persistence');
  assert.deepEqual(await input.db('workspace_machine_operations').orderBy('id').select('id'), operationsBefore, 'No machine lifecycle intent may be accepted');
  const checkpoints = await input.db('run_approval_checkpoints').where({ runId }).select('*');
  const parse = (value: unknown) => typeof value === 'string' ? JSON.parse(value) as unknown : value;
  const calls = checkpoints.flatMap(row => parse(row.toolCalls) as Array<{ toolName: string; executionStatus: string; output?: unknown }>);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolName, 'workspace_gui_run_start');
  assert.equal(calls[0].executionStatus, 'failed');
  assert.deepEqual(calls[0].output, { ok: false, error: { code: 'workspace_gui_unavailable',
    message: 'Workspace profile does not support GUI execution', retryable: false, outcome: 'not_executed' } });
  const snapshot = await input.db('run_execution_snapshots').where({ runId }).first();
  assert.equal((parse(snapshot.payload) as { computerId: string }).computerId, input.computerId);
  await writeFile(join(input.directory, 'gui-admission.json'), JSON.stringify({ runId, computerId: input.computerId,
    status: 'PASS_UNSUPPORTED_GUI_REFUSED', before, operationsBefore, checkpoints, snapshot,
    run: await input.db('runs').where({ id: runId }).first(),
    limits: ['Completed fixture turn records a refused, not-executed GUI action; this does not enable machine GUI'] }, null, 2), { mode: 0o600 });

  return { runId };
}
