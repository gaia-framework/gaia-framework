import type { Knex } from 'knex';
import { completedOutput, planNode } from '../../domain/WorkflowInterpreter.js';
import type { WorkflowTerminalReceipt } from '../../domain/WorkflowRecovery.js';
import type { WorkflowDefinition } from '../../domain/Workflow.js';
import { clock, digest, type ExecutionRow, type StepRow } from './WorkflowRows.js';

const hash = (run: ExecutionRow, status: string, stepId: string, output: unknown) =>
  digest([run.id, run.workflowId, run.version, status, stepId, output]);

export async function terminalReceipt(db: Knex, executionId: string): Promise<WorkflowTerminalReceipt | null> {
  const run = await db<ExecutionRow>('workflow_executions').where({ id: executionId, runtimeKind: 'temporal' }).first();
  if (!run || (run.status !== 'completed' && run.status !== 'failed' && run.status !== 'cancelled')) return null;
  const event = await db('workflow_events')
    .where({ executionId, type: 'execution.' + run.status })
    .orderBy('sequence', 'desc')
    .first('stepId');
  if (!event?.stepId) return null;
  const step = await db<StepRow>('workflow_steps').where({ id: event.stepId, executionId }).first();
  if (!step) return null;
  return {
    schema: 1,
    executionId,
    version: run.version,
    status: run.status,
    stepId: step.id,
    nodeId: step.nodeId,
    resultHash: hash(run, run.status, step.id, run.output === null ? null : JSON.parse(run.output)),
  };
}

async function recoverOutput(trx: Knex.Transaction, run: ExecutionRow, step: StepRow) {
  const row = await trx('workflow_versions')
    .where({ workflowId: run.workflowId, version: run.version })
    .first('definition');
  const plan: WorkflowDefinition = JSON.parse(row.definition);
  const node = plan.nodes.find((n) => n.id === step.nodeId);
  if (node?.kind !== 'output') return;
  const completed = await trx<StepRow>('workflow_steps')
    .where({ executionId: run.id, status: 'completed' })
    .whereNull('supersededByOccurrenceId');
  const outputs = Object.fromEntries(completed.map((s) => [s.nodeId, s.output === null ? null : JSON.parse(s.output)]));
  try {
    const value = planNode(node, JSON.parse(run.input), outputs);
    if (value.kind === 'complete') return completedOutput(plan, value.output);
  } catch {
    /* Retained upstream data may be incomplete after a restore. */
  }
}

export async function repairTerminal(db: Knex, receipt: WorkflowTerminalReceipt) {
  return db.transaction(async (trx) => {
    const id = receipt.executionId;
    const locked = await trx('workflow_executions')
      .where({ id, version: receipt.version, runtimeKind: 'temporal', runtimeHold: false })
      .whereNotIn('status', ['completed', 'failed', 'cancelled'])
      .update({ updatedAt: trx.ref('updatedAt') });
    if (!locked) return false;
    const run = await trx<ExecutionRow>('workflow_executions').where({ id }).first();
    if (!run || (run.currentNodeId !== null && run.currentNodeId !== receipt.nodeId)) return false;
    if (run.cancelRequested && receipt.status === 'completed') return false;
    const step = await trx<StepRow>('workflow_steps')
      .where({ id: receipt.stepId, executionId: id, nodeId: receipt.nodeId })
      .whereNull('supersededByOccurrenceId')
      .first();
    if (!step || (receipt.status !== 'completed' && step.status !== receipt.status)) return false;
    const output = receipt.status === 'completed' ? await recoverOutput(trx, run, step) : null;
    if (output === undefined || hash(run, receipt.status, step.id, output) !== receipt.resultHash) return false;
    const at = clock();
    await trx('workflow_steps')
      .where({ id: step.id })
      .update({ status: receipt.status, effectPhase: 'settled', output: JSON.stringify(output), updatedAt: at });
    await trx('workflow_executions')
      .where({ id })
      .update({
        status: receipt.status,
        output: JSON.stringify(output),
        currentNodeId: null,
        readyAt: null,
        leaseUntil: null,
        leaseToken: null,
        sequence: run.sequence + 1,
        updatedAt: at,
      });
    await trx('workflow_events').insert({
      executionId: id,
      stepId: step.id,
      type: 'execution.projection_repaired',
      sequence: run.sequence + 1,
      createdAt: at,
      payload: JSON.stringify({ status: receipt.status }),
    });
    return true;
  });
}
