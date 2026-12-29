import { appendWorkflowEvent } from './WorkflowEventJournal.js';
import { WorkflowTelemetry, traceParent } from '../runtime/WorkflowTelemetry.js';
import { terminalReceipt, repairTerminal } from './WorkflowTerminalRecovery.js';
import type { WorkflowTerminalReceipt } from '../../domain/WorkflowRecovery.js';
import {
  ensureWorkflowOwner,
  fairCandidates,
  withDueLease,
  leaseExpiry,
  reserveOwner,
  fenced,
  workflowDatabaseTime,
} from './WorkflowClaims.js';
import { settlementUpdate, shouldPublish } from './WorkflowSettlement.js';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { WorkflowDefinition, WorkflowExecution } from '../../domain/Workflow.js';
import {
  terminal,
  type WorkflowClaim,
  type Settlement,
  type WorkflowCommand,
} from '../../domain/WorkflowRepository.js';
import {
  clock,
  executionRow,
  stepRow,
  versionRow,
  type ExecutionRow,
  type StepRow,
  type VersionRow,
} from './WorkflowRows.js';

import { WorkflowChildrenStore } from './WorkflowChildrenStore.js';
import type { ChildPlan, ChildProgress } from '../../domain/WorkflowChildren.js';

export class WorkflowRuntimeStore {
  private readonly children = new WorkflowChildrenStore((...args) => this.insertExecution(...args));

  constructor(
    protected readonly db: Knex,
    protected readonly telemetry = new WorkflowTelemetry(),
  ) {}

  async syncChildren(c: WorkflowClaim, plan: ChildPlan, cancelling: boolean): Promise<ChildProgress> {
    return await this.db.transaction(async (trx) => {
      if (!(await this.fence(trx, c).update({ updatedAt: trx.ref('updatedAt') }))) return { status: 'waiting' };
      const execution = await trx<ExecutionRow>('workflow_executions')
        .where({ id: c.execution.id })
        .first('cancelRequested');
      return this.children.sync(trx, c, plan, Boolean(execution?.cancelRequested) || cancelling);
    });
  }

  protected async insertExecution(
    trx: Knex.Transaction,
    run: WorkflowExecution,
    definition: WorkflowDefinition,
    key: string,
    hash: string,
    admissionTrace = traceParent(),
  ) {
    if (!run.parentExecutionId) await ensureWorkflowOwner(trx, run.userId);
    await trx('workflow_executions').insert({
      ...run,
      rootExecutionId: run.rootExecutionId ?? run.id,
      traceParent: admissionTrace,
      binding: run.binding ? JSON.stringify(run.binding) : null,
      input: JSON.stringify(run.input),
      output: null,
      contextScope: JSON.stringify(run.contextScope),
      sequence: 1,
      readyAt: workflowDatabaseTime(trx),
      admissionKey: key,
      requestHash: hash,
    });
    await this.insertStep(trx, run.id, definition, run.currentNodeId!, run.createdAt);
    await trx('workflow_events').insert({
      executionId: run.id,
      sequence: 1,
      type: 'execution.admitted',
      stepId: null,
      payload: '{}',
      createdAt: run.createdAt,
    });
  }

  protected async insertStep(
    trx: Knex.Transaction,
    executionId: string,
    definition: WorkflowDefinition,
    nodeId: string,
    at: string,
  ) {
    const node = definition.nodes.find((n) => n.id === nodeId);
    if (!node) throw new Error('Published node missing');
    await trx('workflow_steps').insert({
      id: randomUUID(),
      executionId,
      nodeId,
      kind: node.kind,
      status: 'ready',
      operationId: randomUUID(),
      effectPhase: 'unstarted',
      attempts: 0,
      createdAt: at,
      updatedAt: at,
    });
  }

  terminalReceipt(id: string) {
    return terminalReceipt(this.db, id);
  }
  repairTerminal(receipt: WorkflowTerminalReceipt) {
    return repairTerminal(this.db, receipt);
  }

  async setRuntimeAttention(id: string, reason: string): Promise<boolean> {
    const at = clock();
    const code = reason.slice(0, 240);
    return await this.db.transaction(async (trx) => {
      const changed = await trx('workflow_executions')
        .where({ id, runtimeKind: 'temporal', runtimeHold: false })
        .whereNotIn('status', ['cancelled', 'completed', 'failed'])
        .update({
          runtimeHold: true,
          reason: code,
          status: 'needs_attention',
          readyAt: null,
          leaseToken: null,
          leaseUntil: null,
          updatedAt: at,
        });
      if (!changed) return false;
      const run = await trx<ExecutionRow>('workflow_executions').where({ id }).first();
      if (!run) throw new Error('Workflow execution disappeared');
      await appendWorkflowEvent(trx, run, 'execution.runtime_attention', null, { reason: code }, at);
      return true;
    });
  }

  async runtimeSnapshot(id: string, runtimeKind: 'native' | 'temporal') {
    const r = await this.db<ExecutionRow>('workflow_executions').where({ id, runtimeKind }).first();
    if (!r) return null;
    const v = await this.db<VersionRow>('workflow_versions')
      .where({ workflowId: r.workflowId, version: r.version })
      .first();
    return v ? { execution: executionRow(r), version: versionRow(v) } : null;
  }

  async runtimeStep(executionId: string, nodeId: string) {
    const row = await this.db<StepRow & { outcome: string | null }>('workflow_steps')
      .where({ executionId, nodeId })
      .whereNull('supersededByOccurrenceId')
      .first();
    return row ? { step: stepRow(row), outcome: row.outcome } : null;
  }

  async claim(runtimeKind: 'native' | 'temporal', id?: string, nodeId?: string): Promise<WorkflowClaim | null> {
    if (runtimeKind === 'temporal' && (!id || !nodeId)) return null;
    const candidates = await fairCandidates(this.db, runtimeKind, id, nodeId);
    for (const candidate of candidates) {
      const result = await this.db.transaction(async (trx) => {
        if (!(await reserveOwner(trx, candidate.userId))) return null;
        const token = randomUUID();
        const acquired = await withDueLease(trx('workflow_executions'), trx, runtimeKind)
          .where({ id: candidate.id, currentNodeId: candidate.currentNodeId })
          .update({ leaseToken: token, leaseUntil: leaseExpiry(trx) });
        if (!acquired) return null;
        const run = await trx<ExecutionRow>('workflow_executions')
          .where({ id: candidate.id, leaseToken: token })
          .first();
        if (!run?.currentNodeId || terminal(run.status)) throw new Error('Unavailable workflow claim');
        const v = await trx<VersionRow>('workflow_versions')
          .where({ workflowId: run.workflowId, version: run.version })
          .first();
        const step = await trx<StepRow>('workflow_steps')
          .where({ executionId: run.id, nodeId: run.currentNodeId })
          .whereNull('supersededByOccurrenceId')
          .first();
        if (!step || !v) throw new Error('Workflow occurrence is missing');
        const settled = await trx<StepRow>('workflow_steps')
          .where({ executionId: run.id, status: 'completed' })
          .select('nodeId', 'output');
        const row = await trx('workflow_commands')
          .where({ executionId: run.id })
          .whereNull('handledAt')
          .modify((query) => {
            if (run.cancelRequested && run.status !== 'needs_attention') query.where({ kind: 'cancel' });
          })
          .orderBy('createdAt')
          .orderBy('id')
          .first();
        const command: WorkflowCommand | null = row
          ? {
              id: row.id,
              executionId: row.executionId,
              kind: row.kind,
              payload: JSON.parse(row.payload),
              createdAt: row.createdAt,
            }
          : null;
        return {
          token,
          traceParent: run.traceParent,
          execution: executionRow(run),
          version: versionRow(v),
          step: stepRow(step),
          effectInput: step.effectInput ? JSON.parse(step.effectInput) : null,
          outputs: Object.fromEntries(settled.map((s) => [s.nodeId, s.output === null ? null : JSON.parse(s.output)])),
          command,
        };
      });
      if (result) return result;
    }
    return null;
  }

  private fence(trx: Knex | Knex.Transaction, c: WorkflowClaim) {
    return fenced(
      trx('workflow_executions').where({ id: c.execution.id, leaseToken: c.token, currentNodeId: c.step.nodeId }),
      trx,
    );
  }

  async renew(c: WorkflowClaim) {
    return (await this.fence(this.db, c).update({ leaseUntil: leaseExpiry(this.db) })) > 0;
  }

  async beginEffect(c: WorkflowClaim, input: Record<string, unknown>) {
    return await this.db.transaction(async (trx) => {
      const at = clock();
      if (!(await this.fence(trx, c).where({ cancelRequested: false }).update({ status: 'running', updatedAt: at })))
        return false;
      const run = await trx<ExecutionRow>('workflow_executions').where({ id: c.execution.id }).first();
      if (!run) throw new Error('Workflow execution disappeared');
      const started = await trx('workflow_steps')
        .where({ id: c.step.id, effectPhase: 'unstarted' })
        .update({
          effectPhase: 'dispatched',
          effectInput: JSON.stringify(input),
          attempts: c.step.attempts + 1,
          status: 'running',
          updatedAt: at,
        });
      if (!started) return false;
      await trx('workflow_step_attempts').insert({ stepId: c.step.id, attempt: c.step.attempts + 1, startedAt: at });
      await appendWorkflowEvent(trx, run, 'step.dispatched', c.step.id, {}, at);
      return true;
    });
  }

  async settle(c: WorkflowClaim, s: Settlement): Promise<boolean> {
    return await this.db.transaction(async (trx) => {
      const at = clock();
      if (!(await this.fence(trx, c).update({ updatedAt: at }))) return false;
      const run = await trx<ExecutionRow>('workflow_executions').where({ id: c.execution.id }).first();
      if (!run) throw new Error('Workflow execution disappeared');
      const step = await trx<StepRow>('workflow_steps').where({ id: c.step.id }).first();
      if (!step) throw new Error('Workflow occurrence disappeared');
      const update = settlementUpdate(run, step, s, at);
      if (step.mappedInput == null && c.mappedInput !== undefined) {
        const encoded = JSON.stringify(c.mappedInput);
        update.step.mappedInput = Buffer.byteLength(encoded) <= 8192 ? encoded : JSON.stringify('[Large input]');
      }
      if (update.next) await this.insertStep(trx, run.id, c.version.definition, update.next, at);
      if (step.effectPhase === 'dispatched' && s.kind !== 'wait' && s.kind !== 'needs_attention') {
        await trx('workflow_step_attempts')
          .where({ stepId: step.id, attempt: step.attempts })
          .whereNull('completedAt')
          .update({ completedAt: at, result: s.kind });
      }
      if (c.command)
        await trx('workflow_commands').where({ id: c.command.id, executionId: run.id }).update({ handledAt: at });
      const pending = await trx('workflow_commands').where({ executionId: run.id }).whereNull('handledAt').first();
      if (pending && s.kind === 'wait') update.execution.readyAt = at;
      const readyAt = update.execution.readyAt === at ? workflowDatabaseTime(trx) : update.execution.readyAt;
      await trx('workflow_steps')
        .where({ id: step.id })
        .update({ ...update.step, updatedAt: at });
      await trx('workflow_executions')
        .where({ id: run.id, leaseToken: c.token })
        .update({ leaseToken: null, leaseUntil: null, reason: null, ...update.execution, readyAt, updatedAt: at });
      // Polling an already parked child must not fill the timeline with duplicate wait events.
      if (shouldPublish(step, s)) await appendWorkflowEvent(trx, run, update.event, c.step.id, update.payload, at);
      return true;
    });
  }
}
