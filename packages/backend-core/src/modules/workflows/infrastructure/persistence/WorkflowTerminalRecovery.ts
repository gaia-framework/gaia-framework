import type { Knex } from 'knex';
import { completedOutput, planNode } from '../../domain/WorkflowInterpreter.js';
import type { WorkflowTerminalReceipt } from '../../domain/WorkflowRecovery.js';
import type { WorkflowDefinition } from '../../domain/Workflow.js';
import { clock, digest, type ExecutionRow, type StepRow } from './WorkflowRows.js';

type ReceiptSource = Pick<ExecutionRow, 'id' | 'workflowId' | 'version' | 'output' | 'historyPrunedAt' | 'terminalReceipt'> & {
  status: WorkflowTerminalReceipt['status'];
  stepId: string | null;
  nodeId: string | null;
};

const hash = (run: Pick<ExecutionRow, 'id' | 'workflowId' | 'version'>, status: string, stepId: string, output: unknown) =>
  digest([run.id, run.workflowId, run.version, status, stepId, output]);

export async function terminalReceipt(db: Knex, executionId: string): Promise<WorkflowTerminalReceipt | null> {
  // One snapshot prevents retention from removing the terminal event between reads.
  const run = await db('workflow_executions as run')
    .leftJoin('workflow_events as event', function () {
      this.on('event.executionId', 'run.id').andOn('event.type', '=', db.raw("'execution.' || ??", ['run.status']));
    })
    .leftJoin('workflow_steps as step', function () {
      this.on('step.id', 'event.stepId').andOn('step.executionId', 'run.id');
    })
    .where({ 'run.id': executionId, 'run.runtimeKind': 'temporal' })
    .whereIn('run.status', ['completed', 'failed', 'cancelled'])
    .orderBy('event.sequence', 'desc')
    .first<ReceiptSource>(
      'run.id', 'run.workflowId', 'run.version', 'run.status', 'run.output',
      'run.historyPrunedAt', 'run.terminalReceipt', 'step.id as stepId', 'step.nodeId',
    );
  if (!run) return null;
  if (run.terminalReceipt) return JSON.parse(run.terminalReceipt) as WorkflowTerminalReceipt;
  // Older installations may already have discarded the original result.
  if (run.historyPrunedAt || !run.stepId || !run.nodeId) return null;
  return {
    schema: 1,
    executionId,
    version: run.version,
    status: run.status,
    stepId: run.stepId,
    nodeId: run.nodeId,
    resultHash: hash(run, run.status, run.stepId, run.output === null ? null : JSON.parse(run.output)),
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
  return await db.transaction(async (trx) => {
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
        terminalReceipt: JSON.stringify(receipt),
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
