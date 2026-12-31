import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { WorkflowEffectCommand, WorkflowEffectResult } from '../../application/WorkflowEffects.js';
import type { WorkflowContextScope } from '../../domain/Workflow.js';

type OperationStatus = 'pending' | 'ready' | 'approved' | 'rejected' | 'executing' | 'settled' | 'cancelled';
export interface OperationRow {
  id: string;
  executionId: string;
  userId: string;
  stepId: string;
  name: string;
  argsHash: string;
  requestHash: string;
  commandHash: string;
  argumentsPreview: string;
  status: OperationStatus;
  decidedBy: string | null;
  reviewTarget?: string | null;
  decisionKey?: string | null;
  decisionReceiptId?: string | null;
  result: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EffectAdmission {
  name: string;
  argsHash: string;
  requestHash: string;
  commandHash: string;
  preview: unknown;
  reviewTarget?: unknown;
  approvalRequired: boolean;
}

export const uncertainResult: WorkflowEffectResult = {
  status: 'needs_attention',
  code: 'workflow_effect_outcome_unknown',
  message: 'The external action may have executed. Verify its outcome before taking further action.',
};

export async function compactWorkflowOperationPayloads(trx: Knex.Transaction, executionId: string): Promise<void> {
  const tombstone: WorkflowEffectResult = {
    status: 'needs_attention',
    code: 'workflow_history_compacted',
    message: 'The retention period for this result has elapsed.',
  };
  await trx<OperationRow>('workflow_effect_operations')
    .where({ executionId })
    .update({ argumentsPreview: 'null', result: JSON.stringify(tombstone) });
}

export class WorkflowOperationJournal {
  constructor(private readonly db: Knex) {}

  async register(command: WorkflowEffectCommand, admission: EffectAdmission): Promise<OperationRow> {
    const at = new Date().toISOString();
    const approvalRequired = Boolean(command.supersedesOccurrenceId) || admission.approvalRequired;
    await this.db<OperationRow>('workflow_effect_operations')
      .insert({
        id: command.operationId,
        userId: command.ownerId,
        executionId: command.workflowRunId,
        stepId: command.stepId,
        name: admission.name,
        requestHash: admission.requestHash,
        commandHash: admission.commandHash,
        argsHash: admission.argsHash,
        argumentsPreview: JSON.stringify(admission.preview),
        reviewTarget: admission.reviewTarget === undefined ? null : JSON.stringify(admission.reviewTarget),
        status: approvalRequired ? 'pending' : 'ready',
        createdAt: at,
        updatedAt: at,
        result: null,
        decidedBy: null,
      })
      .onConflict('id')
      .ignore();
    const row = await this.get(command.ownerId, command.operationId);
    if (
      row.executionId !== command.workflowRunId ||
      row.stepId !== command.stepId ||
      row.requestHash !== admission.requestHash
    ) {
      throw new AppError(409, 'The registered operation or bound resource changed.', {
        code: 'workflow_effect_binding_changed',
      });
    }
    if (row.status === 'ready' && approvalRequired) {
      await this.update(row, { status: 'pending' });
      return this.get(command.ownerId, command.operationId);
    }
    return row;
  }

  async get(ownerId: string, id: string): Promise<OperationRow> {
    const row = await this.find(ownerId, id);
    if (!row) throw new AppError(404, 'Workflow tool operation not found.');
    return row;
  }

  find(ownerId: string, id: string) {
    return this.db<OperationRow>('workflow_effect_operations').where({ id, userId: ownerId }).first();
  }

  async expiresAt(row: OperationRow): Promise<string | null> {
    const execution = await this.db('workflow_executions')
      .where({ id: row.executionId, userId: row.userId })
      .first('deadline');
    return execution?.deadline ?? null;
  }

  async scope(row: OperationRow): Promise<{ scope: WorkflowContextScope; conversationId?: string }> {
    const execution = await this.db('workflow_executions')
      .where({ id: row.executionId, userId: row.userId })
      .first('contextScope', 'conversationId');
    if (!execution) throw new AppError(404, 'Workflow execution not found.');
    return { scope: JSON.parse(execution.contextScope), conversationId: execution.conversationId ?? undefined };
  }

  async claim(row: OperationRow): Promise<boolean> {
    if (row.status !== 'approved' && row.status !== 'ready') return false;
    return await this.db.transaction(async (trx) => {
      if (!(await this.lockActiveExecution(trx, row))) return false;
      return (
        (await trx<OperationRow>('workflow_effect_operations')
          .where({ id: row.id, status: row.status })
          .update({ status: 'executing', updatedAt: new Date().toISOString() })) === 1
      );
    });
  }

  private activeExecution(db: Knex | Knex.Transaction, row: OperationRow) {
    const superseded = db('workflow_steps')
      .select(db.raw('1'))
      .where({ id: row.stepId, executionId: row.executionId })
      .whereNotNull('supersededByOccurrenceId');
    return db('workflow_executions')
      .where({ id: row.executionId, userId: row.userId, cancelRequested: false })
      .whereIn('status', ['pending', 'running', 'waiting'])
      .where('deadline', '>', new Date().toISOString())
      .whereNotExists(superseded);
  }

  async assertAuthority(row: OperationRow): Promise<void> {
    const active = await this.activeExecution(this.db, row).first('id');
    if (!active) throw new AppError(409, 'Workflow execution or occurrence is no longer active.');
  }

  async settle(row: OperationRow, result: WorkflowEffectResult): Promise<WorkflowEffectResult> {
    await this.db<OperationRow>('workflow_effect_operations')
      .where({ id: row.id, status: 'executing' })
      .whereNull('result')
      .update({ status: 'settled', result: JSON.stringify(result), updatedAt: new Date().toISOString() });
    return result;
  }

  async releaseUndispatched(row: OperationRow): Promise<void> {
    await this.db<OperationRow>('workflow_effect_operations')
      .where({ id: row.id, userId: row.userId, requestHash: row.requestHash, status: 'executing' })
      .whereNull('result')
      .update({ status: row.status, updatedAt: new Date().toISOString() });
  }

  async decide(ownerId: string, id: string, decision: 'approve' | 'reject', hash: string, key?: string): Promise<void> {
    const status = decision === 'approve' ? 'approved' : 'rejected';
    const row = await this.get(ownerId, id);
    if (hash !== row.requestHash) throw new AppError(409, 'The approval no longer matches these arguments.');
    if (this.sameDecision(row, ownerId, decision)) return;
    if (row.status !== 'pending') throw new AppError(409, 'This approval is no longer pending.');
    const changed = await this.db.transaction(async (trx) => {
      if (!(await this.lockActiveExecution(trx, row))) return 0;
      return trx<OperationRow>('workflow_effect_operations')
        .where({ id, status: 'pending', requestHash: hash, userId: ownerId })
        .update({
          status,
          decidedBy: ownerId,
          decisionKey: key ?? null,
          decisionReceiptId: randomUUID(),
          updatedAt: new Date().toISOString(),
        });
    });
    if (!changed) {
      const current = await this.get(ownerId, id);
      if (!this.sameDecision(current, ownerId, decision)) throw new AppError(409, 'This approval changed.');
    }
  }

  private sameDecision(row: OperationRow, ownerId: string, decision: 'approve' | 'reject') {
    if (row.decidedBy !== ownerId) return false;
    if (decision === 'reject') return row.status === 'rejected';
    return ['approved', 'executing', 'settled'].includes(row.status);
  }

  async cancel(ownerId: string, id: string): Promise<void> {
    await this.db<OperationRow>('workflow_effect_operations')
      .where({ id, userId: ownerId })
      .whereIn('status', ['pending', 'ready', 'approved'])
      .update({ status: 'cancelled', updatedAt: new Date().toISOString() });
  }

  private update(row: OperationRow, change: Partial<OperationRow>) {
    return this.db<OperationRow>('workflow_effect_operations')
      .where({ id: row.id, status: row.status })
      .update({ ...change, updatedAt: new Date().toISOString() });
  }

  private lockActiveExecution(trx: Knex.Transaction, row: OperationRow) {
    return this.activeExecution(trx, row).update({ sequence: trx.ref('sequence') });
  }
}
