import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { up as bindDiskSku, down as removeDiskSku } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261125000400_hosted_data_disk_sku.js';
import { up as enableSizes } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261125000100_hosted_computer_sizes.js';
import { up as bindConversations } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261125000300_computer_preference_conversations.js';
import { up as createPreferences } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261125000200_computer_preferences.js';
import { up as createStartRuns, down as removeStartRuns } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261124000100_hosted_start_demand.js';
import { KnexHostedGuestEnrollmentRepository } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/hosted/KnexHostedGuestEnrollmentRepository.js';
import { HostedGuestEnrollmentService } from '../../../src/modules/workspaces/application/services/computers/HostedGuestEnrollmentService.js';
import knex, { type Knex } from 'knex';
import { KnexRunApprovalDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexRunApprovalDao.js';
import { KnexHostedWorkspaceClaimGate } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/hosted/KnexHostedWorkspaceClaimGate.js';
import { assertInitialMachineConnectionDomains } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/InitialMachineConnectionDomains.js';
import { WorkspaceToolPreparationPending } from '../../../src/shared/infrastructure/persistence/WorkspaceToolClaimGate.js';
import { KnexComputerRepository } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import type { Computer } from '../../../src/shared/domain/models/workspaces/Computer.js';
import { KnexHostedComputerAllocationRepository } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/hosted/KnexHostedComputerAllocationRepository.js';
import { up as createHostedTables, down as removeHostedTables } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261123000100_hosted_computer_allocations.js';
import { expectRollbackToWaitForWriter } from '../workspaces/support/workspaceRollbackConcurrency.js';

import { HostedComputerComputeProvider } from '../../../src/modules/workspaces/application/services/computers/HostedComputerComputeProvider.js';
import { HostedComputerOwnershipError, HostedComputerPlacementRejected } from '../../../src/modules/workspaces/domain/ports/providers/computers/HostedComputerCloud.js';
import { HostedComputerPending } from '../../../src/modules/workspaces/domain/models/HostedComputerAllocation.js';

const connection = process.env.GAIA_HOSTED_TEST_PG_URL;
(connection ? describe : describe.skip)('hosted Computer reservations across independent PostgreSQL pools', () => {
  const schema = 'gaia_hosted_test_' + randomUUID().replaceAll('-', '');
  let db: Knex, apiA: Knex, apiB: Knex;
  const pool = () => knex({ client: 'pg', connection, searchPath: [schema], pool: { min: 0, max: 2 } });
  const standardDisk = (sizeGiB: number) => ({ sizeGiB, sku: 'StandardSSD_LRS' as const });
  const limits = { maxComputers: 2, maxActiveVms: 1, maxRetainedGiB: 96 };
  const own = async (userId: string = randomUUID(), profile = 'hosted-linux'): Promise<Computer> => {
    const now = new Date();
    const computer: Computer = {
      id: randomUUID(), userId, name: 'My Computer', defaultProfileId: profile,
      placement: { profileId: profile, profileRevision: 'a'.repeat(64), provider: 'docker' }, status: 'starting',
      revision: 1, assignmentGeneration: 0, createdAt: now, updatedAt: now
    };
    await apiA('workspace_computers').insert({
      id: computer.id, userId: computer.userId, defaultProfileId: profile,
      placement: JSON.stringify(computer.placement), status: computer.status, revision: computer.revision, assignmentGeneration: 0
    });
    return computer;
  };
  before(async () => {
    db = knex({ client: 'pg', connection });
    await db.schema.createSchema(schema);
    apiA = pool();
    apiB = pool();
    await apiA.schema.createTable('workspace_computers', t => {
      t.uuid('id').primary();
      t.string('userId');
      t.string('defaultProfileId');
      t.json('placement');
      t.string('status');
      t.integer('revision');
      t.integer('assignmentGeneration');
      t.timestamp('updatedAt');
    });
    await apiA.schema.createTable('workspace_computer_operations', t => {
      t.uuid('id').primary();
      t.uuid('computerId');
      t.string('userId');
      t.string('status');
      t.string('action');
      t.string('requestDigest');
      t.integer('expectedRevision');
      t.timestamp('createdAt');
      t.timestamp('updatedAt');
    });
    await apiA.schema.createTable('workspace_execution_machines', t => {
      t.uuid('id').primary();
      t.uuid('computerId');
      t.string('userId');
      t.string('status');
      t.integer('assignmentGeneration');
    });
    await apiA.schema.createTable('workspace_machine_enrollments', t => {
      t.uuid('id').primary();
      t.uuid('computerId');
      t.string('userId');
      t.string('operatorUserId');
      t.string('tokenHash');
      t.string('expectedArchitecture');
      t.timestamp('createdAt');
      t.timestamp('expiresAt');
      t.timestamp('usedAt');
      t.uuid('machineId');
    });
    await apiA.schema.createTable('workspace_runs', t => {
      t.uuid('id').primary();
      t.uuid('computerId');
      t.string('userId');
      t.string('status');
      t.string('runnerId');
      t.integer('generation');
      t.string('lifecycleLeaseOwner');
      t.timestamp('createdAt');
      t.timestamp('lastActivityAt');
      t.timestamp('finishedAt');
    });
    await apiA.schema.createTable('workspace_machine_operations', t => {
      t.uuid('computerId');
      t.string('state');
    });
    await apiA.schema.createTable('workspace_gui_controls', t => {
      t.uuid('workspaceId');
      t.integer('generation');
      t.json('document');
    });
    await apiA.schema.createTable('workspace_gui_activities', t => {
      t.uuid('workspaceId');
      t.integer('generation');
    });
    await apiA.schema.createTable('runs', t => {
      t.uuid('id').primary();
      t.string('userId');
      t.string('status');
      t.timestamp('updatedAt');
      t.timestamp('cancelRequestedAt');
    });
    await apiA.schema.createTable('run_processing_leases', t => {
      t.uuid('runId');
      t.string('ownerId');
      t.timestamp('expiresAt');
    });
    await apiA.schema.createTable('run_approval_checkpoints', t => {
      t.uuid('id');
      t.uuid('runId');
      t.boolean('durableExecution');
      t.string('status');
      t.json('toolCalls');
      t.timestamp('updatedAt');
    });
    await apiA.schema.createTable('run_execution_snapshots', t => {
      t.uuid('runId');
      t.jsonb('payload');
    });
    await createHostedTables(apiA);
    await createStartRuns(apiA);
    await enableSizes(apiA);
    await createPreferences(apiA);
    await apiA.schema.createTable('conversations', t => {
      t.string('id').primary();
      t.string('userId').notNullable();
    });
    await bindConversations(apiA);
    await bindDiskSku(apiA);
  });
  after(async () => {
    await Promise.all([apiA?.destroy(), apiB?.destroy()]);
    if (db) { try { await db.schema.dropSchemaIfExists(schema, true); } finally { await db.destroy(); } }
  });
  for (const migration of [
    { name: 'hosted allocation', lockedTable: 'workspace_computers', down: removeHostedTables, refusal: /Retire hosted Computer allocations/ },
    { name: 'Premium SSD assignment', lockedTable: 'workspace_hosted_allocations', down: removeDiskSku, refusal: /Premium SSD allocations/ },
  ]) {
    it('preserves a ' + migration.name + ' committed while rollback waits', async () => {
      const computer = await own();
      const assignmentId = randomUUID();
      const now = new Date();
      const record = {
        assignmentId, computerId: computer.id, userId: computer.userId, profileRevision: computer.placement.profileRevision,
        diskGiB: 32, diskSku: 'Premium_LRS', state: 'deallocated', revision: 1, filesystemUuid: randomUUID(), createdAt: now, updatedAt: now,
      };
      try {
        await expectRollbackToWaitForWriter(apiA, {
          table: migration.lockedTable, write: async trx => trx('workspace_hosted_allocations').insert(record),
          down: migration.down, refusal: migration.refusal,
        });
        const saved = await apiA('workspace_hosted_allocations').where({ assignmentId }).first('computerId', 'diskSku');
        assert.deepEqual(saved, { computerId: computer.id, diskSku: 'Premium_LRS' });
      } finally {
        await apiA('workspace_hosted_allocations').where({ assignmentId }).delete();
        await apiA('workspace_computers').where({ id: computer.id }).delete();
      }
    });
  }

  it('preserves a Run joining a pending hosted start while rollback waits', async () => {
    const operationId = randomUUID(), runId = randomUUID();
    await apiA('workspace_computer_operations').insert({ id: operationId, action: 'start', status: 'pending' });
    try {
      await expectRollbackToWaitForWriter(apiA, {
        table: 'workspace_computer_operations', write: async trx => trx('workspace_hosted_start_runs').insert({ operationId, runId }),
        down: removeStartRuns, refusal: /Settle pending hosted starts/,
      });
      assert(await apiA('workspace_hosted_start_runs').where({ operationId, runId }).first());
    } finally {
      await apiA('workspace_computer_operations').where({ id: operationId }).delete();
    }
  });

  function hostedClaimGate(computer: Computer) {
    const profile = {
      id: computer.defaultProfileId!, revision: computer.placement.profileRevision, provider: 'docker' as const, enabled: true,
      capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4' as const, isolation: 'dedicated-machine' as const },
      machine: { architecture: 'linux/amd64' as const, supervisorImage: 's', workloadImage: 'w', cpuMillis: 500, memoryBytes: 536870912 },
      hosted: { provider: 'azure-vm' as const, location: 'eastus2' }
    };
    return new KnexHostedWorkspaceClaimGate({ list: () => [profile], resolveAdmission: () => profile, resolvePlacement: () => profile });
  }

  async function assignedStart() {
    const computer = { ...await own(), assignmentGeneration: 1 };
    const operationId = randomUUID(), runId = randomUUID(), now = new Date();
    await apiA('workspace_computers').where({ id: computer.id }).update({ assignmentGeneration: 1 });
    await apiA('workspace_computer_operations').insert({
      id: operationId, computerId: computer.id, userId: computer.userId,
      action: 'start', expectedRevision: computer.revision, status: 'pending', createdAt: now, updatedAt: now
    });
    await apiA('runs').insert({ id: runId, userId: computer.userId, status: 'running' });
    await apiA('workspace_hosted_start_runs').insert({ operationId, runId });
    const assignments = new KnexHostedComputerAllocationRepository(apiA);
    const claimed = await assignments.claim(computer, standardDisk(32), limits, operationId);
    assert.ok('allocation' in claimed);
    const vmIdentity = randomUUID(), principalId = randomUUID();
    const allocation = { ...claimed.allocation, vmIdentity, principalId };
    await apiA('workspace_hosted_allocations').where({ assignmentId: allocation.assignmentId }).update({ vmIdentity, principalId });

    return { computer, operationId, runId, allocation, assignments };
  }

  it('admits another Run during cloud reconciliation and commits independent guest readiness once', async () => {
    const { computer, operationId, allocation, assignments } = await assignedStart();
    const secondRun = randomUUID(), gate = hostedClaimGate(computer);
    await apiB('runs').insert({ id: secondRun, userId: computer.userId, status: 'running' });
    await apiB('run_execution_snapshots').insert({ runId: secondRun, payload: { computerId: computer.id } });
    let cloudObservations = 0, readinessChecks = 0;
    const provider = new HostedComputerComputeProvider(assignments, {
      reconcile: async () => {
        cloudObservations++;
        // Use an independent connection while the allocator owns the pending operation.
        await apiB.transaction(async trx => {
          await trx.raw("set local lock_timeout = '2s'");
          assert.equal(await gate.defer(trx, secondRun, ['workspace_gui_run_start']), true);
        });
        return { phase: 'guest', vmIdentity: allocation.vmIdentity, principalId: allocation.principalId };
      }
    }, () => ({
      ensureReady: async () => {
        readinessChecks++;
        await apiB.transaction(async trx => {
          await trx('workspace_computers').where({ id: computer.id }).forUpdate().noWait().first('id');
          await trx('workspace_hosted_allocations').where({ assignmentId: allocation.assignmentId }).forUpdate().noWait().first('assignmentId');
        });
      }, stop: async () => { },
    }), { dataDiskGiB: 32, dataDiskSku: 'StandardSSD_LRS', limits });
    try {
      await provider.ensureReady(computer, operationId);
      assert.equal(await apiB.transaction(trx => gate.defer(trx, secondRun, ['workspace_gui_run_start'])), true);
      await provider.ensureReady(computer, operationId);
      assert.equal(cloudObservations, 1);
      assert.equal(readinessChecks, 1);
      assert.equal((await apiB('workspace_hosted_start_runs').where({ operationId })).length, 2);
      assert.deepEqual(await apiB('workspace_hosted_allocations').where({ assignmentId: allocation.assignmentId }).first('state', 'revision'),
        { state: 'ready', revision: allocation.revision + 1 });
    } finally { await apiA('workspace_hosted_allocations').where({ assignmentId: allocation.assignmentId }).delete(); }
  });

  it('discards readiness when the Computer, Start, allocation revision or guest identity changes', async () => {
    const { computer, operationId, allocation, assignments } = await assignedStart();
    try {
      for (const stale of [{ ...computer, userId: randomUUID() }, { ...computer, revision: computer.revision + 1 },
      { ...computer, assignmentGeneration: 2 }]) {
        assert.equal(await assignments.confirmReady(stale, operationId, allocation), false);
      }
      for (const stale of [{ ...allocation, assignmentId: randomUUID() }, { ...allocation, revision: allocation.revision + 1 },
      { ...allocation, vmIdentity: randomUUID() }, { ...allocation, principalId: randomUUID() }]) {
        assert.equal(await assignments.confirmReady(computer, operationId, stale), false);
      }
      await apiB('workspace_computer_operations').where({ id: operationId }).update({ status: 'failed' });
      assert.equal(await assignments.confirmReady(computer, operationId, allocation), false);
      assert.deepEqual(await apiB('workspace_hosted_allocations').where({ assignmentId: allocation.assignmentId }).first('state', 'revision'),
        { state: 'preparing', revision: allocation.revision });
    } finally { await apiA('workspace_hosted_allocations').where({ assignmentId: allocation.assignmentId }).delete(); }
  });

  it('holds capacity on a rejected placement and only retries transient ARM errors', async () => {
    const testProfile = 'arm-retry-fairness';
    const computer = await own(randomUUID(), testProfile), other = await own(randomUUID(), testProfile);
    const now = new Date(Date.now() - 60_000);
    const operation = {
      id: randomUUID(), computerId: computer.id, userId: computer.userId, action: 'start' as const,
      requestDigest: 'a'.repeat(64), expectedRevision: computer.revision, status: 'pending' as const, createdAt: now, updatedAt: now
    };
    await apiA('workspace_computer_operations').insert(operation);
    const assignments = new KnexHostedComputerAllocationRepository(apiA);
    const otherOperation = {
      ...operation, id: randomUUID(), computerId: other.id, userId: other.userId,
      updatedAt: new Date(now.getTime() + 1)
    };
    await apiA('workspace_computer_operations').insert(otherOperation);
    const profile = { id: testProfile, revision: computer.placement.profileRevision };
    assert.deepEqual((await assignments.pendingOperations(profile, 1)).map(item => item.id), [operation.id]);
    let attempts = 0;
    const provider = new HostedComputerComputeProvider(assignments, {
      reconcile: async () => {
        if (++attempts === 1) throw new Error('ARM unavailable');
        throw new HostedComputerPlacementRejected('Configured SKU is unavailable');
      }
    }, () => { throw new Error('Unenrolled guest'); }, { dataDiskGiB: 32, dataDiskSku: 'Premium_LRS', limits });
    const allocation = () => apiB('workspace_hosted_allocations').where({ computerId: computer.id }).first('state', 'assignmentId');
    try {
      await assert.rejects(provider.ensureReady(computer, operation.id), HostedComputerPending);
      const preparing = await allocation();
      assert.equal(preparing.state, 'preparing');
      assert.deepEqual((await assignments.pendingOperations(profile, 1)).map(item => item.id), [otherOperation.id]);
      await assert.rejects(provider.ensureReady(computer, operation.id), HostedComputerOwnershipError);
      assert.deepEqual(await allocation(), { ...preparing, state: 'recovery_required' });
      await assert.rejects(provider.ensureReady(computer, operation.id), HostedComputerOwnershipError);
      assert.equal(attempts, 2);
      await new KnexComputerRepository(apiB).failOperation(operation);
      assert.equal((await apiA('workspace_computers').where({ id: computer.id }).first('status')).status, 'recovery_required');
      assert.equal((await apiA('workspace_computer_operations').where({ id: operation.id }).first('status')).status, 'failed');
      assert.deepEqual(await assignments.claim(other, standardDisk(32), limits), { limit: 'active_vms' });
    } finally {
      await apiA('workspace_hosted_allocations').where({ computerId: computer.id }).delete();
    }
  });
  it('upgrades a retained Standard SSD assignment without changing its size or identity', async () => {
    const computer = await own(), assignmentId = randomUUID(), diskIdentity = randomUUID(), now = new Date();
    await apiA.transaction(async trx => {
      await removeDiskSku(trx);
      await trx('workspace_hosted_allocations').insert({
        assignmentId, computerId: computer.id, userId: computer.userId,
        profileRevision: computer.placement.profileRevision, filesystemUuid: randomUUID(), diskGiB: 64, diskIdentity,
        state: 'deallocated', revision: 1, createdAt: now, updatedAt: now
      });
      await bindDiskSku(trx);
      const allocation = await trx('workspace_hosted_allocations').where({ assignmentId }).first('diskSku', 'diskGiB', 'diskIdentity');
      assert.deepEqual(allocation, { diskSku: 'StandardSSD_LRS', diskGiB: 64, diskIdentity });
      await trx('workspace_hosted_allocations').where({ assignmentId }).delete();
    });
  });
  it('keeps the authorized workspace call pending across worker replacement and cancels before dispatch', async () => {
    const computer = await own(), runId = randomUUID(), checkpointId = randomUUID(), callId = 'original-call';
    await apiA('workspace_computers').where({ id: computer.id }).update({ status: 'stopped' });
    await apiA('runs').insert({ id: runId, userId: computer.userId, status: 'running' });
    await apiA('run_execution_snapshots').insert({ runId, payload: { computerId: computer.id } });
    const call = { providerCallId: callId, toolName: 'workspace_gui_run_start', executionStatus: 'pending', approvalRequired: true, approvalStatus: 'pending' };
    await apiA('run_approval_checkpoints').insert({ id: checkpointId, runId, durableExecution: true, status: 'active', toolCalls: JSON.stringify([call]) });
    await apiA('run_processing_leases').insert({ runId, ownerId: 'worker-a', expiresAt: new Date(Date.now() + 60_000) });
    const gate = hostedClaimGate(computer);
    const media = { addReferences: async () => { }, replaceReferences: async () => { }, deleteReferences: async () => { }, deleteReferencesForOwners: async () => { } };
    const claim = (db: Knex, ownerId: string) => new KnexRunApprovalDao(db, media, gate)
      .claimCheckpointToolCallsForExecution(checkpointId, [callId], { runId, ownerId });
    await assert.rejects(claim(apiA, 'worker-a'));
    assert.equal((await apiA('workspace_computer_operations').where({ computerId: computer.id })).length, 0);
    await apiA('run_approval_checkpoints').where({ id: checkpointId }).update({ toolCalls: JSON.stringify([{ ...call, approvalStatus: 'approved' }]) });
    await assert.rejects(claim(apiA, 'worker-a'), WorkspaceToolPreparationPending);
    await apiB('run_processing_leases').where({ runId }).update({ ownerId: 'worker-b' });
    await assert.rejects(claim(apiB, 'worker-b'), WorkspaceToolPreparationPending);
    assert.equal((await apiA('workspace_computer_operations').where({ computerId: computer.id })).length, 1);
    assert.equal((await apiB('run_approval_checkpoints').where({ id: checkpointId }).first()).toolCalls[0].executionStatus, 'pending');
    await apiB('workspace_computers').where({ id: computer.id }).update({ status: 'ready' });
    await apiB('runs').where({ id: runId }).update({ cancelRequestedAt: new Date() });
    await assert.rejects(claim(apiB, 'worker-b'));
    await apiB('runs').where({ id: runId }).update({ cancelRequestedAt: null });
    const resumed = await claim(apiB, 'worker-b');
    assert.equal(resumed[0]?.providerCallId, callId);
    assert.equal(resumed[0]?.executionStatus, 'executing');
    assert.deepEqual(await claim(apiB, 'worker-b'), []);
  });
  it('stops an unallocated capacity-blocked explicit start with a replayable outcome', async () => {
    const computer = await own();
    const start = { id: randomUUID(), userId: computer.userId, computerId: computer.id, action: 'start' as const, requestDigest: 'a'.repeat(64) };
    const stop = { ...start, id: randomUUID(), action: 'stop' as const, requestDigest: 'b'.repeat(64) };
    await apiA('workspace_computer_operations').insert({
      ...start, status: 'pending', expectedRevision: computer.revision, createdAt: new Date(), updatedAt: new Date(),
    });
    await apiA('workspace_computers').where({ id: computer.id }).update({ hostedCapacityLimit: 'provisioned_computers' });

    const first = new KnexComputerRepository(apiA);
    const second = new KnexComputerRepository(apiB);
    const settled = await first.beginOperation(stop, {});
    assert.equal(settled.status, 'succeeded');
    assert.deepEqual(await second.beginOperation(stop, {}), settled);
    assert.equal((await apiB('workspace_computer_operations').where({ id: start.id }).first()).status, 'failed');
    const saved = await apiB('workspace_computers').where({ id: computer.id }).first();
    assert.equal(saved.status, 'stopped');
    assert.equal(saved.hostedCapacityLimit, null);
    assert.equal(saved.revision, computer.revision + 1);
    await assert.rejects(new KnexHostedComputerAllocationRepository(apiB).claim(
      computer, standardDisk(32), limits, start.id,
    ), /lifecycle changed/);
    assert.equal(await apiB('workspace_hosted_allocations').where({ computerId: computer.id }).first(), undefined);
  });

  it('keeps a capacity-marked start fenced when an allocation exists', async () => {
    const computer = await own();
    const start = { id: randomUUID(), userId: computer.userId, computerId: computer.id, action: 'start', requestDigest: 'a'.repeat(64) };
    await apiA('workspace_computer_operations').insert({
      ...start, status: 'pending', expectedRevision: computer.revision, createdAt: new Date(), updatedAt: new Date(),
    });
    const claim = await new KnexHostedComputerAllocationRepository(apiA).claim(
      computer, standardDisk(32), { maxComputers: 1000, maxActiveVms: 1000, maxRetainedGiB: 100000 }, start.id,
    );
    assert.ok('allocation' in claim);
    await apiA('workspace_computers').where({ id: computer.id }).update({ hostedCapacityLimit: 'provisioned_computers' });

    const repository = new KnexComputerRepository(apiB);
    await assert.rejects(repository.beginOperation({
      ...start, id: randomUUID(), action: 'stop', requestDigest: 'b'.repeat(64),
    }, {}), /provisioning has already started/);
    assert.equal((await apiB('workspace_computer_operations').where({ id: start.id }).first()).status, 'pending');
    await apiA('workspace_hosted_allocations').where({ computerId: computer.id }).delete();
  });

  it('withdraws a waiting start only after all authorized requesters cancel across API instances', async () => {
    const computer = await own(), ids = [randomUUID(), randomUUID()];
    await apiA('workspace_computers').where({ id: computer.id }).update({ status: 'stopped' });
    await apiA('runs').insert(ids.map(id => ({ id, userId: computer.userId, status: 'running' })));
    await Promise.all([apiA, apiB].map((pool, index) => new KnexComputerRepository(pool)
      .requestHostedStart(computer.userId, computer.id, ids[index])));
    const operation = await apiB('workspace_computer_operations').where({ computerId: computer.id }).first();
    computer.revision = operation.expectedRevision;
    const claim = (maxActiveVms: number) => new KnexHostedComputerAllocationRepository(apiB)
      .claim(computer, standardDisk(32), { ...limits, maxActiveVms }, operation.id);
    await apiA('runs').where({ id: ids[0] }).update({ status: 'cancelled' });
    assert.deepEqual(await claim(0), { limit: 'active_vms' });
    await apiA('runs').where({ id: ids[1] }).update({ cancelRequestedAt: new Date() });
    assert.deepEqual(await claim(1), { withdrawn: true });
    assert.equal((await apiB('workspace_computers').where({ id: computer.id }).first()).status, 'stopped');
    assert.equal(await apiB('workspace_hosted_allocations').where({ computerId: computer.id }).first(), undefined);
    await assert.rejects(claim(1));
  });

  it('replays one first-use operation after simultaneous API requests acquire the Computer lock', async () => {
    const computer = await own();
    await apiA('workspace_computers').where({ id: computer.id }).update({ status: 'stopped' });
    const request = { id: randomUUID(), userId: computer.userId, computerId: computer.id, action: 'start' as const, requestDigest: 'd'.repeat(64) };
    const first = new KnexComputerRepository(apiA), second = new KnexComputerRepository(apiB);
    const [left, right] = await Promise.all([first.beginOperation(request), second.beginOperation(request)]);
    assert.equal(left.id, right.id);
    assert.equal(left.expectedRevision, right.expectedRevision);
    assert.equal((await apiB('workspace_computer_operations').where({ computerId: computer.id })).length, 1);
    await assert.rejects(second.beginOperation({ ...request, userId: randomUUID() }), /already bound/);
  });
  it('charges one assignment on concurrent first use, holds ambiguous slots and preserves retained storage on wake', async () => {
    const a = new KnexHostedComputerAllocationRepository(apiA), b = new KnexHostedComputerAllocationRepository(apiB);
    const first = await own(), second = await own(first.userId, 'build'), third = await own();
    const buildDisk = { sizeGiB: 32, sku: 'Premium_LRS' as const };
    const [claimA, claimB] = await Promise.all([a.claim(first, standardDisk(64), limits), b.claim(first, standardDisk(64), limits)]);
    assert('allocation' in claimA && 'allocation' in claimB);
    assert.equal(claimA.allocation.assignmentId, claimB.allocation.assignmentId);
    assert.equal((await apiA('workspace_hosted_allocations')).length, 1);
    assert.deepEqual(await b.claim(second, standardDisk(32), limits), { limit: 'active_vms' });
    await apiA('workspace_hosted_allocations').update({ state: 'recovery_required' });
    assert.deepEqual(await b.claim(second, standardDisk(32), limits), { limit: 'active_vms' });
    await apiA('workspace_hosted_allocations').update({ state: 'deallocated' });
    assert.deepEqual(await b.claim(second, standardDisk(64), limits), { limit: 'retained_storage' });
    const build = await b.claim(second, buildDisk, limits);
    assert('allocation' in build);
    assert.equal(build.allocation.diskSku, 'Premium_LRS');
    assert.equal(build.allocation.diskGiB, 32);
    await assert.rejects(() => a.claim(second, standardDisk(32), limits), /different retained assignment/);
    await assert.rejects(() => a.claim(second, { ...buildDisk, sizeGiB: 64 }, limits), /different retained assignment/);
    await assert.rejects(() => removeDiskSku(apiA), /Premium SSD allocations/);
    assert.deepEqual(await a.claim(third, standardDisk(16), limits), { limit: 'provisioned_computers' });
    assert.deepEqual(await a.claim(first, standardDisk(64), limits), { limit: 'active_vms' });
    await apiB('workspace_hosted_allocations').where({ computerId: second.id }).update({ state: 'deallocated' });
    const wake = await a.claim(first, standardDisk(64), limits);
    assert('allocation' in wake);
    assert.equal(wake.allocation.assignmentId, claimA.allocation.assignmentId);
    assert.equal(wake.allocation.revision, 1);
    assert.equal(wake.allocation.diskSku, 'StandardSSD_LRS');
    await assert.rejects(() => a.claim(second, standardDisk(32), limits), /different retained assignment/);
    await assert.rejects(() => b.claim({ ...first, userId: third.userId }, standardDisk(64), limits), /placement or lifecycle/);
    await assert.rejects(() => b.claim({ ...first, revision: 0 }, standardDisk(64), limits), /placement or lifecycle/);

    const scope = '/subscriptions/' + randomUUID() + '/resourceGroups/qa';
    const enrolled = new KnexHostedGuestEnrollmentRepository(apiB, scope, new Map([['hosted-linux', first.placement.profileRevision]]));
    const vmId = randomUUID(), principalId = randomUUID(), assignmentId = wake.allocation.assignmentId;
    const proof = { assignmentId, computerId: first.id, vmId, filesystemUuid: wake.allocation.filesystemUuid, guestReleaseSha256: 'd'.repeat(64) };
    const confirmed = { principalId, vmResourceId: scope + '/providers/Microsoft.Compute/virtualMachines/gaia-' + assignmentId.replaceAll('-', '') };
    const auth = new HostedGuestEnrollmentService({ verify: async token => token === 'owner' ? confirmed : { ...confirmed, principalId: randomUUID() } },
      enrolled, proof.guestReleaseSha256, 30);
    await apiA('workspace_hosted_allocations').where({ assignmentId }).update({ diskIdentity: randomUUID(), nicIdentity: randomUUID(), vmIdentity: vmId, principalId });
    await assert.rejects(auth.issue('owner', proof));
    await assert.rejects(auth.initialize('observer', proof));
    await assert.rejects(auth.initialize('owner', { ...proof, computerId: second.id }));
    await assert.rejects(auth.initialize('owner', { ...proof, vmId: randomUUID() }));
    const customAudience = new HostedGuestEnrollmentService({ verify: async () => ({ principalId }) }, enrolled, proof.guestReleaseSha256, 30);
    const wrongVm = new HostedGuestEnrollmentService({ verify: async () => ({ principalId, vmResourceId: confirmed.vmResourceId + '-incorrect' }) }, enrolled, proof.guestReleaseSha256, 30);
    await assert.rejects(wrongVm.initialize('owner', proof));
    const wrongPrincipal = new HostedGuestEnrollmentService({ verify: async () => ({ principalId: randomUUID() }) }, enrolled, proof.guestReleaseSha256, 30);
    await assert.rejects(wrongPrincipal.initialize('owner', proof));
    const initial = await Promise.allSettled([customAudience.initialize('owner', proof), customAudience.initialize('owner', proof)]);
    assert.equal(initial.filter(result => result.status === 'fulfilled').length, 1);
    const grant = await auth.issue('owner', proof), retry = await auth.issue('owner', proof);
    assert.notEqual(retry.enrollmentToken, grant.enrollmentToken);
    const records = await apiA('workspace_machine_enrollments').where({ hostedAssignmentId: assignmentId });
    assert.equal(records.length, 2);
    assert.equal(records.find(row => row.id === retry.id).tokenHash, createHash('sha256').update(retry.enrollmentToken).digest('hex'));
    assert.equal((await apiA('workspace_machine_enrollments').where({ hostedAssignmentId: assignmentId }).where('expiresAt', '>', apiA.fn.now())).length, 1);
    const machineId = randomUUID();
    await apiA('workspace_execution_machines').insert({ id: machineId, computerId: first.id, userId: first.userId, status: 'enrolled', assignmentGeneration: 1 });
    await assert.rejects(auth.issue('owner', proof));
    const route = (legacy: boolean) => apiA.transaction(trx => assertInitialMachineConnectionDomains(trx, machineId, first.id, legacy));
    await assert.rejects(route(true));
    await apiA('workspace_computers').where({ id: first.id }).update({ assignmentGeneration: 1 });
    await apiA('workspace_machine_enrollments').where({ id: retry.id }).update({ machineId, usedAt: new Date() });
    await route(true);
    await assert.rejects(route(false));
    await apiA('workspace_hosted_allocations').where({ computerId: first.id }).update({ state: 'recovery_required' });
    await assert.rejects(route(true));

    const before = new Date(Date.now() - 60_000), old = new Date(before.getTime() - 60_000);
    await apiA('workspace_computers').where({ id: first.id }).update({ status: 'ready', updatedAt: old });
    await apiA('workspace_hosted_allocations').where({ computerId: first.id }).update({ state: 'ready' });
    const idle = () => b.idleComputers({ id: 'hosted-linux', revision: first.placement.profileRevision }, before, 8);
    assert.deepEqual(await idle(), [{ id: first.id, userId: first.userId }]);
    const workspace = randomUUID(), run = randomUUID();
    await apiA('workspace_runs').insert({ id: workspace, computerId: first.id, status: 'retained', generation: 1, createdAt: old });
    await apiA('workspace_gui_controls').insert({ workspaceId: workspace, generation: 1, document: { controller: { kind: 'human' } } });
    assert.deepEqual(await idle(), []);
    await apiA('workspace_gui_controls').where({ workspaceId: workspace }).update({ document: { controller: { kind: 'run' }, pendingInput: { epoch: 1 } } });
    assert.deepEqual(await idle(), []);
    await apiA('workspace_gui_controls').where({ workspaceId: workspace }).delete();
    await apiA('workspace_machine_operations').insert({ computerId: first.id, state: 'outcome_unknown' });
    assert.deepEqual(await idle(), []);
    await apiA('workspace_machine_operations').where({ computerId: first.id }).delete();
    await apiA('runs').insert({ id: run, userId: first.userId, status: 'running', updatedAt: old });
    await apiA('run_execution_snapshots').insert({ runId: run, payload: { computerId: first.id } });
    assert.deepEqual(await idle(), []);
    const stop = { id: randomUUID(), userId: first.userId, computerId: first.id, action: 'stop' as const, requestDigest: 'c'.repeat(64) };
    const repository = new KnexComputerRepository(apiB);
    await assert.rejects(repository.beginOperation(stop, { idleBefore: before }), /still in use/);
    await apiA('runs').where({ id: run }).update({ status: 'completed', updatedAt: new Date() });
    assert.deepEqual(await idle(), []);
    await apiA('runs').where({ id: run }).update({ updatedAt: old });
    assert.equal((await repository.beginOperation(stop, { idleBefore: before })).status, 'pending');
  });
  it('isolates two sizes, account defaults and conversation overrides across API instances', async () => {
    const standard = await own(), build = await own(standard.userId, 'build'), other = await own();
    const a = new KnexComputerRepository(apiA), b = new KnexComputerRepository(apiB);
    const chat = randomUUID();
    await apiA('conversations').insert({ id: chat, userId: standard.userId });
    await a.setPreference(standard.userId, standard.id);
    await b.setPreference(standard.userId, build.id, chat);
    assert.deepEqual(await b.preferences(standard.userId, chat), { defaultComputerId: standard.id, conversationComputerId: build.id });
    await assert.rejects(b.setPreference(other.userId, build.id));
    await assert.rejects(b.setPreference(other.userId, other.id, chat));
    await b.setPreference(standard.userId, null, chat);
    assert.equal((await a.preferences(standard.userId, chat)).conversationComputerId, undefined);
    assert.equal((await a.preferences(standard.userId)).defaultComputerId, standard.id);
    await b.setPreference(standard.userId, build.id, chat);
    await apiB('conversations').where({ id: chat }).delete();
    assert.equal((await a.preferences(standard.userId, chat)).conversationComputerId, undefined);
    assert.equal((await a.preferences(standard.userId)).defaultComputerId, standard.id);
    const ceiling = { maxComputers: 16, maxActiveVms: 16, maxRetainedGiB: 1024 };
    const assignments = await Promise.all([standard, build].map((computer, index) =>
      new KnexHostedComputerAllocationRepository(index ? apiB : apiA).claim(computer, standardDisk(32), ceiling)));
    const ids = assignments.map(claim => {
      assert('allocation' in claim);
      return claim.allocation.assignmentId;
    });
    assert.notEqual(ids[0], ids[1]);
  });

  it('processes the current placement first and resumes retained work when its profile revision is restored', async () => {
    const id = 'two-retained-revisions';
    const current = { id, revision: 'a'.repeat(64) }, archived = { id, revision: 'b'.repeat(64) };
    const older = await own(randomUUID(), id), newer = await own(randomUUID(), id);
    older.placement = { ...older.placement, profileRevision: archived.revision };
    await apiA('workspace_computers').where({ id: older.id }).update({ placement: JSON.stringify(older.placement) });
    const assignments = new KnexHostedComputerAllocationRepository(apiB);
    const cutoff = new Date(), oldest = new Date(cutoff.getTime() - 2000), recent = new Date(cutoff.getTime() - 1000);
    const cases = [
      { profile: archived, computer: older, at: oldest, operationId: randomUUID() },
      { profile: current, computer: newer, at: recent, operationId: randomUUID() },
    ];
    for (const { computer, at, operationId } of cases) {
      await apiA('workspace_computer_operations').insert({
        id: operationId, computerId: computer.id, userId: computer.userId,
        action: 'start', expectedRevision: computer.revision, status: 'pending', createdAt: at, updatedAt: at
      });
    }
    for (const { profile, operationId } of cases) {
      assert.deepEqual((await assignments.pendingOperations(profile, 1)).map(row => row.id), [operationId]);
    }

    for (const { computer, at, operationId } of cases) {
      const claim = await assignments.claim(computer, standardDisk(32), { maxComputers: 1000, maxActiveVms: 1000, maxRetainedGiB: 100000 }, operationId);
      assert.ok('allocation' in claim);
      await apiA('workspace_computer_operations').where({ id: operationId }).update({ status: 'succeeded' });
      await apiA('workspace_computers').where({ id: computer.id }).update({ status: 'ready', updatedAt: at });
      await apiA('workspace_hosted_allocations').where({ computerId: computer.id }).update({ state: 'ready' });
    }
    for (const { profile, computer } of cases) {
      assert.deepEqual(await assignments.idleComputers(profile, cutoff, 1), [{ id: computer.id, userId: computer.userId }]);
    }
  });
  it('admits more than three owners across backends with explicit unlimited quotas', async () => {
    const repositories = [apiA, apiB].map(db => new KnexHostedComputerAllocationRepository(db));
    const limits = { maxComputers: 'unlimited', maxActiveVms: 'unlimited', maxRetainedGiB: 'unlimited' } as const;
    const computers = await Promise.all(Array.from({ length: 4 }, () => own()));
    const claims = await Promise.all(computers.map((computer, index) =>
      repositories[index % repositories.length].claim(computer, standardDisk(64), limits)));

    assert(claims.every(claim => 'allocation' in claim));
    const next = await own();
    const finite = { ...limits, maxComputers: 3 };
    assert.deepEqual(await repositories[0].claim(next, standardDisk(64), finite), { limit: 'provisioned_computers' });
  });

});
