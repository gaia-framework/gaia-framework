import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createKnex, { type Knex } from 'knex';
import { operationDigest, type MachineOperation, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import { up as initial } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as durable } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as placement } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as computers } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as machines } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import { up as operations, down as removeOperations } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import { KnexWorkspaceMachineOperationRepository } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexWorkspaceMachineOperationRepository.js';
import { AesWorkspaceMachineAuthorityProtector } from '../../../../src/modules/workspaces/infrastructure/security/machines/AesWorkspaceMachineAuthorityProtector.js';
import { WorkspaceMachineOperationService } from '../../../../src/modules/workspaces/application/services/machines/WorkspaceMachineOperationService.js';
import type { ExecutionMachineIdentity } from '../../../../src/modules/workspaces/domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../src/modules/workspaces/domain/models/machines/MachineConnection.js';
import { KnexMachineConnectionRepository } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { up as connections } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000500_add_machine_connections.js';
import { up as workspacePerformance } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261124000200_workspace_performance.js';

import { up as lifecycleLeases, down as removeLifecycleLeases } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000200_fence_machine_operations_by_workspace_lease.js';
import { up as closedCapacity } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';
import { up as pendingCapacity } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';
import { up as handovers } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261028000200_add_machine_connection_handovers.js';
import type { WorkspaceLifecycleLease } from '../../../../src/modules/workspaces/domain/models/WorkspaceLifecycleLease.js';
import type { WorkspaceRun } from '../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import type { Computer } from '../../../../src/shared/domain/models/workspaces/Computer.js';
import { MachineRouteUnavailableError } from '../../../../src/shared/domain/errors/MachineRouteUnavailableError.js';

describe('Persisted machine workspace intent and private authority', () => {
  let knex: Knex, repository: KnexWorkspaceMachineOperationRepository, service: WorkspaceMachineOperationService;
  let machine: ExecutionMachineIdentity, one: Extract<MachineOperation, { kind: 'workspace.ensure' }>, authority: WorkspaceConnectionAuthority;
  let connection: MachineConnectionFence;
  let lease: WorkspaceLifecycleLease;
  let directory: string | undefined, schema: string | undefined;
  const key = randomBytes(32), postgresUrl = process.env.GAIA_MACHINE_OPERATIONS_POSTGRES_URL;
  const openSqlite = () => createKnex({ client: 'better-sqlite3', connection: { filename: join(directory!, 'operations.sqlite') }, useNullAsDefault: true });
  const connectService = () => {
    repository = new KnexWorkspaceMachineOperationRepository(knex);
    service = new WorkspaceMachineOperationService(repository, new AesWorkspaceMachineAuthorityProtector(key));
  };
  let fixtureReady = false;
  beforeEach(async () => {
    fixtureReady = false;
    if (postgresUrl) {
      directory = await mkdtemp(join(tmpdir(), 'gaia-machine-operation-pg-proof-'));
      const url = new URL(postgresUrl);
      assert(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/gaia_machine_operations');
      schema = `operations_${randomUUID().replaceAll('-', '')}`;
      knex = createKnex({ client: 'pg', connection: postgresUrl, searchPath: [schema] });
      await knex.raw('create schema ??', [schema]);
    } else {
      directory = await mkdtemp(join(tmpdir(), 'gaia-machine-operation-db-'));
      knex = openSqlite();
    }
    for (const migrate of [initial, durable, placement, computers, machines, operations, connections, workspacePerformance, lifecycleLeases, closedCapacity, pendingCapacity, handovers]) await migrate(knex);
    const computerId = randomUUID(), workspaceId = randomUUID(), now = new Date();
    await knex('workspace_computers').insert({
      id: computerId, userId: 'owner', name: 'Operations fixture',
      placement: JSON.stringify({ provider: 'docker', profileId: 'machine-fixture', profileRevision: 'one' }),
      status: 'ready', revision: 0, assignmentGeneration: 1, createdAt: now, updatedAt: now
    });
    machine = {
      id: randomUUID(), computerId, userId: 'owner', assignmentGeneration: 1, credentialEpoch: 1,
      publicKey: randomBytes(32).toString('base64url'), architecture: 'linux/amd64', agentVersion: 'fixture', status: 'enrolled', createdAt: now
    };
    await knex('workspace_execution_machines').insert(machine);
    connection = await new KnexMachineConnectionRepository(knex).claim(machine, randomUUID(), new Date(Date.now() + 120_000));
    lease = { workspaceId, owner: randomUUID(), generation: 1 };
    await knex('workspace_runs').insert({
      lifecycleLeaseOwner: lease.owner, lifecycleLeaseExpiresAt: new Date(Date.now() + 120_000), id: workspaceId, computerId, userId: machine.userId, durable: true, generation: 1,
      status: 'starting', runnerProvider: 'docker', runnerImage: `sha256:${'a'.repeat(64)}`
    });
    const request = {
      version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
      binding: { machineId: machine.id, computerId, userId: machine.userId, assignmentGeneration: 1, workspaceId, workspaceGeneration: 1 },
      spec: { supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`, gui: false, cpuMillis: 1000, memoryBytes: 536_870_912 }
    };
    one = { ...request, requestDigest: operationDigest(request) };
    authority = {
      workspaceId, generation: 1, token: 'PRIVATE_ACCESS_AUTHORITY'.repeat(2), refreshToken: 'PRIVATE_REFRESH_AUTHORITY'.repeat(2),
      expiresAt: new Date(Date.now() + 60_000).toISOString(), httpUrl: 'https://callback.example', websocketUrl: 'wss://callback.example/runner'
    };
    connectService();
    fixtureReady = true;
  });
  afterEach(async function() {
    if (directory && fixtureReady) await writeFile(join(directory, 'operation-proof.json'), JSON.stringify({
      operations: await knex('workspace_machine_operations').select('id', 'machineId', 'workspaceId', 'userId', 'assignmentGeneration', 'requestDigest', 'state', 'lifecycleLeaseOwner', 'lifecycleLeaseGeneration'),
      workspaces: await knex('workspace_runs').select('id', 'generation', 'status', 'lifecycleLeaseOwner', 'lifecycleLeaseExpiresAt'),
      heads: await knex('workspace_machine_connection_heads').select('*'),
      connections: await knex('workspace_machine_connections').orderBy('generation'),
    }, null, 2));
    const failed = !fixtureReady || this.currentTest?.state !== 'passed';
    if (schema && !failed) await knex.raw('drop schema ?? cascade', [schema]);
    await knex.destroy();
    console.log(JSON.stringify({ kind: 'machine-operation-persistence-receipt', directory, schema, status: failed ? 'FAILED' : 'PASS' }));
    schema = undefined;
    directory = undefined;
  });

  it('persists ciphertext before dispatch and retrieves it after reconnecting to the actual database', async () => {
    const accepted = await service.prepare(one, lease, authority);
    assert.equal(accepted.state, 'prepared');
    const row = await knex('workspace_machine_operations').where({ id: one.id }).first();
    assert(row.protectedAuthority.startsWith('gcm1.'));
    assert(!JSON.stringify(row).includes(authority.token));
    assert(!JSON.stringify(row).includes(authority.refreshToken));
    assert(!JSON.stringify(row.operation).includes('protectedAuthority'));
    if (!postgresUrl) {
      await knex.destroy();
      knex = openSqlite();
    } else await knex.raw('select 1');
    connectService();
    assert.deepEqual((await service.forDispatch(one.id, machine.id)).authority, authority);
    await assert.rejects(service.forDispatch(one.id, randomUUID()), /unavailable/);
    await assert.rejects(removeOperations(knex), /persisted machine/);
  });

  async function runningWorkspace(gui = true) {
    const spec = { ...one.spec, gui, memoryBytes: 2 * 1024 ** 3 };
    const request = { version: one.version, id: one.id, kind: one.kind, binding: one.binding, spec };
    one = { ...request, requestDigest: operationDigest(request) };
    const placement = { provider: 'docker' as const, profileId: 'machine-fixture', profileRevision: 'one' };
    const run: WorkspaceRun = {
      id: one.binding.workspaceId, userId: machine.userId, computerId: machine.computerId,
      runnerId: `gaia-workspace-${one.binding.workspaceId}-1`, parentRunId: randomUUID(), generation: 1,
      status: 'running', durable: true, gui, runnerProvider: 'docker', runnerImage: spec.supervisorImage,
      placement, createdAt: new Date()
    };
    await knex('workspace_runs').where({ id: run.id }).update({
      gui, parentRunId: run.parentRunId,
      runnerId: run.runnerId, placement: JSON.stringify(placement)
    });
    await service.prepare(one, lease, authority);
    await service.observe(machine, { operationId: one.id, requestDigest: one.requestDigest, state: 'running' }, connection);
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'running', lifecycleLeaseExpiresAt: new Date(Date.now() - 1) });
    await knex('workspace_computers').where({ id: machine.computerId }).update({ status: 'draining' });
    const current = { machine, connection };

    return { spec, run, current };
  }

  it('pins the original GUI allocation across route replacement without authorizing a stale route or credential', async () => {
    const { spec, run, current } = await runningWorkspace();
    const computer: Computer = {
      id: machine.computerId, userId: machine.userId, name: 'Fixture', placement: run.placement!,
      status: 'draining', revision: 0, assignmentGeneration: 1, createdAt: new Date(), updatedAt: new Date()
    };
    const before = await repository.readGuiWaitIdentity(run, computer, machine.architecture, spec);
    assert(before);
    assert.equal(before.ensureOperationId, one.id);
    assert.equal(before.ensureRequestDigest, one.requestDigest);
    const connections = new KnexMachineConnectionRepository(knex);
    const successor = await connections.claim(machine, randomUUID(), new Date(Date.now() + 120_000));
    assert.deepEqual(await repository.readGuiWaitIdentity(run, computer, machine.architecture, spec), before);
    assert.equal(await connections.findFresh(computer, new Date(Date.now() - 45_000)), null);
    await assert.rejects(repository.hasRunningMachineEnsure(run, current, spec), MachineRouteUnavailableError);
    assert.equal(await repository.hasRunningMachineEnsure(run, { machine, connection: successor }, spec), true);
    await assert.rejects(connections.assertCurrent(machine, { ...successor, connectionId: randomUUID() }),
      error => error instanceof Error && !(error instanceof MachineRouteUnavailableError));
    await knex('workspace_execution_machines').where({ id: machine.id }).update({ credentialEpoch: 2 });
    const changed = await repository.readGuiWaitIdentity(run, computer, machine.architecture, spec);
    assert(changed);
    assert.equal(changed.credentialEpoch, 2);
    assert.notDeepEqual(changed, before);
    await assert.rejects(connections.assertCurrent(machine, successor),
      error => error instanceof Error && !(error instanceof MachineRouteUnavailableError));
    assert.equal(await repository.readGuiWaitIdentity({ ...run, userId: 'foreign' }, computer, machine.architecture, spec), null);
    assert.equal(await repository.readGuiWaitIdentity(run, { ...computer, assignmentGeneration: 2 }, machine.architecture, spec), null);
    assert.equal(await repository.readGuiWaitIdentity(run, computer, machine.architecture, { ...spec, cpuMillis: 2000 }), null);
  });

  if (postgresUrl) it('locks the Computer before its machine and observes a credential rotation during that wait', async () => {
    const { run, spec, current } = await runningWorkspace();
    const writer = await knex.transaction();
    let read: Promise<boolean> | undefined;
    try {
      const { rows: [host] } = await writer.raw('select pg_backend_pid() as pid');
      await writer('workspace_computers').where({ id: machine.computerId }).forUpdate().first('id');
      read = repository.hasRunningMachineEnsure(run, current, spec);
      void read.catch(() => { });
      const deadline = Date.now() + 5000;
      for (; ;) {
        const { rows: [waiter] } = await knex.raw(
          'select exists (select 1 from pg_stat_activity where ?::int = any(pg_blocking_pids(pid))) as blocked', [host.pid]);
        if (waiter.blocked) break;
        assert(Date.now() < deadline, 'the reader did not wait for the Computer lock');
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      await writer('workspace_execution_machines').where({ id: machine.id }).forUpdate().noWait().first('id');
      await writer('workspace_execution_machines').where({ id: machine.id }).update({ credentialEpoch: machine.credentialEpoch + 1 });
      await writer.commit();
      await assert.rejects(read, /authority is unavailable/);
    } finally {
      if (!writer.isCompleted()) await writer.rollback();
      await read?.catch(() => { });
    }
  });

  it('binds headless Git to the original headless ensure and refuses a change of mode', async () => {
    const { run, current, spec } = await runningWorkspace(false);
    assert.equal(await repository.hasRunningMachineEnsure(run, current, spec), true);
    assert.equal(await repository.hasRunningMachineEnsure(run, current, { ...spec, gui: true }), false);
    assert.equal(await repository.hasRunningMachineEnsure({ ...run, gui: true }, current, { ...spec, gui: true }), false);
  });

  it('keeps running GUI authority bound to its original terminal ensure and current assignment while draining', async () => {
    const { spec, run, current } = await runningWorkspace();
    assert.equal(await repository.hasRunningMachineEnsure(run, current, spec), true);
    assert.equal(await repository.hasRunningMachineEnsure(run, current, {
      memoryBytes: spec.memoryBytes, cpuMillis: spec.cpuMillis,
      gui: true, workloadImage: spec.workloadImage, supervisorImage: spec.supervisorImage
    }), true);
    const substituted = {
      version: one.version, id: randomUUID(), kind: one.kind,
      binding: { ...one.binding, workspaceId: randomUUID() }, spec
    };
    const substitutedJson = JSON.stringify({ ...substituted, requestDigest: operationDigest(substituted) });
    const replaceJson = () => knex('workspace_machine_operations').where({ id: one.id }).update({ operation: substitutedJson });
    if (postgresUrl) {
      // PostgreSQL's owning invariant rejects corruption at write time as well.
      await assert.rejects(replaceJson(), /binding differs/);
    } else {
      await replaceJson();
      await assert.rejects(repository.hasRunningMachineEnsure(run, current, spec), /evidence/);
      await knex('workspace_machine_operations').where({ id: one.id }).update({ operation: JSON.stringify(one) });
    }
    assert.equal(await repository.hasRunningMachineEnsure(run, current, { ...spec, cpuMillis: 2000 }), false);
    assert.equal(await repository.hasRunningMachineEnsure({ ...run, generation: 2 }, current, spec), false);
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'retained' });
    assert.equal(await repository.hasRunningMachineEnsure(run, current, spec), false);
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'running' });
    await knex('workspace_computers').where({ id: machine.computerId }).update({ assignmentGeneration: 2 });
    await assert.rejects(repository.hasRunningMachineEnsure(run, current, spec), /authority/);
    await knex('workspace_computers').where({ id: machine.computerId }).update({ assignmentGeneration: 1, status: 'ready' });
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'starting', lifecycleLeaseExpiresAt: new Date(Date.now() + 60_000) });
    const duplicateRequest = { version: one.version, id: randomUUID(), kind: one.kind, binding: one.binding, spec };
    const duplicate = { ...duplicateRequest, requestDigest: operationDigest(duplicateRequest) };
    await service.prepare(duplicate, lease, authority);
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'running' });
    assert.equal(await repository.hasRunningMachineEnsure(run, current, spec), false);
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'starting' });
    await service.observe(machine, { operationId: duplicate.id, requestDigest: duplicate.requestDigest, state: 'running' }, connection);
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'running' });
    await knex('workspace_computers').where({ id: machine.computerId }).update({ status: 'draining' });
    assert.equal(await repository.hasRunningMachineEnsure(run, current, spec), false);
  });

  for (const state of ['rejected', 'outcome_unknown'] as const) {
    it(`refuses running GUI access with a conflicting ${state} ensure in the same generation`, async () => {
      const { spec, run, current } = await runningWorkspace();
      await knex('workspace_computers').where({ id: machine.computerId }).update({ status: 'ready' });
      await knex('workspace_runs').where({ id: run.id }).update({ status: 'starting', lifecycleLeaseExpiresAt: new Date(Date.now() + 60_000) });
      const request = { version: one.version, id: randomUUID(), kind: one.kind, binding: one.binding, spec };
      const conflict = { ...request, requestDigest: operationDigest(request) };
      await service.prepare(conflict, lease, authority);
      await service.observe(machine, { operationId: conflict.id, requestDigest: conflict.requestDigest, state }, connection);
      await knex('workspace_runs').where({ id: run.id }).update({ status: 'running' });
      assert.equal(await repository.hasRunningMachineEnsure(run, current, spec), false);
    });
  }

  it('refuses GUI lifecycle management atomically if native capacity authority appears after selection', async () => {
    await knex('workspace_runs').where({ id: one.binding.workspaceId }).update({ gui: true, parentRunId: randomUUID() });
    await knex('workspace_machine_capacity_policies').insert({
      id: randomUUID(), revision: 1,
      computerId: machine.computerId, machineId: machine.id, userId: machine.userId, assignmentGeneration: 1,
      cpuMillis: 2000, memoryBytes: 2 * 1024 ** 3, policy: JSON.stringify({ SYNTHETIC_NOT_REGISTERED: true }),
      digest: 'a'.repeat(64), configDigest: 'b'.repeat(64), approvedSpecDigest: 'c'.repeat(64),
      profileId: 'machine-fixture', profileRevision: 'one', registrationReference: JSON.stringify({ synthetic: true }),
      inventoryReference: JSON.stringify({ synthetic: true }), createdAt: new Date()
    });
    for (const kind of ['workspace.observe', 'workspace.stop', 'workspace.delete'] as const) {
      if (kind === 'workspace.delete') await knex('workspace_runs').where({ id: one.binding.workspaceId }).update({ status: 'deleting' });
      const request = { version: 1 as const, id: randomUUID(), kind, binding: one.binding };
      await assert.rejects(service.prepare({ ...request, requestDigest: operationDigest(request) }, lease), /capacity|prerequisites/i);
    }
  });

  it('deduplicates competing acceptance and refuses changed operation identity, foreign owners and stale authority', async () => {
    const accepted = await Promise.all([service.prepare(one, lease, authority), service.prepare(one, lease, authority)]);
    assert.equal(accepted[0].operation.id, accepted[1].operation.id);
    assert.equal(Number((await knex('workspace_machine_operations').count({ count: '*' }).first())?.count), 1);
    const request = { version: one.version, id: one.id, kind: one.kind, binding: one.binding, spec: { ...one.spec, cpuMillis: 2000 } };
    await assert.rejects(service.prepare({ ...request, requestDigest: operationDigest(request) }, lease, authority), /identity conflict/);
    for (const change of [{ userId: 'other' }, { assignmentGeneration: 2 }, { workspaceGeneration: 2 }]) {
      const request = { version: one.version, id: randomUUID(), kind: one.kind, binding: { ...one.binding, ...change }, spec: one.spec };
      await assert.rejects(service.prepare({ ...request, requestDigest: operationDigest(request) }, lease,
        { ...authority, generation: request.binding.workspaceGeneration }), /unavailable/);
    }
    await knex('workspace_execution_machines').where({ id: machine.id }).update({ status: 'revoked' });
    await assert.rejects(service.forDispatch(one.id, machine.id), /unavailable/);
  });

  it('requires explicit deleting status and seals unknown/rejected observations against later success', async () => {
    await service.prepare(one, lease, authority);
    const observed = { operationId: one.id, requestDigest: one.requestDigest, state: 'outcome_unknown' as const, code: 'internal_error' as const };
    await service.observe(machine, observed, connection);
    await assert.rejects(service.observe(machine, { ...observed, state: 'running' }, connection), /sealed/);
    await assert.rejects(service.observe({ ...machine, userId: 'other' }, observed, connection), /authority/);
    const request = { version: 1 as const, id: randomUUID(), kind: 'workspace.delete' as const, binding: one.binding };
    const deletion = { ...request, requestDigest: operationDigest(request) };
    await assert.rejects(service.prepare(deletion, lease), /not authorized/);
    await knex('workspace_runs').where({ id: one.binding.workspaceId }).update({ status: 'deleting' });
    assert.equal((await service.prepare(deletion, lease)).state, 'prepared');
    assert.equal((await service.observe(machine, { operationId: deletion.id, requestDigest: deletion.requestDigest, state: 'deleted' }, connection)).state, 'deleted');
    await assert.rejects(service.prepare(deletion, lease, authority), /could not be protected/);
  });

  it('deletes an unstarted workspace only under its actual generation-zero lease and deleting state', async () => {
    await knex('workspace_runs').where({ id: lease.workspaceId }).update({ generation: 0 });
    const initialLease = { ...lease, generation: 0 };
    const request = { version: 1 as const, id: randomUUID(), kind: 'workspace.delete' as const, binding: one.binding };
    const deletion = { ...request, requestDigest: operationDigest(request) };
    await assert.rejects(service.prepare(deletion, initialLease), /not authorized/);
    await assert.rejects(service.prepare(one, initialLease, authority), /unavailable/);
    await knex('workspace_runs').where({ id: lease.workspaceId }).update({ status: 'deleting' });
    await assert.rejects(service.prepare(deletion, lease), /lifecycle lease/);
    await service.prepare(deletion, initialLease);
    const dispatched = await service.forDispatch(deletion.id, machine.id);
    assert.equal(dispatched.operation.binding.workspaceGeneration, 1);
    const row = await knex('workspace_machine_operations').where({ id: deletion.id }).first();
    assert.equal(Number(row.lifecycleLeaseGeneration), 0);
    assert.equal(Number(row.workspaceGeneration), 1);
    assert.equal(Number((await knex('workspace_machine_operations').count({ count: '*' }).first())?.count), 1);
  });

  it('authenticates ciphertext against persisted intent instead of accepting a different workspace or operation', async () => {
    await service.prepare(one, lease, authority);
    const row = await knex('workspace_machine_operations').where({ id: one.id }).first();
    await knex('workspace_machine_operations').where({ id: one.id }).update({ protectedAuthority: row.protectedAuthority.slice(0, -8) + 'aaaaaaaa' });
    await assert.rejects(service.forDispatch(one.id, machine.id), /Protected machine workspace authority/);
    await assert.rejects(service.prepare({ ...one, id: randomUUID(), requestDigest: 'a'.repeat(64) }, lease, authority), /could not be protected/);
  });

  it('rejects an old connection observation atomically after another API takes ownership', async () => {
    await service.prepare(one, lease, authority);
    const current = await new KnexMachineConnectionRepository(knex).claim(machine, randomUUID(), new Date(Date.now() + 120_000));
    const observation = { operationId: one.id, requestDigest: one.requestDigest, state: 'running' as const };
    await assert.rejects(service.observe(machine, observation, connection), /authority/);
    const afterRejected = (await knex('workspace_machine_operations').where({ id: one.id }).first('state')).state;
    assert.equal(afterRejected, 'prepared');
    assert.equal((await service.observe(machine, observation, current)).state, 'running');
    await writeFile(join(directory!, 'stale-observation-proof.json'), JSON.stringify({
      operationId: one.id,
      rejectedConnection: connection, acceptedConnection: current, afterRejected, afterCurrent: 'running'
    }, null, 2));
  });

  it('refuses preparation after the durable workspace lifecycle lease expires', async () => {
    await knex('workspace_runs').where({ id: one.binding.workspaceId }).update({
      lifecycleLeaseOwner: randomUUID(), lifecycleLeaseExpiresAt: new Date(Date.now() - 1000),
    });
    await assert.rejects(service.prepare(one, lease, authority), /lifecycle lease/);
    assert.equal(Number((await knex('workspace_machine_operations').count({ count: '*' }).first())?.count), 0);
  });

  it('rechecks lease expiry, release and generation before dispatch without erasing accepted intent', async () => {
    await service.prepare(one, lease, authority);
    for (const update of [{ lifecycleLeaseExpiresAt: new Date(Date.now() - 1000) },
    { lifecycleLeaseOwner: null }, { lifecycleLeaseOwner: randomUUID() }, { generation: 2 }]) {
      await knex('workspace_runs').where({ id: lease.workspaceId }).update({
        lifecycleLeaseOwner: lease.owner,
        lifecycleLeaseExpiresAt: new Date(Date.now() + 120_000), generation: lease.generation, ...update
      });
      await assert.rejects(service.forDispatch(one.id, machine.id), /lifecycle lease/);
      assert.equal((await knex('workspace_machine_operations').where({ id: one.id }).first('state')).state, 'prepared');
    }
    // A real late result is still retained as evidence; it grants no workspace lifecycle write.
    assert.equal((await service.observe(machine, { operationId: one.id, requestDigest: one.requestDigest, state: 'outcome_unknown' }, connection)).state, 'outcome_unknown');
  });

  it('uses the current lease generation while stopping the previous revoked runner generation', async () => {
    await knex('workspace_runs').where({ id: lease.workspaceId }).update({ generation: 2, status: 'retained' });
    const request = { version: 1 as const, id: randomUUID(), kind: 'workspace.stop' as const, binding: one.binding };
    const operation = { ...request, requestDigest: operationDigest(request) }, current = { ...lease, generation: 2 };
    await assert.rejects(service.prepare(operation, lease), /lifecycle lease/);
    await service.prepare(operation, current);
    assert.equal((await service.forDispatch(operation.id, machine.id)).operation.binding.workspaceGeneration, 1);
    await assert.rejects(removeLifecycleLeases(knex), /persisted machine lifecycle/);
    const replacement = { ...current, owner: randomUUID() };
    await knex('workspace_runs').where({ id: lease.workspaceId }).update({ lifecycleLeaseOwner: replacement.owner });
    await assert.rejects(service.prepare(operation, replacement), /lease conflict/);
  });

  it('fails closed for pre-migration intent without inventing a lifecycle owner', async () => {
    await service.prepare(one, lease, authority);
    await knex('workspace_machine_operations').where({ id: one.id }).update({ lifecycleLeaseOwner: null, lifecycleLeaseGeneration: null });
    await assert.rejects(service.forDispatch(one.id, machine.id), /lifecycle lease/);
    assert.equal((await knex('workspace_machine_operations').where({ id: one.id }).first('state')).state, 'prepared');
  });

  it('serializes dispatch with a competing PostgreSQL lifecycle takeover', async function() {
    if (!postgresUrl) {
      this.skip();
      return;
    }
    await service.prepare(one, lease, authority);
    const transaction = await knex.transaction();
    try {
      await transaction('workspace_runs').where({ id: lease.workspaceId }).update({ lifecycleLeaseOwner: randomUUID() });
      let settled = false;
      const dispatch = assert.rejects(service.forDispatch(one.id, machine.id), /lifecycle lease/).finally(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(settled, false, 'Dispatch must wait for the conflicting workspace row lock');
      await transaction.commit();
      await dispatch;
      assert.equal((await knex('workspace_machine_operations').where({ id: one.id }).first('state')).state, 'prepared');
    } finally { if (!transaction.isCompleted()) await transaction.rollback(); }
  });
  it('reads persisted private authority only through the exact current SQL dispatch fence', async () => {
    await service.prepare(one, lease, authority);
    const current = new WorkspaceMachineOperationService(repository, new AesWorkspaceMachineAuthorityProtector(key), repository);
    assert.deepEqual((await current.forCurrentDispatch(one.id, { machine, connection })).authority, authority);
    assert.equal((await knex('workspace_machine_operations').where({ id: one.id }).first('state')).state, 'prepared');
    await assert.rejects(current.forCurrentDispatch(randomUUID(), { machine, connection }), /unavailable/);
  });

  it('rejects an old dispatch head after replacement while allowing the same intent on the new connection', async () => {
    await service.prepare(one, lease, authority);
    const current = new WorkspaceMachineOperationService(repository, new AesWorkspaceMachineAuthorityProtector(key), repository);
    const replacement = await new KnexMachineConnectionRepository(knex).claim(machine, randomUUID(), new Date(Date.now() + 120_000));
    await assert.rejects(current.forCurrentDispatch(one.id, { machine, connection }), /authority is unavailable/);
    assert.deepEqual((await current.forCurrentDispatch(one.id, { machine, connection: replacement })).authority, authority);
    assert.equal((await knex('workspace_machine_operations').where({ id: one.id }).first('state')).state, 'prepared');
  });

  it('rejects foreign, stale credential, assignment and expired session dispatch without altering accepted intent', async () => {
    await service.prepare(one, lease, authority);
    const current = new WorkspaceMachineOperationService(repository, new AesWorkspaceMachineAuthorityProtector(key), repository);
    for (const change of [{ userId: 'foreign' }, { credentialEpoch: 2 }, { assignmentGeneration: 2 }]) {
      await assert.rejects(current.forCurrentDispatch(one.id, { machine: { ...machine, ...change }, connection }), /authority is unavailable/);
    }
    await knex('workspace_machine_connections').where({ connectionId: connection.connectionId }).update({ expiresAt: new Date(Date.now() - 1) });
    await assert.rejects(current.forCurrentDispatch(one.id, { machine, connection }), /authority is unavailable/);
    assert.equal((await knex('workspace_machine_operations').where({ id: one.id }).first('state')).state, 'prepared');
  });

  it('keeps the new live dispatch path closed when only the legacy repository port was configured', async () => {
    await service.prepare(one, lease, authority);
    await assert.rejects(service.forCurrentDispatch(one.id, { machine, connection }), /Current machine dispatch is unavailable/);
    assert.deepEqual((await service.forDispatch(one.id, machine.id)).authority, authority);
  });

});
