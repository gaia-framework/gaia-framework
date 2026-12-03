import { randomUUID } from 'node:crypto';
import { quiescentHostedComputers } from './hostedComputerQuiescence.js';
import type { Knex } from 'knex';
import type { Computer, ComputerOperation, HostedDataDisk } from '../../../../../../shared/domain/models/workspaces/Computer.js';
import { ComputerLifecycleError } from '../../../../domain/errors/ComputerLifecycleError.js';
import { firstExceededLimit, type HostedComputerAllocation, type HostedComputerLimits } from '../../../../domain/models/HostedComputerAllocation.js';
import type { HostedAllocationUpdate, HostedComputerClaim, HostedComputerAllocationRepository, HostedMaintenanceProfile } from '../../../../domain/ports/repositories/HostedComputerAllocationRepository.js';

export class KnexHostedComputerAllocationRepository implements HostedComputerAllocationRepository {
  constructor(private readonly knex: Knex) {}

  private async withdrawObsoleteStart(trx: Knex.Transaction, computer: Computer, status: Computer['status'], operationId: string) {
    const operation = trx('workspace_computer_operations').where({ id: operationId, computerId: computer.id,
      userId: computer.userId, expectedRevision: computer.revision, action: 'start', status: 'pending' });
    if (status !== 'starting' || !await operation.clone().forUpdate().first('id')) {
      throw new ComputerLifecycleError('computer_operation_conflict', 'Hosted start is no longer pending');
    }
    const demands = trx('workspace_hosted_start_runs as d').where('d.operationId', operationId);
    if (await demands.clone().first('d.runId')) {
      const active = await demands.join('runs as r', 'r.id', 'd.runId').where('r.userId', computer.userId)
        .whereIn('r.status', ['queued', 'running']).whereNull('r.cancelRequestedAt').first('r.id');
      if (!active) {
        const updatedAt = new Date();
        await operation.update({ status: 'failed', updatedAt });
        await trx('workspace_computers').where({ id: computer.id, revision: computer.revision })
          .update({ status: 'stopped', hostedCapacityLimit: null, updatedAt });
        return true;
      }
    }

    return false;
  }

  private maintenanceCandidates(profile: HostedMaintenanceProfile) {
    return this.knex('workspace_computers as c').where('c.defaultProfileId', profile.id)
      .whereRaw("c.placement->>'profileId' = ? and c.placement->>'profileRevision' = ?", [profile.id, profile.revision]);
  }

  async idleComputers(profile: HostedMaintenanceProfile, idleBefore: Date, limit: number) {
    const candidates = this.maintenanceCandidates(profile).join('workspace_hosted_allocations as a', 'a.computerId', 'c.id')
      .where({ 'a.profileRevision': profile.revision, 'a.state': 'ready' });
    return quiescentHostedComputers(candidates, idleBefore).orderBy('c.updatedAt').limit(limit).select<Array<Pick<Computer, 'id' | 'userId'>>>('c.id', 'c.userId');
  }

  async pendingOperations(profile: HostedMaintenanceProfile, limit: number) {
    return this.maintenanceCandidates(profile).join('workspace_computer_operations as o', 'o.computerId', 'c.id')
      .whereRaw('?? = ??', ['o.userId', 'c.userId'])
      .whereRaw('?? = ??', ['o.expectedRevision', 'c.revision'])
      .where('o.status', 'pending').whereIn('o.action', ['start', 'stop'])
      .orderBy('o.updatedAt').orderBy('o.id').limit(limit).select<ComputerOperation[]>('o.*');
  }

  async reconcile(computer: Computer, operationId: string, action: 'start' | 'stop',
    step: (allocation: HostedComputerAllocation) => Promise<HostedAllocationUpdate>) {
    return this.knex.transaction(async trx => {
      const operation = trx('workspace_computer_operations').where({ id: operationId, computerId: computer.id,
        userId: computer.userId, expectedRevision: computer.revision, action, status: 'pending' });
      // A new Run can attach its foreign-key demand while Azure is responding.
      if (!await operation.clone().forNoKeyUpdate().first('id')) throw new ComputerLifecycleError('computer_operation_conflict', 'Hosted operation changed');
      const query = trx<HostedComputerAllocation & { updatedAt: Date }>('workspace_hosted_allocations').where({
        computerId: computer.id, userId: computer.userId, profileRevision: computer.placement.profileRevision });
      const allocation = await query.clone().forUpdate().first();
      if (!allocation) return undefined;
      const patch = await step(allocation);
      const now = new Date();
      await operation.update({ updatedAt: now });
      if (!Object.keys(patch).length) return allocation;
      const [updated] = await query.update({ ...patch, revision: allocation.revision + 1, updatedAt: now }).returning('*');
      return updated;
    });
  }

  async confirmReady(computer: Computer, operationId: string, observed: HostedComputerAllocation): Promise<boolean> {
    if (!observed.vmIdentity || !observed.principalId || !computer.assignmentGeneration) return false;
    return this.knex.transaction(async trx => {
      // A concurrent lifecycle transition takes precedence; maintenance can obtain fresh readiness on its next pass.
      const owned = await trx('workspace_computers').where({
        id: computer.id, userId: computer.userId, status: 'starting', revision: computer.revision,
        defaultProfileId: computer.placement.profileId, assignmentGeneration: computer.assignmentGeneration,
      }).whereRaw("placement->>'profileId' = ? and placement->>'profileRevision' = ?",
        [computer.placement.profileId, computer.placement.profileRevision])
        .forShare().skipLocked().first('id');
      if (!owned) return false;
      const pending = await trx('workspace_computer_operations').where({
        id: operationId, computerId: computer.id, userId: computer.userId, action: 'start',
        status: 'pending', expectedRevision: computer.revision,
      }).forShare().skipLocked().first('id');
      if (!pending) return false;
      const updated = await trx('workspace_hosted_allocations').where({
        assignmentId: observed.assignmentId, computerId: computer.id, userId: computer.userId,
        profileRevision: computer.placement.profileRevision, revision: observed.revision, state: 'preparing',
        vmIdentity: observed.vmIdentity, principalId: observed.principalId,
      }).update({ state: 'ready', revision: observed.revision + 1, updatedAt: new Date() });
      return updated === 1;
    });
  }

  async claim(computer: Computer, disk: HostedDataDisk, limits: HostedComputerLimits, operationId?: string): Promise<HostedComputerClaim> {
    if (this.knex.client.config.client !== 'pg') throw new Error('Hosted Computer quotas require PostgreSQL');
    return this.knex.transaction(async trx => {
      if (!await trx('workspace_hosted_quota').where({ id: 1 }).forUpdate().first('id')) throw new Error('Hosted quota row missing');
      const owned = await trx('workspace_computers').where({ id: computer.id, userId: computer.userId,
        defaultProfileId: computer.placement.profileId, revision: computer.revision }).forUpdate().first('placement', 'status');
      if (!owned || owned.placement.profileRevision !== computer.placement.profileRevision || !['starting', 'stopped'].includes(owned.status)) {
        throw new ComputerLifecycleError('computer_conflict', 'Personal Computer placement or lifecycle changed');
      }
      const allocations = () => trx<HostedComputerAllocation & { createdAt: Date; updatedAt: Date }>('workspace_hosted_allocations');
      const existing = await allocations().where({ computerId: computer.id, userId: computer.userId }).first();
      if (existing && (existing.computerId !== computer.id || existing.profileRevision !== computer.placement.profileRevision || existing.diskGiB !== disk.sizeGiB || existing.diskSku !== disk.sku)) {
        throw new ComputerLifecycleError('computer_conflict', 'Personal Computer already has a different retained assignment');
      }
      if (existing && existing.state !== 'deallocated') return { allocation: existing };
      if (operationId && await this.withdrawObsoleteStart(trx, computer, owned.status, operationId)) return { withdrawn: true };
      const usage = await trx('workspace_hosted_allocations').select(trx.raw(
        `count(*) AS provisioned, count(*) FILTER (WHERE state <> 'deallocated') AS active, coalesce(sum("diskGiB"), 0) AS retained`
      )).first();
      const limit = firstExceededLimit({ provisioned: Number(usage.provisioned), active: Number(usage.active), retainedGiB: Number(usage.retained) },
        limits, existing ? undefined : disk.sizeGiB);
      if (limit) {
        await trx('workspace_computers').where({ id: computer.id, userId: computer.userId }).update({ hostedCapacityLimit: limit });
        await trx('workspace_computer_operations').where({ computerId: computer.id, status: 'pending', action: 'start' }).update({ updatedAt: new Date() });
        return { limit };
      }
      await trx('workspace_computers').where({ id: computer.id, userId: computer.userId }).update({ hostedCapacityLimit: null });
      const now = new Date();
      if (existing) {
        const [allocation] = await allocations().where({ assignmentId: existing.assignmentId })
          .update({ state: 'preparing', revision: existing.revision + 1, updatedAt: now }).returning('*');
        return { allocation };
      }
      const [allocation] = await allocations().insert({ assignmentId: randomUUID(), computerId: computer.id, userId: computer.userId,
        profileRevision: computer.placement.profileRevision, filesystemUuid: randomUUID(), diskGiB: disk.sizeGiB, diskSku: disk.sku,
        state: 'preparing', revision: 0, createdAt: now, updatedAt: now }).returning('*');
      return { allocation };
    });
  }
}
