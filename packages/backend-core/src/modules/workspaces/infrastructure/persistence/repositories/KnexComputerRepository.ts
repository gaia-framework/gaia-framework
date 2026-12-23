import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { computerRequestDigest, hostedStartId } from '../../../domain/models/HostedComputerAllocation.js';
import { quiescentHostedComputers } from './hosted/hostedComputerQuiescence.js';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { computerOperationStatus, type Computer, type ComputerOperation, type ComputerPageOptions, type ComputerStatus } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionPlacement } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { ComputerRepository } from '../../../domain/ports/repositories/ComputerRepository.js';
import { ComputerLifecycleError } from '../../../domain/errors/ComputerLifecycleError.js';
import { computerPageLimit } from '../../../domain/policies/computerPageLimit.js';
import { isBuiltInDocker, legacyDockerPlacement } from '../../../domain/policies/LocalDockerProfile.js';
import type { WorkspaceRun, WorkspaceRunnerProvider } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';

type ComputerRow = Omit<Computer, 'placement' | 'createdAt' | 'updatedAt' | 'defaultProfileId' | 'executionAvailability' | 'executionUnavailableReason'> & {
  executionUnavailableReason?: Computer['executionUnavailableReason'] | null;
  placement: WorkspaceExecutionPlacement | string;
  defaultProfileId: string | null;
  createdAt: Date | string | number;
  updatedAt: Date | string | number;
};
type OperationRow = Omit<ComputerOperation, 'createdAt' | 'updatedAt'> & { createdAt: Date | string | number; updatedAt: Date | string | number };

@injectable()
export class KnexComputerRepository implements ComputerRepository {
  constructor(@inject(SharedTypes.KnexClient) private readonly knex: Knex) {}

  async create(computer: Computer): Promise<Computer> {
    await this.knex('workspace_computers').insert(this.persist(computer));
    return computer;
  }

  async ensureDefault(computer: Computer): Promise<Computer> {
    if (!computer.defaultProfileId) throw new Error('Default Computer requires a profile binding');
    const candidate = this.persist(computer);
    await this.knex('workspace_computers').insert(candidate).onConflict(['userId', 'defaultProfileId']).ignore();
    const row: ComputerRow | undefined = await this.knex('workspace_computers')
      .where({ userId: computer.userId, defaultProfileId: candidate.defaultProfileId }).first();
    if (!row) {
      throw new ComputerLifecycleError('computer_conflict', 'Default Computer changed during placement');
    }

    return this.domain(row);
  }

  async preferences(userId: string, conversationId?: string) {
    const rows = await this.knex('workspace_computer_preferences').where({ userId })
      .whereIn('scope', conversationId ? ['account', conversationId] : ['account']).select('scope', 'computerId');
    return {
      defaultComputerId: rows.find(row => row.scope === 'account')?.computerId as string | undefined,
      conversationComputerId: rows.find(row => row.scope === conversationId)?.computerId as string | undefined,
    };
  }

  async setPreference(userId: string, computerId: string | null, conversationId?: string): Promise<void> {
    await this.knex.transaction(async trx => {
      if (conversationId && !await trx('conversations').where({ id: conversationId, userId }).first('id')) throw this.notFound();
      const key = { userId, scope: conversationId ?? 'account' };
      if (computerId === null) {
        await trx('workspace_computer_preferences').where(key).delete();
        return;
      }
      const owned = await trx('workspace_computers').where({ userId, id: computerId }).whereNotIn('status', ['deleted', 'deleting']).forUpdate().first('id');
      if (!owned) throw this.notFound();
      await trx('workspace_computer_preferences').insert({ ...key, computerId, conversationId: conversationId ?? null }).onConflict(['userId', 'scope']).merge({ computerId });
    });
  }

  async findOwned(id: string, userId: string, includeExecutionAvailability = false): Promise<Computer | null> {
    const query = this.knex('workspace_computers').select('workspace_computers.*');
    if (includeExecutionAvailability) await this.selectExecutionAvailability(query);
    const row: ComputerRow | undefined = await query.where({ id, userId }).first();
    return row && row.status !== 'deleted' ? this.domain(row) : null;
  }

  async listOwned(userId: string, options: ComputerPageOptions = {}) {
    const limit = computerPageLimit(options.limit);
    const query = this.knex('workspace_computers').select('workspace_computers.*').where({ userId }).whereNot('status', 'deleted');
    await this.selectExecutionAvailability(query);
    if (options.cursor) query.where('id', '>', options.cursor);
    const rows: ComputerRow[] = await query.orderBy('id').limit(limit + 1);
    const page = rows.slice(0, limit);

    return { computers: page.map(row => this.domain(row)), nextCursor: rows.length > limit ? page.at(-1)!.id : undefined };
  }

  async listUnplaced(userId: string): Promise<Array<Pick<WorkspaceRun, 'id' | 'runnerProvider' | 'placement'>>> {
    const rows: Array<{ id: string; runnerProvider: WorkspaceRunnerProvider; placement: string | WorkspaceExecutionPlacement | null }> = await this.knex('workspace_runs').where({ userId })
      .whereNull('computerId').whereNot('status', 'deleted').orderBy('id').limit(100).select('id', 'runnerProvider', 'placement');
    return rows.map(row => ({ id: row.id, runnerProvider: row.runnerProvider,
      placement: typeof row.placement === 'string' ? JSON.parse(row.placement) : row.placement ?? undefined }));
  }

  async bindExisting(computer: Computer, workspaceIds: string[]): Promise<void> {
    if (!workspaceIds.length || workspaceIds.length > 100) throw new Error('Existing binding batch must contain between 1 and 100 workspaces');
    await this.knex.transaction(async transaction => {
      const current = await this.lockOwned(transaction, computer.id, computer.userId);
      if (current.status === 'deleting') {
        throw new ComputerLifecycleError('computer_conflict', 'Computer deletion is in progress');
      }

      for (const id of workspaceIds) {
        const query = transaction('workspace_runs').where({ id, userId: computer.userId }).whereNull('computerId').whereNot('status', 'deleted');
        if (this.knex.client.config.client === 'pg') query.forUpdate();
        const row = await query.first();
        if (!row) continue;
        const placement = typeof row.placement === 'string' ? JSON.parse(row.placement) as WorkspaceExecutionPlacement : row.placement;
        if (row.runnerProvider !== computer.placement.provider || placement && !samePlacement(placement, computer.placement)) {
          throw new ComputerLifecycleError('computer_conflict', 'Existing workspace placement changed during binding');
        }
        await transaction('workspace_runs').where({ id, userId: computer.userId }).whereNull('computerId')
          .update({ computerId: computer.id, placement: JSON.stringify(computer.placement) });
      }
      const durable: Array<{ id: string; storageId: string; stateStorageId: string }> = await transaction('workspace_runs')
        .where({ computerId: computer.id, userId: computer.userId, durable: true }).whereIn('id', workspaceIds).whereNot('status', 'deleted')
        .whereNotNull('storageId').whereNotNull('stateStorageId').select('id', 'storageId', 'stateStorageId');
      for (const run of durable) await transaction('workspace_storage_bindings').insert({ id: run.id, workspaceId: run.id,
        computerId: computer.id, userId: computer.userId, workspaceStorageRef: run.storageId, stateStorageRef: run.stateStorageId,
        status: 'allocated', createdAt: new Date(), updatedAt: new Date() }).onConflict('workspaceId').ignore();
    });
  }

  async beginOperation(input: Parameters<ComputerRepository['beginOperation']>[0], hostedStop?: { idleBefore?: Date }): Promise<ComputerOperation> {
    return this.knex.transaction(async transaction => {
      const row = await this.lockComputerRow(transaction, input.computerId, input.userId);
      // Check replay after acquiring the owner lock, including a completed deletion.
      const existing: OperationRow | undefined = await transaction('workspace_computer_operations').where({ id: input.id }).first();
      if (existing) {
        if (existing.userId !== input.userId || existing.computerId !== input.computerId
          || existing.action !== input.action || existing.requestDigest !== input.requestDigest || existing.status === 'failed') {
          throw new ComputerLifecycleError('computer_operation_conflict', 'Operation identity is already bound to a different or failed request');
        }
        return this.operation(existing);
      }
      if (!row || row.status === 'deleted') throw this.notFound();
      const computer = this.domain(row);
      const pending: OperationRow | undefined = await transaction('workspace_computer_operations')
        .where({ computerId: computer.id, status: 'pending' }).first();
      if (pending) {
        if (input.action === 'stop' && hostedStop && !hostedStop.idleBefore && computer.status === 'starting'
          && computer.hostedCapacityLimit && pending.action === 'start' && pending.userId === input.userId
          && pending.expectedRevision === computer.revision) {
          return this.stopUnallocatedHostedStart(transaction, computer, pending, input);
        }
        throw new ComputerLifecycleError('computer_conflict', 'Computer lifecycle operation is already in progress');
      }
      if (hostedStop && input.action === 'stop') {
        const idle = quiescentHostedComputers(transaction('workspace_computers as c').where('c.id', computer.id), hostedStop.idleBefore);
        if (!await idle.first('c.id')) throw new ComputerLifecycleError('computer_has_workspaces', 'The Computer is still in use or has unresolved work');
      }
      await this.assertTransition(transaction, computer, input.action);
      const now = new Date();
      const operation: ComputerOperation = { ...input, status: 'pending', expectedRevision: computer.revision + 1, createdAt: now, updatedAt: now };
      const status = computerOperationStatus(input.action, 'pending');
      await transaction('workspace_computers').where({ id: computer.id, userId: input.userId, revision: computer.revision })
        .update({ status, revision: operation.expectedRevision, updatedAt: now });
      await transaction('workspace_computer_operations').insert(operation);
      return operation;
    });
  }

  private async stopUnallocatedHostedStart(transaction: Knex.Transaction, computer: Computer, pending: OperationRow,
    input: Parameters<ComputerRepository['beginOperation']>[0]): Promise<ComputerOperation> {
    // The Computer lock also guards the allocation claim. Never withdraw a start after a cloud claim exists.
    const allocation = await transaction('workspace_hosted_allocations').where({ computerId: computer.id }).first('assignmentId');
    if (allocation) throw new ComputerLifecycleError('computer_conflict', 'Computer provisioning has already started');

    const quiescent = quiescentHostedComputers(transaction('workspace_computers as c').where('c.id', computer.id));
    if (!await quiescent.first('c.id')) {
      throw new ComputerLifecycleError('computer_has_workspaces', 'The Computer is still in use or has unresolved work');
    }

    const now = new Date();
    const stop: ComputerOperation = {
      ...input, status: 'succeeded', expectedRevision: computer.revision + 1, createdAt: now, updatedAt: now,
    };
    const withdrawn = await transaction('workspace_computer_operations').where({ id: pending.id, status: 'pending' })
      .update({ status: 'failed', updatedAt: now });
    if (withdrawn !== 1) throw new ComputerLifecycleError('computer_conflict', 'The pending start changed');

    await transaction('workspace_computers').where({ id: computer.id, userId: input.userId, revision: computer.revision })
      .update({ status: 'stopped', revision: stop.expectedRevision, hostedCapacityLimit: null, updatedAt: now });
    await transaction('workspace_computer_operations').insert(stop);

    return stop;
  }

  async requestHostedStart(userId: string, computerId: string, runId: string): Promise<void> {
    await this.knex.transaction(async trx => {
      const computer = await this.lockOwned(trx, computerId, userId);
      if (computer.status === 'stopped') {
        const id = hostedStartId(computerId, computer.revision);
        await new KnexComputerRepository(trx).beginOperation({
          id, userId, computerId, action: 'start', requestDigest: computerRequestDigest(userId, computerId, 'start'),
        });
        await trx('workspace_hosted_start_runs').insert({ operationId: id, runId });
      } else if (computer.status === 'starting') {
        const demand = await trx('workspace_hosted_start_runs as d').join('workspace_computer_operations as o', 'o.id', 'd.operationId')
          .where({ 'o.computerId': computerId, 'o.userId': userId, 'o.action': 'start', 'o.status': 'pending' }).first('d.operationId');
        if (demand) await trx('workspace_hosted_start_runs').insert({ operationId: demand.operationId, runId })
          .onConflict(['operationId', 'runId']).ignore();
      }
    });
  }

  async finishOperation(operation: ComputerOperation, status: ComputerStatus): Promise<Computer> {
    return this.knex.transaction(async transaction => {
      const row = await this.lockComputerRow(transaction, operation.computerId, operation.userId);
      if (!row) throw this.notFound();

      const computer = this.domain(row);
      const saved: OperationRow | undefined = await transaction('workspace_computer_operations')
        .where({ id: operation.id, computerId: computer.id, userId: operation.userId, expectedRevision: operation.expectedRevision }).first();
      if (saved?.status === 'succeeded') return computer;
      if (saved?.status !== 'pending' || computer.status === 'deleted' || computer.revision !== operation.expectedRevision) {
        throw new ComputerLifecycleError('computer_conflict', 'Computer lifecycle authority changed');
      }
      const updatedAt = new Date();
      if (status === 'deleted') {
        await transaction('workspace_computer_preferences').where({ userId: computer.userId, computerId: computer.id }).delete();
      }
      const updates = { status, updatedAt, ...(status === 'deleted' ? { defaultProfileId: null } : {}) };
      await transaction('workspace_computers').where({ id: computer.id, revision: operation.expectedRevision }).update(updates);
      await transaction('workspace_computer_operations').where({ id: operation.id, status: 'pending' }).update({ status: 'succeeded', updatedAt });
      return { ...computer, status, updatedAt, ...(status === 'deleted' ? { defaultProfileId: undefined } : {}) };
    });
  }

  async failOperation(operation: ComputerOperation): Promise<void> {
    await this.knex.transaction(async transaction => {
      // Both completion paths take the Computer lock before changing its operation.
      const row = await this.lockComputerRow(transaction, operation.computerId, operation.userId);
      if (!row) return;

      const updatedAt = new Date();
      const changed = await transaction('workspace_computer_operations')
        .where({ id: operation.id, computerId: row.id, userId: operation.userId, expectedRevision: operation.expectedRevision, status: 'pending' })
        .update({ status: 'failed', updatedAt });
      if (changed && row.status !== 'deleted' && row.revision === operation.expectedRevision) {
        await transaction('workspace_computers').where({ id: row.id }).update({ status: 'recovery_required', updatedAt });
      }
    });
  }

  private async lockOwned(transaction: Knex.Transaction, id: string, userId: string): Promise<Computer> {
    const row = await this.lockComputerRow(transaction, id, userId);
    if (!row || row.status === 'deleted') throw this.notFound();
    return this.domain(row);
  }

  private lockComputerRow(transaction: Knex.Transaction, id: string, userId: string) {
    const query = transaction('workspace_computers').where({ id, userId });
    if (this.knex.client.config.client === 'pg') query.forUpdate();
    return query.first<ComputerRow | undefined>();
  }

  private async assertTransition(transaction: Knex.Transaction, computer: Computer, action: ComputerOperation['action']) {
    if (['starting', 'stopping', 'deleting'].includes(computer.status)) {
      throw new ComputerLifecycleError('computer_conflict', 'Computer transition requires reconciliation');
    }
    if (action !== 'stop' && action !== 'delete') return;
    const active = await transaction('workspace_runs').where({ computerId: computer.id, userId: computer.userId })
      .where(query => query.whereIn('status', ['queued', 'starting', 'running'])
        .orWhere(retained => retained.where({ status: 'retained' }).whereNotNull('runnerId'))).first('id');
    const retained = action === 'delete' && await transaction('workspace_runs').where({ computerId: computer.id, userId: computer.userId, durable: true })
      .whereNot('status', 'deleted').first('id');
    if (active || retained) throw new ComputerLifecycleError('computer_has_workspaces', 'Stop active work and explicitly delete retained workspaces before this operation');
  }

  // Observe the current assignment in the same statement as the owned Computer.
  private async selectExecutionAvailability(query: Knex.QueryBuilder): Promise<void> {
    if (this.knex.client.config.client !== 'pg'
      || !await this.knex.schema.hasTable('workspace_machine_capacity_active_generations')) return;
    query.select(this.knex.raw(`(SELECT CASE
        WHEN m.status = 'revoked' THEN 'revoked'
        WHEN m.status <> 'enrolled' OR workspace_computers.status = 'recovery_required' THEN 'recovery_required'
        WHEN h."dispatchState" <> 'active' OR g.state <> 'active' THEN 'recovery_required'
        WHEN s."connectionId" IS NULL OR s."closedAt" IS NOT NULL OR s."expiresAt" <= statement_timestamp()
          THEN 'offline'
        WHEN h."dispatchState" IS DISTINCT FROM 'active' OR s."credentialEpoch" <> m."credentialEpoch"
          OR s."assignmentGeneration" <> m."assignmentGeneration"
          OR (s."protocolVersion" = 3 AND (c.id IS NULL OR c."expiresAt" <= statement_timestamp()))
          OR (g.state IS NOT NULL AND (s."protocolVersion" <> 3
            OR g.route->>'connectionId' IS DISTINCT FROM s."connectionId"::text
            OR g.route->>'connectionGeneration' IS DISTINCT FROM s.generation::text
            OR g.route->>'credentialEpoch' IS DISTINCT FROM s."credentialEpoch"::text
            OR g.route->>'routeOwnerInstanceId' IS DISTINCT FROM s."routeOwnerInstanceId"
            OR g.route->>'routeRegistrationId' IS DISTINCT FROM s."routeRegistrationId"::text))
          THEN 'recovery_required'
      END FROM workspace_execution_machines m
      LEFT JOIN workspace_machine_connection_heads h ON h."machineId" = m.id
      LEFT JOIN workspace_machine_connections s ON s."machineId" = m.id
        AND s."connectionId" = h."connectionId" AND s.generation = h.generation
      LEFT JOIN workspace_machine_credentials c ON c.id = s."credentialId"
        AND c."machineId" = m.id AND c."credentialEpoch" = m."credentialEpoch"
      LEFT JOIN LATERAL (
        SELECT state, "currentRoute"::jsonb AS route
        FROM workspace_machine_capacity_active_generations
        WHERE "computerId" = m."computerId" AND "machineId" = m.id AND "userId" = m."userId"
          AND "assignmentGeneration" = m."assignmentGeneration"
        ORDER BY "activationGeneration" DESC LIMIT 1
      ) g ON TRUE
      WHERE m."computerId" = workspace_computers.id AND m."userId" = workspace_computers."userId"
        AND m."assignmentGeneration" = workspace_computers."assignmentGeneration"
    ) AS "executionUnavailableReason"`));
  }

  private domain(row: ComputerRow): Computer {
    const { executionUnavailableReason, hostedCapacityLimit, ...stored } = row;
    const placement: WorkspaceExecutionPlacement = typeof row.placement === 'string' ? JSON.parse(row.placement) : row.placement;
    const builtInDefault = row.defaultProfileId === legacyDockerPlacement.profileId && isBuiltInDocker(placement);
    return { ...stored, ...(executionUnavailableReason ? { executionAvailability: 'recovery_required' as const, executionUnavailableReason } : {}), ...(hostedCapacityLimit ? { hostedCapacityLimit } : {}),
      placement, name: builtInDefault && row.name === legacyDockerPlacement.profileId ? 'Local Docker' : row.name,
      defaultProfileId: builtInDefault ? placement.profileId : row.defaultProfileId ?? undefined,
      createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) };
  }

  private operation(row: OperationRow): ComputerOperation { return { ...row, createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) }; }

  private persist(computer: Computer) {
    const { executionAvailability: _availability, executionUnavailableReason: _reason, ...stored } = computer;
    // Keep the original unique owner/default key across upgrades. A custom "local-docker"
    // may already have its own default Computer, even on this same installation.
    const defaultProfileId = computer.defaultProfileId && isBuiltInDocker(computer.placement)
      ? legacyDockerPlacement.profileId : computer.defaultProfileId ?? null;
    return { ...stored, defaultProfileId, placement: JSON.stringify(computer.placement) };
  }

  private notFound() { return new ComputerLifecycleError('computer_not_found', 'Computer not found'); }
}

function samePlacement(left: WorkspaceExecutionPlacement, right: WorkspaceExecutionPlacement): boolean {
  return (left.provider === right.provider && left.profileId === right.profileId && left.profileRevision === right.profileRevision)
    || (isBuiltInDocker(left) && isBuiltInDocker(right));
}
