import { machineCapacitySpecDigest, operationDigest, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';
import { lockLeasedWorkspace } from '../../repositories/machines/MachineWorkspaceLeaseAuthority.js';
import { assertGuestLocalGuiWorkspace } from '../../repositories/machines/gui/MachineGuiLocalEligibility.js';
import { isPublicGuiOperation, parseGuiOperationEvidence, readGuiOperationEvidence } from '../../repositories/machines/gui/MachineGuiOperationEvidence.js';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import type { WorkspaceRun } from '../../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { DurableWorkspaceCandidateOptions, DurableWorkspaceRepository, DurableWorkspaceUpdate, WorkspacePoolAdmission, WorkspacePoolRunner } from '../../../../domain/ports/repositories/DurableWorkspaceRepository.js';
import { admitToPool, confirmPoolStorage, issuePoolRunner, releasePoolAdmission } from './KnexWorkspacePoolAdmission.js';
import type { WorkspaceRunRepository } from '../../../../domain/ports/repositories/WorkspaceRunRepository.js';
import { WorkspaceTypes } from '../../../di/types.js';
import { ComputerLifecycleError } from '../../../../domain/errors/ComputerLifecycleError.js';

@injectable()
export class KnexDurableWorkspaceRepository implements DurableWorkspaceRepository {
  constructor(
    @inject(SharedTypes.KnexClient) private readonly knex: Knex,
    @inject(WorkspaceTypes.WorkspaceRunRepository) private readonly runs: WorkspaceRunRepository,
  ) {}

  admitToPool(request: WorkspacePoolAdmission) {
    return admitToPool(this.knex, request);
  }

  confirmPoolStorage(request: WorkspacePoolAdmission) {
    return confirmPoolStorage(this.knex, request);
  }

  issuePoolRunner(request: WorkspacePoolAdmission, runner: WorkspacePoolRunner) {
    return issuePoolRunner(this.knex, request, runner);
  }

  async acquire(runId: string, generation: number, owner: string, leaseMs: number): Promise<boolean> {
    const now = new Date();
    const count = await this.knex('workspace_runs')
      .where({ id: runId, durable: true, generation })
      .whereNot('status', 'deleted')
      .where(builder => builder.whereNull('lifecycleLeaseExpiresAt').orWhere('lifecycleLeaseExpiresAt', '<=', now))
      .update({ lifecycleLeaseOwner: owner, lifecycleLeaseExpiresAt: new Date(now.getTime() + leaseMs) });

    return count === 1;
  }

  async renew(runId: string, owner: string, leaseMs: number): Promise<boolean> {
    const count = await this.owned(runId, owner)
      .update({ lifecycleLeaseExpiresAt: new Date(Date.now() + leaseMs) });

    return count === 1;
  }

  async release(runId: string, owner: string): Promise<void> {
    await this.knex('workspace_runs').where({ id: runId, lifecycleLeaseOwner: owner })
      .update({ lifecycleLeaseOwner: null, lifecycleLeaseExpiresAt: null });
  }

  async update(runId: string, owner: string, update: DurableWorkspaceUpdate): Promise<void> {
    await this.knex.transaction(async transaction => {
      if (update.status === 'starting') {
        const row = await this.owned(runId, owner, transaction).first();
        if (row?.computerId) {
          const query = transaction('workspace_computers').where({ id: row.computerId, userId: row.userId, status: 'ready' });
          if (this.knex.client.config.client === 'pg') query.forUpdate();
          if (!await query.first('id')) throw new ComputerLifecycleError('computer_conflict', 'Computer is not accepting workspaces');
        }
      }
      if (await this.owned(runId, owner, transaction).update(update) !== 1) {
        throw new Error('Workspace lifecycle lease was lost');
      }
      if (update.runnerId === null || update.status === 'retained' || update.status === 'deleted') {
        await releasePoolAdmission(transaction, runId, update.runnerId === null);
      }
      if (update.status === 'deleted') {
        const row = await transaction('workspace_runs').where({ id: runId }).first();
        if (row?.computerId) await transaction('workspace_storage_bindings').where({ workspaceId: runId, computerId: row.computerId })
          .update({ status: 'deleted', updatedAt: new Date() });
      }
    });
  }

  async upgradeLocalStorage(run: WorkspaceRun, owner: string, image: string, privateState: string): Promise<void> {
    await this.knex.transaction(async transaction => {
      const count = await this.owned(run.id, owner, transaction)
        .where({ status: 'retained', runnerProvider: 'docker', userId: run.userId, generation: run.generation,
          storageId: run.storageId, stateStorageId: run.stateStorageId, runnerImage: run.runnerImage })
        .whereNull('runnerId').whereNull('renewalTokenHash')
        .modify(query => run.computerId ? query.where('computerId', run.computerId) : query.whereNull('computerId'))
        .update({ runnerImage: image, stateStorageId: privateState });
      if (count !== 1) throw new Error('Workspace changed during local storage upgrade');
      if (!run.computerId) return;
      const updated = await transaction('workspace_storage_bindings').where({
        computerId: run.computerId, userId: run.userId, workspaceId: run.id, status: 'allocated',
        workspaceStorageRef: run.storageId, stateStorageRef: run.stateStorageId,
      }).update({ stateStorageRef: privateState, updatedAt: new Date() });
      if (updated !== 1) throw new Error('Workspace storage binding changed during local upgrade');
    });
  }

  async verifyCredential(runId: string, generation: number, tokenHash: string): Promise<boolean> {
    const row = await this.knex('workspace_runs')
      .where({ id: runId, durable: true, generation, renewalTokenHash: tokenHash })
      .whereIn('status', ['starting', 'running'])
      .first('id');

    return Boolean(row);
  }

  /** Only the original public v1 machine ensure admits starting GUI transport, never commands. */
  async verifyStartingGuiTransport(run: WorkspaceRun, expectedSpec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec']): Promise<boolean> {
    if (!run.durable || run.gui !== true || run.status !== 'starting' || !run.computerId
      || !run.parentRunId || !run.conversationId || !run.runnerId || !run.placement
      || !Number.isSafeInteger(run.generation) || Number(run.generation) < 1) return false;
    try {
      return await this.knex.transaction(async transaction => {
        // Read the proposed owner before locks; lockLeasedWorkspace rechecks it under the public dispatch lock order.
        const proposed = await transaction('workspace_runs').where({ id: run.id, userId: run.userId,
          computerId: run.computerId, generation: run.generation, durable: true, gui: true, status: 'starting' })
          .first('lifecycleLeaseOwner');
        if (!proposed?.lifecycleLeaseOwner) return false;
        const computers = transaction('workspace_computers').where({ id: run.computerId, userId: run.userId, status: 'ready' });
        if (this.knex.client.config.client === 'pg') computers.forUpdate();
        const computer = await computers.first('placement', 'assignmentGeneration');
        if (!computer || !Number.isSafeInteger(Number(computer.assignmentGeneration)) || Number(computer.assignmentGeneration) < 1) return false;
        const placement = typeof computer.placement === 'string' ? JSON.parse(computer.placement) : computer.placement;
        if (placement?.provider !== run.placement!.provider || placement?.profileId !== run.placement!.profileId
          || placement?.profileRevision !== run.placement!.profileRevision) return false;
        const machines = transaction('workspace_execution_machines').where({ computerId: run.computerId,
          userId: run.userId, assignmentGeneration: computer.assignmentGeneration, status: 'enrolled' });
        if (this.knex.client.config.client === 'pg') machines.forUpdate();
        const enrolled = await machines.select('id');
        if (enrolled.length !== 1) return false;
        const lease = { workspaceId: run.id, owner: String(proposed.lifecycleLeaseOwner), generation: Number(run.generation) };
        const workspace = await lockLeasedWorkspace(transaction, { workspaceId: run.id, computerId: run.computerId!, userId: run.userId }, lease);
        if (workspace.status !== 'starting') return false;
        await assertGuestLocalGuiWorkspace(transaction, { computerId: run.computerId!, userId: run.userId,
          workspaceId: run.id, parentRunId: run.parentRunId });
        const saved = await readGuiOperationEvidence(transaction, { computerId: run.computerId!,
          machineId: enrolled[0].id, userId: run.userId, assignmentGeneration: computer.assignmentGeneration,
          workspaceId: run.id, workspaceGeneration: Number(run.generation) });
        const ensures = saved.map(row => ({ row, operation: parseGuiOperationEvidence(row) }))
          .filter(value => value.operation.kind === 'workspace.ensure');
        if (ensures.length !== 1) return false;
        const { row, operation } = ensures[0], { requestDigest, ...request } = operation;
        if (operation.kind !== 'workspace.ensure' || operation.version !== 1 || operation.spec.gui !== true
          || !['prepared', 'accepted', 'running'].includes(row.state) || row.lifecycleLeaseOwner !== lease.owner
          || Number(row.lifecycleLeaseGeneration) !== lease.generation || !isPublicGuiOperation(row)
          || operationDigest(request) !== requestDigest || operation.id !== row.id || requestDigest !== row.requestDigest
          || machineCapacitySpecDigest(operation.spec) !== machineCapacitySpecDigest(expectedSpec)
          || operation.binding.machineId !== enrolled[0].id || operation.binding.computerId !== run.computerId
          || operation.binding.userId !== run.userId || operation.binding.workspaceId !== run.id
          || operation.binding.workspaceGeneration !== run.generation
          || operation.binding.assignmentGeneration !== Number(computer.assignmentGeneration)) return false;
        // Preserve the exact verified credential subject after all asynchronous SQL reads.
        return Boolean(await transaction('workspace_runs').where({ id: run.id, userId: run.userId,
          computerId: run.computerId, parentRunId: run.parentRunId, conversationId: run.conversationId,
          generation: run.generation, durable: true, gui: true, status: 'starting', runnerId: run.runnerId,
          lifecycleLeaseOwner: lease.owner }).where('lifecycleLeaseExpiresAt', '>',
          this.knex.client.config.client === 'pg' ? transaction.raw('clock_timestamp()') : new Date()).first('id'));
      });
    } catch { return false; }
  }

  async findCandidates(options: DurableWorkspaceCandidateOptions = {}) {
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Workspace page limit must be between 1 and 100');
    }
    const rows: Array<{ id: string }> = await this.candidates(options).orderBy('id', 'asc').limit(limit + 1).select('id');
    const page = rows.slice(0, limit);
    const workspaces: WorkspaceRun[] = [];
    for (const row of page) {
      const run = await this.runs.findById(row.id);
      if (run) workspaces.push(run);
    }

    return { workspaces, nextCursor: rows.length > limit ? page.at(-1)!.id : undefined };
  }

  async findReconciliationBoundary(): Promise<string | undefined> {
    const row: { id: string } | undefined = await this.candidates({ reconciliationOnly: true })
      .orderBy('createdAt', 'desc').orderBy('id', 'desc').first('id');
    return row?.id;
  }

  async countRetained(): Promise<number> {
    const row = await this.knex('workspace_runs').where({ durable: true, status: 'retained' }).count({ count: '*' }).first();
    return Number(row?.count ?? 0);
  }

  private candidates(options: DurableWorkspaceCandidateOptions) {
    const query = this.knex('workspace_runs').where({ durable: true }).whereNot('status', 'deleted');
    if (options.userId !== undefined) query.where({ userId: options.userId });
    if (options.runnerProviders) query.whereIn('runnerProvider', options.runnerProviders);
    if (options.cursor) query.where('id', '>', options.cursor);
    if (options.createdThroughWorkspaceId) {
      // Compare persisted timestamps inside the database to retain PostgreSQL microseconds.
      query.where('createdAt', '<=', this.knex('workspace_runs')
        .where({ id: options.createdThroughWorkspaceId }).select('createdAt'));
    }
    if (options.reconciliationOnly) {
      query.where(builder => builder.whereIn('status', ['queued', 'starting', 'running', 'deleting'])
        .orWhere(retained => retained.where({ status: 'retained' }).whereNotNull('runnerId')));
    }
    return query;
  }

  private owned(runId: string, owner: string, database: Knex = this.knex) {
    return database('workspace_runs').where({ id: runId, durable: true, lifecycleLeaseOwner: owner })
      .where('lifecycleLeaseExpiresAt', '>', new Date());
  }
}
