import { workflowDatabaseTime } from './WorkflowClaims.js';
import { appendWorkflowEvent } from './WorkflowEventJournal.js';
import type { WorkflowTelemetry } from '../runtime/WorkflowTelemetry.js';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { Workflow, WorkflowExecution, WorkflowVersion } from '../../domain/Workflow.js';
import { WorkflowError } from '../../domain/Workflow.js';
import {
  terminal,
  type WorkflowCommand,
  type WorkflowRepository,
  type WorkflowAdmission,
  type BindingCheckpoint,
} from '../../domain/WorkflowRepository.js';
import { WorkflowRuntimeStore } from './WorkflowRuntimeStore.js';
import {
  clock,
  conflict,
  definitionRow,
  digest,
  executionRow,
  missing,
  stepRow,
  versionRow,
  type DefinitionRow,
  type ExecutionRow,
  type EventRow,
  type StepRow,
  type VersionRow,
} from './WorkflowRows.js';

import { workflowPage, executionPage } from './WorkflowPages.js';
import { pruneWorkflowHistory } from './WorkflowRetention.js';
import type { WorkflowPageQuery, ExecutionPageQuery } from '../../domain/WorkflowPaging.js';
export class KnexWorkflowRepository extends WorkflowRuntimeStore implements WorkflowRepository {
  constructor(db: Knex, telemetry?: WorkflowTelemetry) {
    super(db, telemetry);
  }

  listPage(owner: string, options: WorkflowPageQuery) {
    return workflowPage(this.db, owner, options);
  }

  executionPage(owner: string, options: ExecutionPageQuery) {
    return executionPage(this.db, owner, options);
  }

  pruneHistory(cutoff: string, limit = 50) {
    return pruneWorkflowHistory(this.db, cutoff, limit);
  }

  async insert(w: Workflow) {
    await this.db.transaction(async (trx) => {
      if (w.projectId && !(await trx('projects').where({ id: w.projectId, userId: w.userId }).forShare().first('id')))
        throw missing();
      await trx('workflows').insert({
        ...w,
        draft: JSON.stringify(w.draft),
        resourceBindings: JSON.stringify(w.resourceBindings ?? {}),
      });
    });
  }

  async get(userId: string, id: string) {
    const row = await this.db<DefinitionRow>('workflows').where({ userId, id }).first();
    return row && definitionRow(row);
  }

  async list(userId: string) {
    return (
      await this.db<DefinitionRow>('workflows').where({ userId }).orderBy('updatedAt', 'desc').orderBy('id').limit(100)
    ).map(definitionRow);
  }

  async edit(
    userId: string,
    id: string,
    revision: number,
    patch: Partial<Pick<Workflow, 'draft' | 'name' | 'status' | 'resourceBindings'>>,
    publishedVersion?: number,
  ) {
    return this.db.transaction(async (trx) => {
      const updated = await trx('workflows')
        .where({ id, userId, revision, status: 'active' })
        .modify(query => {
          if (publishedVersion !== undefined) query.where({ publishedVersion: publishedVersion || null });
        })
        .update({
          ...patch,
          ...(patch.resourceBindings ? { resourceBindings: JSON.stringify(patch.resourceBindings) } : {}),
          ...(patch.draft ? { draft: JSON.stringify(patch.draft) } : {}),
          revision: revision + 1,
          updatedAt: clock(),
        });
      if (!updated) {
        const current = await trx<DefinitionRow>('workflows').where({ id, userId }).first();
        if (!current) throw missing();
        if (current.revision !== revision || (publishedVersion !== undefined && (current.publishedVersion ?? 0) !== publishedVersion))
          throw new WorkflowError(412, 'workflow_revision_conflict', 'Workflow revision or publication changed');
        if (patch.status === 'archived' && Object.keys(patch).length === 1) return definitionRow(current);
        throw new WorkflowError(409, 'workflow_archived', 'Workflow is archived');
      }
      if (patch.status === 'archived') await this.pauseBindings(trx, userId, id);
      return definitionRow(await trx('workflows').where({ id, userId }).first());
    });
  }

  private async pauseBindings(trx: Knex.Transaction, userId: string, workflowId: string) {
    const active = trx('workflow_bindings')
      .where({ userId, workflowId })
      .whereIn('status', ['active', 'needs_attention']);
    const providers = await active.clone().where({ kind: 'github_webhook' }).pluck('id');
    await active.update({
      status: 'paused',
      generation: trx.raw('?? + 1', ['generation']),
      readyAt: null,
      updatedAt: clock(),
    });
    if (providers.length) await trx('github_webhook_subscriptions').whereIn('bindingId', providers).del();
  }

  async publish(userId: string, id: string, revision: number, key: string) {
    return this.db.transaction(async (trx) => {
      // A write lock on the definition serializes version assignment across both dialects.
      if (
        !(await trx('workflows')
          .where({ userId, id })
          .update({ updatedAt: trx.ref('updatedAt') }))
      )
        throw missing();
      const prior = await trx<VersionRow>('workflow_versions').where({ workflowId: id, publishKey: key }).first();
      if (prior) {
        if (prior.draftRevision !== revision) throw conflict('Publish key reused for a different draft');
        return versionRow(prior);
      }
      const owned = await trx<DefinitionRow>('workflows').where({ id, userId }).first();
      if (!owned) throw missing();
      if (owned.revision !== revision)
        throw new WorkflowError(412, 'workflow_revision_conflict', 'Draft revision changed');
      if (owned.status !== 'active') throw conflict('Workflow is archived');
      const workflow = definitionRow(owned);
      const { layout: _, groups: _groups, ...semantic } = workflow.draft;
      const version: WorkflowVersion = {
        id: randomUUID(),
        workflowId: id,
        version: (owned.publishedVersion ?? 0) + 1,
        definition: workflow.draft,
        resourceBindings: workflow.resourceBindings,
        createdAt: clock(),
        semanticHash: digest(semantic),
      };
      await trx('workflow_versions').insert({
        ...version,
        definition: owned.draft,
        resourceBindings: owned.resourceBindings,
        draftRevision: revision,
        publishKey: key,
      });
      await trx('workflows')
        .where({ userId, id })
        .update({ publishedVersion: version.version, updatedAt: version.createdAt });
      return version;
    });
  }

  async versions(userId: string, id: string) {
    if (!(await this.get(userId, id))) throw missing();
    return (
      await this.db<VersionRow>('workflow_versions').where({ workflowId: id }).orderBy('version', 'desc').limit(100)
    ).map(versionRow);
  }

  async version(userId: string, id: string, version: number) {
    const row = await this.db<VersionRow>('workflow_versions')
      .where({ workflowId: id, version })
      .whereIn('workflowId', this.db('workflows').select('id').where({ id, userId }))
      .first();
    return row && versionRow(row);
  }

  async rerunReceipt(userId: string, workflowId: string, sourceId: string, admissionKey: string) {
    const run = await this.db<ExecutionRow>('workflow_executions').where({ userId, workflowId, admissionKey }).first();
    if (!run) return;
    if (run.rerunOfExecutionId !== sourceId) throw conflict('This key identifies another admission');
    return executionRow(run);
  }

  async admission(userId: string, workflowId: string, admissionKey: string, hash: string) {
    const r = await this.db<ExecutionRow>('workflow_executions').where({ workflowId, userId, admissionKey }).first();
    if (!r) return undefined;
    if (r.requestHash !== hash) throw conflict('Idempotency key reused with different input');
    return executionRow(r);
  }

  async admit(run: WorkflowExecution, key: string, hash: string) {
    return this.telemetry.admission(run, (identity) =>
      this.db.transaction((trx) => this.insertAdmission(trx, { run, key, hash }, identity)),
    );
  }

  async admitBatch(checkpoint: BindingCheckpoint, admissions: WorkflowAdmission[]) {
    return this.db.transaction(async (trx) => {
      const { id, userId, workflowId, generation, cursor, nextCursor, readyAt } = checkpoint;
      // Archive and ordinary admissions lock the definition before the binding.
      if (admissions.length) {
        const active = await trx('workflows')
          .where({ id: workflowId, userId, status: 'active' })
          .update({ updatedAt: trx.ref('updatedAt') });
        if (!active) throw conflict('Workflow is archived');
      }
      const advanced = await trx('workflow_bindings')
        .where({ id, userId, workflowId, generation, cursor, status: 'active' })
        .update({ cursor: nextCursor, readyAt, lastError: null });
      if (!advanced) return [];
      const runs: WorkflowExecution[] = [];
      for (const admission of admissions)
        runs.push(
          await this.telemetry.admission(admission.run, (identity) => this.insertAdmission(trx, admission, identity)),
        );
      return runs;
    });
  }

  private async insertAdmission(trx: Knex.Transaction, { run, key, hash }: WorkflowAdmission, identity: string | null) {
    const owned = { userId: run.userId, id: run.workflowId };
    if (
      !(await trx('workflows')
        .where(owned)
        .update({ updatedAt: trx.ref('updatedAt') }))
    )
      throw missing();
    const prior = await trx<ExecutionRow>('workflow_executions')
      .where({ workflowId: run.workflowId, userId: run.userId, admissionKey: key })
      .first();
    if (prior) {
      if (prior.requestHash !== hash) throw conflict('Idempotency key reused with different input');
      this.telemetry.duplicate(run.runtimeProfile);
      return executionRow(prior);
    }
    if (run.binding) {
      const active = await trx('workflow_bindings')
        .where({
          workflowId: run.workflowId,
          id: run.binding.id,
          userId: run.userId,
          generation: run.binding.generation,
          status: 'active',
        })
        .update({ generation: run.binding.generation });
      if (!active) throw new WorkflowError(409, 'workflow_binding_inactive', 'Binding is no longer active');
    }
    const w = await trx('workflows').where(owned).first();
    if (w?.status !== 'active') throw conflict('Workflow is archived');
    const version = await trx<VersionRow>('workflow_versions')
      .where({ workflowId: run.workflowId, version: run.version })
      .first();
    if (!version) throw missing();
    await this.insertExecution(trx, run, versionRow(version).definition, key, hash, identity);
    return { ...run, sequence: 1 };
  }

  async execution(userId: string, id: string) {
    const r = await this.db<ExecutionRow>('workflow_executions').where({ userId, id }).first();
    return r && executionRow(r);
  }

  async executions(userId: string, workflowId?: string) {
    const q = this.db<ExecutionRow>('workflow_executions').where({ userId });
    if (workflowId) q.andWhere({ workflowId });
    return (await q.orderBy('createdAt', 'desc').orderBy('id').limit(100)).map(executionRow);
  }

  private owned(userId: string, id: string) {
    return this.db('workflow_executions').select('id').where({ id, userId });
  }

  async steps(userId: string, id: string) {
    return (
      await this.db<StepRow>('workflow_steps')
        .whereIn('executionId', this.owned(userId, id))
        .orderBy('createdAt')
        .orderBy('id')
    ).map(stepRow);
  }

  async events(userId: string, id: string, after: number, limit: number) {
    return (
      await this.db<EventRow>('workflow_events')
        .whereIn('executionId', this.owned(userId, id))
        .andWhere('sequence', '>', after)
        .orderBy('sequence')
        .limit(limit)
    ).map((e) => ({ ...e, payload: JSON.parse(e.payload) }));
  }

  private async validateWaitCommand(
    trx: Knex.Transaction,
    run: ExecutionRow,
    kind: 'signal' | 'resolve',
    stepId: unknown,
  ) {
    const id = run.id;
    if (!run.currentNodeId) throw conflict('No active occurrence');
    const step = await trx<StepRow>('workflow_steps')
      .where({ id: stepId as string, executionId: id, nodeId: run.currentNodeId })
      .whereNull('supersededByOccurrenceId')
      .first();
    if (!step || (run.cancelRequested && kind !== 'resolve'))
      throw conflict('Command does not match the current occurrence');
    if (
      kind === 'signal' &&
      (step.kind !== 'decision' || step.status !== 'waiting' || (step.dueAt !== null && step.dueAt <= clock()))
    )
      throw conflict('Decision is no longer open');
    if (kind === 'resolve' && step.status !== 'needs_attention')
      throw conflict('This occurrence does not need resolution');
    if (await trx('workflow_commands').where({ executionId: id, kind }).whereNull('handledAt').first())
      throw conflict('A decision is already pending');
  }

  private async repeatOccurrence(trx: Knex.Transaction, run: ExecutionRow, command: WorkflowCommand) {
    const at = command.createdAt;
    const step = await trx<StepRow>('workflow_steps')
      .where({ id: String(command.payload.stepId), executionId: run.id })
      .whereNull('supersededByOccurrenceId')
      .first();
    if (
      !step ||
      !['tool', 'device', 'notification'].includes(step.kind) ||
      !step.effectInput ||
      run.cancelRequested ||
      run.deadline <= at
    )
      throw conflict('This occurrence cannot be repeated');
    const id = randomUUID();
    await trx('workflow_steps').where({ id: step.id }).update({ supersededByOccurrenceId: id, updatedAt: at });
    await trx('workflow_steps').insert({
      id,
      executionId: run.id,
      nodeId: step.nodeId,
      kind: step.kind,
      operationId: randomUUID(),
      occurrence: (step.occurrence ?? 1) + 1,
      supersedesOccurrenceId: step.id,
      effectInput: step.effectInput,
      status: 'ready',
      effectPhase: 'unstarted',
      attempts: 0,
      createdAt: at,
      updatedAt: at,
    });
    await trx('workflow_commands').where({ id: command.id }).update({ handledAt: at });
    await trx('workflow_executions')
      .where({ id: run.id })
      .update({ status: 'running', reason: null, readyAt: workflowDatabaseTime(trx), leaseToken: null, leaseUntil: null });
    return { supersedesOccurrenceId: step.id, replacementOccurrenceId: id };
  }

  async command(
    userId: string,
    id: string,
    key: string,
    kind: WorkflowCommand['kind'],
    payload: Record<string, unknown>,
  ): Promise<WorkflowCommand> {
    return this.db.transaction(async (trx) => {
      if (
        !(await trx('workflow_executions')
          .where({ id, userId })
          .update({ updatedAt: trx.ref('updatedAt') }))
      )
        throw missing();
      const hash = digest({ kind, payload });
      const existing = await trx('workflow_commands').where({ executionId: id, key }).first();
      if (existing) {
        if (hash !== existing.hash) throw conflict('Command key reused');
        return { id: existing.id, executionId: id, kind, payload, createdAt: existing.createdAt };
      }
      const run = await trx<ExecutionRow>('workflow_executions').where({ id, userId }).first();
      if (!run) throw missing();
      if (run.runtimeHold) throw conflict('Runtime identity needs operator reconciliation');
      if (terminal(run.status)) throw conflict('Execution is already terminal');
      if (kind !== 'cancel') await this.validateWaitCommand(trx, run, kind, payload.stepId);
      const now = clock();
      const command = { id: randomUUID(), executionId: id, kind, payload, createdAt: now };
      await trx('workflow_commands').insert({ ...command, key, hash, payload: JSON.stringify(payload) });
      await trx('workflow_executions')
        .where({ id, userId })
        .update({
          readyAt: workflowDatabaseTime(trx),
          updatedAt: now,
          ...(kind === 'cancel' ? { cancelRequested: true, status: 'cancelling' } : {}),
        });
      const linkage =
        kind === 'resolve' && payload.outcome === 'repeat' ? await this.repeatOccurrence(trx, run, command) : {};
      await appendWorkflowEvent(
        trx,
        run,
        'command.' + kind,
        typeof payload.stepId === 'string' ? payload.stepId : null,
        { commandId: command.id, actor: userId, ...linkage },
        now,
      );
      return command;
    });
  }
}
