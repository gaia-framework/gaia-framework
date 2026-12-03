import type { Knex } from 'knex';
import type { WorkspacePoolAdmission, WorkspacePoolDecision, WorkspacePoolRunner } from '../../../../domain/ports/repositories/DurableWorkspaceRepository.js';
import { poolHeldCapacityMessage, poolWaitMessage } from '../../../../domain/ports/repositories/DurableWorkspaceRepository.js';
import { ComputerLifecycleError } from '../../../../domain/errors/ComputerLifecycleError.js';
import { workspacePoolRecoveryReason } from '../../../../domain/errors/WorkspacePoolRecoveryError.js';

const table = 'workspace_pool_admissions';

function workspace(tx: Knex.Transaction, request: WorkspacePoolAdmission) {
  const pg = tx.client.config.client === 'pg';
  return tx('workspace_runs').where({
    id: request.workspaceId, generation: request.currentGeneration, lifecycleLeaseOwner: request.leaseOwner,
    durable: true, userId: request.userId, runnerProvider: 'kubernetes',
  }).whereNull('runnerId').whereIn('status', ['queued', 'starting'])
    .where('lifecycleLeaseExpiresAt', '>', pg ? tx.raw('clock_timestamp()') : new Date());
}

async function count(query: Knex.QueryBuilder): Promise<number> {
  const result = await query.count({ total: '*' }).first();
  return Number(result.total);
}

async function lockUnissuedWorkspace(tx: Knex.Transaction, request: WorkspacePoolAdmission) {
  const query = workspace(tx, request);
  if (tx.client.config.client === 'pg') {
    query.forUpdate();
  } else if (await query.clone().update({ generation: request.currentGeneration }) !== 1) {
    throw new Error('Workspace lifecycle lease was lost');
  }

  const row = await query.first('id', 'computerId', 'parentRunId', 'conversationId', 'poolStoragePrepared');
  if (!row) throw new Error('Workspace lifecycle lease was lost');
  return row;
}

// Native Run cancellation locks this same parent row. Serialize both ticket grants and
// publication of fresh callback authority with it, including after a slow PVC operation.
async function retainIfParentInactive(tx: Knex.Transaction, request: WorkspacePoolAdmission,
  row: { parentRunId: string; conversationId: string }) {
  const parent = tx('runs').where({ id: row.parentRunId, userId: request.userId, conversationId: row.conversationId })
    .whereIn('status', ['queued', 'running']).whereNull('cancelRequestedAt');
  if (tx.client.config.client === 'pg') parent.forUpdate();
  if (await parent.first('id')) return false;
  if (await workspace(tx, request).update({ status: 'retained', generation: request.currentGeneration + 1,
    renewalTokenHash: null, lastError: null, finishedAt: new Date() }) !== 1) throw new Error('Workspace lifecycle lease was lost');
  await releasePoolAdmission(tx, request.workspaceId, true);

  return true;
}

// Existing grants may finish during a drain. An existing waiter keeps its place until reopening.
async function acceptsNewGrant(tx: Knex.Transaction, computerId: string | null, userId: string, waiting: boolean): Promise<boolean> {
  if (!computerId) return true;
  const computer = tx('workspace_computers').where({ id: computerId, userId, status: 'ready' });
  if (tx.client.config.client === 'pg') computer.forUpdate();
  const open = Boolean(await computer.first('id'));
  if (!open && !waiting) throw new ComputerLifecycleError('computer_conflict', 'Computer is not accepting workspaces');
  return open;
}

async function hasNextSlot(tx: Knex.Transaction, request: WorkspacePoolAdmission): Promise<boolean> {
  const { limits, poolId, userId, workspaceId } = request;
  const slots = () => tx(table).where({ poolId, state: 'admitted' });
  if (await count(slots()) >= limits.maxActive) return false;
  if (limits.maxActivePerOwner !== null && await count(slots().where({ userId })) >= limits.maxActivePerOwner) return false;

  const openComputers = tx('workspace_computers as computer').select('computer.id')
    .where('computer.id', tx.ref('queued.computerId')).where('computer.userId', tx.ref('queued.userId')).where('computer.status', 'ready');
  const eligibleWorkspaces = tx('workspace_runs as queued').select('queued.id')
    .join('runs as parent', 'parent.id', 'queued.parentRunId')
    .where('parent.userId', tx.ref('queued.userId'))
    .where('parent.conversationId', tx.ref('queued.conversationId'))
    .whereIn('parent.status', ['queued', 'running'])
    .whereNull('parent.cancelRequestedAt')
    .where(builder => builder.whereNull('queued.computerId').orWhereExists(openComputers));
  const waiting = tx(table).where({ poolId, state: 'waiting' }).whereIn('workspaceId', eligibleWorkspaces);
  if (limits.maxActivePerOwner !== null) {
    waiting.whereNotIn('userId', slots().select('userId').groupBy('userId').havingRaw('COUNT(*) >= ?', [limits.maxActivePerOwner]));
  }
  const next = await waiting.orderBy('ticket').first('workspaceId');
  return !next || next.workspaceId === workspaceId;
}

async function waitForPoolSlot(tx: Knex.Transaction, request: WorkspacePoolAdmission,
  row: { parentRunId: string; conversationId: string }, target: { workspaceId: string; poolId: string; userId: string; generation: number },
  existingTicket: boolean): Promise<WorkspacePoolDecision> {
  const slots = () => tx(table).where({ poolId: request.poolId, state: 'admitted' });
  const queue = () => tx(table).where({ poolId: request.poolId, state: 'waiting' });
  const limits = request.limits;

  // A Run parked here cannot finish a workspace it holds. This also prevents
  // cycles where two Runs each hold one slot and both wait for another.
  const siblings = tx('workspace_runs').select('id').where({
    parentRunId: row.parentRunId, userId: target.userId, conversationId: row.conversationId,
  });
  if (await slots().where({ userId: target.userId }).whereIn('workspaceId', siblings).first('workspaceId')) {
    const retained = await workspace(tx, request).update({
      status: 'retained', lastError: poolHeldCapacityMessage, renewalTokenHash: null, finishedAt: new Date(),
    });
    if (retained !== 1) throw new Error('Workspace lifecycle lease was lost');
    if (existingTicket) await tx(table).where({ ...target, state: 'waiting' }).del();
    return { state: 'held_capacity' };
  }

  if (!existingTicket) {
    if (await count(queue()) >= limits.maxQueued || await count(queue().where({ userId: target.userId })) >= limits.maxQueuedPerOwner) {
      return { state: 'full' };
    }
    await tx(table).insert({ ...target, state: 'waiting' });
  }
  if (await workspace(tx, request).update({ status: 'queued', lastError: poolWaitMessage, ...(!existingTicket && { lastActivityAt: new Date() }) }) !== 1) {
    throw new Error('Workspace lifecycle lease was lost');
  }
  return { state: 'waiting' };
}

/** Serialize one pool across API/worker instances, including the very first ticket in an empty pool. */
export function admitToPool(db: Knex, request: WorkspacePoolAdmission): Promise<WorkspacePoolDecision> {
  return db.transaction(async tx => {
    const pg = tx.client.config.client === 'pg';
    if (pg) {
      await tx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', ['gaia-workspace-pool/' + request.poolId]);
    }
    const row = await lockUnissuedWorkspace(tx, request);
    const target = { workspaceId: request.workspaceId, userId: request.userId, generation: request.currentGeneration + 1, poolId: request.poolId };
    const prior = await tx(table).where({ workspaceId: request.workspaceId }).first();
    if (prior && (prior.poolId !== target.poolId || prior.userId !== target.userId || Number(prior.generation) !== target.generation)) {
      throw new Error('Workspace has an unresolved reservation for another generation or pool');
    }
    if (await retainIfParentInactive(tx, request, row)) return { state: 'retained' };

    const eligible = prior?.state === 'admitted' ||
      (await acceptsNewGrant(tx, row.computerId, request.userId, Boolean(prior)) && await hasNextSlot(tx, request));

    if (eligible) {
      if (!prior) {
        await tx(table).insert({ ...target, state: 'admitted' });
      } else if (prior.state === 'waiting') {
        await tx(table).where(target).update({ state: 'admitted' });
      }

      if (await workspace(tx, request).update({ status: 'starting', lastError: null }) !== 1) throw new Error('Workspace lifecycle lease was lost');
      return { state: 'admitted', prepareStorage: !row.poolStoragePrepared };
    }

    return waitForPoolSlot(tx, request, row, target, Boolean(prior));
  });
}

export async function confirmPoolStorage(db: Knex, request: WorkspacePoolAdmission): Promise<void> {
  await db.transaction(async tx => {
    const admitted = tx(table).select('workspaceId').where({ poolId: request.poolId, workspaceId: request.workspaceId,
      userId: request.userId, generation: request.currentGeneration + 1, state: 'admitted' });
    if (await workspace(tx, request).whereIn('id', admitted).update({ poolStoragePrepared: true }) !== 1) {
      throw new Error('Cannot confirm retained storage without the original admission and lease');
    }
  });
}

export function issuePoolRunner(db: Knex, request: WorkspacePoolAdmission, runner: WorkspacePoolRunner): Promise<boolean> {
  return db.transaction(async tx => {
    const row = await lockUnissuedWorkspace(tx, request);
    const generation = request.currentGeneration + 1;
    const reservation = await tx(table).where({ poolId: request.poolId, workspaceId: request.workspaceId,
      userId: request.userId, generation, state: 'admitted' }).first('workspaceId');
    if (!row.poolStoragePrepared || !reservation) throw new Error('Cannot issue a runner without prepared storage and its original admission');
    if (await retainIfParentInactive(tx, request, row)) return false;
    if (await workspace(tx, request).update({ generation, ...runner, lastActivityAt: new Date() }) !== 1) throw new Error('Workspace lifecycle lease was lost');
    return true;
  });
}

/** Run in the transaction that records a confirmed stop or cancels never-issued work. */
export async function releasePoolAdmission(tx: Knex.Transaction, workspaceId: string, confirmedStop: boolean) {
  const row = await tx('workspace_runs').where({ id: workspaceId }).first();
  if (row?.runnerProvider !== 'kubernetes' || row.runnerId) return;
  if (confirmedStop && workspacePoolRecoveryReason(row.lastError) === 'writer_unconfirmed') {
    await tx('workspace_runs').where({ id: workspaceId, lastError: row.lastError }).update({ lastError: null });
  }
  const reservations = tx(table).where({ workspaceId });
  if (row.status === 'retained' || row.status === 'deleted') await reservations.del();
  else if (confirmedStop) await reservations.where({ state: 'admitted' }).del();
}
