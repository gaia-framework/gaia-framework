import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createKnex, { type Knex } from 'knex';
import { readMachineDomainRows } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/readMachineDomainRows.js';
import { MachineConnectionService } from '../../../../../src/modules/workspaces/application/services/machines/MachineConnectionService.js';
import { computerRequestDigest } from '../../../../../src/modules/workspaces/domain/models/HostedComputerAllocation.js';
import { KnexMachineConnectionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import type { ExecutionMachineIdentity } from '../../../../../src/modules/workspaces/domain/models/machines/ExecutionMachineIdentity.js';
import type { Computer } from '../../../../../src/shared/domain/models/workspaces/Computer.js';
import { up as initial } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as durable } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as placement } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as computers } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as machines } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import { up as operations } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import { up as handovers } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261028000200_add_machine_connection_handovers.js';
import { up as capacityAuthority } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';
import { up as connections, down as removeConnections } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000500_add_machine_connections.js';
import { up as workspacePerformance } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261124000200_workspace_performance.js';
import { up as closedReports } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000200_add_closed_machine_capacity_reports.js';

import { up as pendingCapacity } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';
import { up as preparedCapacity } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261027000100_add_prepared_capacity_final_intents.js';
import { up as activeCapacity } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261101000100_add_active_machine_capacity_generations.js';

describe('Persisted machine connection fences and fresh capacity', () => {
  let first: Knex, second: Knex, one: MachineConnectionService, two: MachineConnectionService;
  let machine: ExecutionMachineIdentity, computer: Computer, directory: string, schema: string | undefined;
  const postgres = process.env.GAIA_MACHINE_CONNECTION_POSTGRES_URL;
  const capacity = { availableCpuMillis: 2000, availableMemoryBytes: 1_073_741_824, storageReady: true };
  const expiry = () => new Date(Date.now() + 120_000);
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-machine-connection-'));
    if (postgres) {
      const url = new URL(postgres);
      assert(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/gaia_machine_connections');
      schema = `connections_${randomUUID().replaceAll('-', '')}`;
      first = createKnex({ client: 'pg', connection: postgres, searchPath: [schema] });
      await first.raw('create schema ??', [schema]);
      second = createKnex({ client: 'pg', connection: postgres, searchPath: [schema] });
    } else {
      const configuration = { client: 'better-sqlite3', connection: { filename: join(directory, 'connections.sqlite') }, useNullAsDefault: true };
      first = createKnex(configuration);
      await first.raw('PRAGMA journal_mode=WAL');
      second = createKnex(configuration);
    }
    for (const migrate of [initial, durable, placement, computers, machines, operations, connections, workspacePerformance, capacityAuthority, closedReports, handovers]) await migrate(first);
    const now = new Date();
    computer = {
      id: randomUUID(), userId: 'connection-owner', name: 'Connection fixture', status: 'ready', revision: 0,
      assignmentGeneration: 1, placement: { provider: 'docker', profileId: 'connection-fixture', profileRevision: 'one' }, createdAt: now, updatedAt: now
    };
    await first('workspace_computers').insert({ ...computer, placement: JSON.stringify(computer.placement) });
    machine = {
      id: randomUUID(), computerId: computer.id, userId: computer.userId, credentialEpoch: 1,
      assignmentGeneration: 1, publicKey: 'fixture-public-key', architecture: 'linux/amd64', agentVersion: 'fixture', status: 'enrolled', createdAt: now
    };
    await first('workspace_execution_machines').insert(machine);
    one = new MachineConnectionService(new KnexMachineConnectionRepository(first));
    two = new MachineConnectionService(new KnexMachineConnectionRepository(second));
  });
  function connectionReceipt(passed: boolean, testTitle: string | undefined) {
    return {
      status: passed ? 'PASS' : 'FAILED',
      case: testTitle, machineId: machine?.id, computerId: computer?.id, schema,
      dialect: postgres ? 'pg' : 'sqlite', terminalAt: new Date().toISOString()
    };
  }
  afterEach(async function() {
    const passed = this.currentTest?.state === 'passed';
    await writeFile(join(directory, 'connection-proof.json'), JSON.stringify({
      heads: await first('workspace_machine_connection_heads').select('*'),
      connections: await first('workspace_machine_connections').orderBy('generation'),
      machines: await first('workspace_execution_machines').select('id', 'userId', 'computerId', 'assignmentGeneration', 'credentialEpoch', 'status'),
      computers: await first('workspace_computers').select('id', 'userId', 'assignmentGeneration', 'status'),
    }, null, 2));
    await writeFile(join(directory, 'receipt.json'), JSON.stringify(connectionReceipt(passed, this.currentTest?.title), null, 2));
    if (schema && passed) await first.raw('drop schema ?? cascade', [schema]);
    await second?.destroy();
    await first?.destroy();
    console.log(JSON.stringify({ kind: 'machine-connection-receipt', directory, status: passed ? 'PASS' : 'FAILED', schema }));
  });

  it('sees populated, empty and newly installed domain tables on each admission', async () => {
    await first.transaction(async trx => {
      const domains = () => readMachineDomainRows(trx, {
        test_first_fence: trx('test_first_fence').where({ owner: 'alice' }),
        test_second_fence: trx('test_second_fence').where({ owner: 'alice' }),
      });
      assert.deepEqual(await domains(), new Set());
      await trx.schema.createTable('test_first_fence', table => table.string('owner'));
      await trx('test_first_fence').insert({ owner: 'bob' });
      assert.deepEqual(await domains(), new Set());
      await trx('test_first_fence').insert({ owner: 'alice' });
      assert.deepEqual(await domains(), new Set(['test_first_fence']));
      await trx.schema.createTable('test_second_fence', table => table.string('owner'));
      await trx('test_second_fence').insert({ owner: 'alice' });
      assert.deepEqual(await domains(), new Set(['test_first_fence', 'test_second_fence']));
    });
  });

  it('clears the offline reason for the owner on reconnect and distinguishes revocation', async function () {
    if (!postgres) return this.skip();
    for (const migrate of [pendingCapacity, preparedCapacity, activeCapacity]) await migrate(first);

    const computers = new KnexComputerRepository(second);
    const inspect = () => computers.findOwned(computer.id, computer.userId, true);
    const original = await one.claim(machine, randomUUID(), expiry());
    await one.disconnect(original);
    assert.equal((await inspect())?.executionUnavailableReason, 'offline');
    assert.equal((await computers.listOwned(computer.userId)).computers[0].executionAvailability, 'recovery_required');

    await two.claim(machine, randomUUID(), expiry());
    await one.disconnect(original);
    const ready = await inspect();
    assert(ready);
    assert.equal(ready.status, 'ready');
    assert.equal(Object.hasOwn(ready, 'executionUnavailableReason'), false);
    assert.equal(Object.hasOwn(ready, 'executionAvailability'), false);

    await first('workspace_execution_machines').where({ id: machine.id }).update({ status: 'revoked' });
    assert.equal((await inspect())?.executionUnavailableReason, 'revoked');
    assert.equal(await computers.findOwned(computer.id, 'another-owner', true), null);
  });

  it('makes a replacement authoritative across independent connections and never reclaims its predecessor', async () => {
    const old = await one.claim(machine, randomUUID(), expiry());
    await one.observe(machine, old, capacity);
    assert.equal((await two.findFresh(computer, 30_000))?.connectionId, old.connectionId);
    const current = await two.claim(machine, randomUUID(), expiry());
    assert.equal(current.generation, old.generation + 1);
    assert.equal(await one.findFresh(computer, 30_000), null);
    await assert.rejects(one.assertCurrent(machine, old), /unavailable/);
    await assert.rejects(one.observe(machine, old, capacity), /unavailable/);
    await assert.rejects(one.claim(machine, old.connectionId, old.expiresAt), /sealed/);
    await one.disconnect(old);
    await two.observe(machine, current, capacity);
    assert.equal((await one.findFresh(computer, 30_000))?.connectionId, current.connectionId);
    assert.equal(Number((await first('workspace_machine_connections').count({ count: '*' }).first())?.count), 2);
    await assert.rejects(removeConnections(first), /persisted machine connection fences/);
  });

  it('reconciles one claim without changing its generation or extending its credential lifetime', async () => {
    const connection = await one.claim(machine, randomUUID(), expiry());
    const same = await two.claim(machine, connection.connectionId, connection.expiresAt);
    assert.equal(same.generation, connection.generation);
    assert.equal(same.expiresAt.getTime(), connection.expiresAt.getTime());
    await assert.rejects(one.claim(machine, connection.connectionId, new Date(connection.expiresAt.getTime() + 1000)), /sealed/);
    await assert.rejects(one.claim(machine, randomUUID(), new Date(Date.now() + 301_000)), /lifetime/);
  });

  it('requires a current storage-ready observation and rejects expired, stale, disconnected or foreign readiness', async () => {
    const connection = await one.claim(machine, randomUUID(), expiry());
    assert.equal(await one.findFresh(computer, 30_000), null);
    await two.observe(machine, connection, capacity);
    assert(await one.findFresh(computer, 30_000));
    assert.equal(await one.findFresh({ ...computer, userId: 'foreign' }, 30_000), null);
    assert.equal(await one.findFresh({ ...computer, assignmentGeneration: 2 }, 30_000), null);
    await two.observe(machine, connection, { ...capacity, storageReady: false });
    assert.equal(await one.findFresh(computer, 30_000), null);
    await two.observe(machine, connection, capacity);
    await first('workspace_machine_connections').where({ connectionId: connection.connectionId }).update({ observedAt: new Date(Date.now() - 31_000) });
    assert.equal(await one.findFresh(computer, 30_000), null);
    await two.observe(machine, connection, capacity);
    await one.disconnect(connection);
    assert.equal(await two.findFresh(computer, 30_000), null);
    await assert.rejects(two.assertCurrent(machine, connection), /unavailable/);
  });

  it('refuses mutation after credential rotation, revocation, assignment change and credential expiry', async () => {
    const connection = await one.claim(machine, randomUUID(), expiry());
    await one.observe(machine, connection, capacity);
    assert(await two.findManagement(computer, 30000));
    for (const update of [{ credentialEpoch: 2 }, { status: 'revoked' }, { assignmentGeneration: 2 }]) {
      await first('workspace_execution_machines').where({ id: machine.id }).update(update);
      assert.equal(await two.findManagement(computer, 30000), null);
      await assert.rejects(two.observe(machine, connection, capacity), /unavailable/);
      await assert.rejects(two.claim(machine, randomUUID(), expiry()), /unavailable/);
      await first('workspace_execution_machines').where({ id: machine.id }).update({ credentialEpoch: 1, status: 'enrolled', assignmentGeneration: 1 });
    }
    await first('workspace_machine_connections').where({ connectionId: connection.connectionId }).update({ expiresAt: new Date(Date.now() - 1) });
    await assert.rejects(two.assertCurrent(machine, connection), /unavailable/);
    await assert.rejects(two.observe(machine, connection, capacity), /unavailable/);
  });

  it('retains a named management route with zero readiness while admission remains unavailable', async () => {
    const connection = await one.claim(machine, randomUUID(), expiry());
    await one.observe(machine, connection, { ...capacity, availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false });
    assert.equal(await two.findFresh(computer, 30000), null);
    assert.equal((await two.findManagement(computer, 30000))?.connectionId, connection.connectionId);
    await two.assertCurrent(machine, connection);
  });
  async function pendingStart() {
    const lifecycle = new KnexComputerRepository(first), operationId = randomUUID();
    const operation = await lifecycle.beginOperation({
      id: operationId, userId: computer.userId, computerId: computer.id,
      action: 'start', requestDigest: computerRequestDigest(computer.userId, computer.id, 'start')
    });
    const saved = await lifecycle.findOwned(computer.id, computer.userId);
    assert(saved);
    computer = saved;
    const connection = await one.claim(machine, randomUUID(), expiry());
    return { connection, operationId, operation, lifecycle, observe: () => two.findLegacyStartObservation(computer, connection, operationId) };
  }
  it('waits only for the original Start, owner, revision and open session, then reads its first accepted report', async () => {
    const { connection, operationId, operation, lifecycle, observe } = await pendingStart();
    assert.equal(await observe(), 'awaiting-first-observation');
    assert.equal(await two.findLegacyStartObservation(computer, connection, randomUUID()), null);
    assert.equal(await two.findLegacyStartObservation({ ...computer, userId: 'foreign' }, connection, operationId), null);
    assert.equal(await two.findLegacyStartObservation({ ...computer, revision: computer.revision + 1 }, connection, operationId), null);
    await one.observe(machine, connection, capacity);
    const ready = await observe();
    assert(ready && ready !== 'awaiting-first-observation');
    assert.equal(ready.connectionId, connection.connectionId);
    assert.deepEqual(ready.capacity, capacity);
    assert.equal((await lifecycle.finishOperation(operation, 'ready')).status, 'ready');
    assert.deepEqual(await second('workspace_computer_operations').where({ computerId: computer.id }).select('id', 'status'),
      [{ id: operationId, status: 'succeeded' }]);
    assert.equal(await second('workspace_machine_operations').first('id'), undefined);
    assert.equal(await observe(), null);
  });
  it('never adopts a heartbeat or capacity from a replacement connection, even on the same assignment and owner Start', async () => {
    const { observe } = await pendingStart();
    assert.equal(await observe(), 'awaiting-first-observation');
    const replacement = await one.claim(machine, randomUUID(), expiry());
    await one.observe(machine, replacement, capacity);
    assert.equal(await observe(), null);
  });
  it('fails closed on expiry, revoked credentials, reassignment, incomplete, old, or negative reports and closed native capacity', async () => {
    const { connection, observe } = await pendingStart();
    const session = () => first('workspace_machine_connections').where({ connectionId: connection.connectionId });
    const identity = () => first('workspace_execution_machines').where({ id: machine.id });
    for (const update of [{ status: 'revoked' }, { credentialEpoch: machine.credentialEpoch + 1 }, { assignmentGeneration: 2 }]) {
      await identity().update(update);
      assert.equal(await observe(), null);
      await identity().update({ status: 'enrolled', credentialEpoch: machine.credentialEpoch, assignmentGeneration: machine.assignmentGeneration });
    }
    await session().update({ availableCpuMillis: capacity.availableCpuMillis });
    assert.equal(await observe(), null);
    await session().update({ availableCpuMillis: null, createdAt: new Date(Date.now() - 6_000) });
    assert.equal(await observe(), null);
    await session().update({ createdAt: new Date(), expiresAt: new Date(Date.now() - 1) });
    assert.equal(await observe(), null);
    await session().update({ expiresAt: connection.expiresAt });
    await one.observe(machine, connection, { ...capacity, storageReady: false });
    assert.equal(await observe(), null);
    await one.observe(machine, connection, capacity);
    await session().update({ observedAt: new Date(Date.now() - 46_000) });
    assert.equal(await observe(), null);
    await one.observe(machine, connection, capacity);
    await first('workspace_machine_capacity_policies').insert({
      id: randomUUID(), revision: 1, computerId: computer.id, machineId: machine.id,
      userId: computer.userId, assignmentGeneration: machine.assignmentGeneration, cpuMillis: 2000, memoryBytes: 1073741824, policy: '{}',
      digest: 'a'.repeat(64), configDigest: 'b'.repeat(64), approvedSpecDigest: 'c'.repeat(64), profileId: computer.placement.profileId,
      profileRevision: computer.placement.profileRevision, registrationReference: '{}', inventoryReference: '{}', createdAt: new Date()
    });
    assert.equal(await observe(), null);
  });
  it('management lookup still refuses foreign stale expired and disconnected channels', async () => {
    const connection = await one.claim(machine, randomUUID(), expiry());
    await one.observe(machine, connection, capacity);
    assert.equal(await two.findManagement({ ...computer, userId: 'foreign' }, 30000), null);
    assert.equal(await two.findManagement({ ...computer, assignmentGeneration: 2 }, 30000), null);
    await first('workspace_machine_connections').where({ connectionId: connection.connectionId }).update({ observedAt: new Date(Date.now() - 31000) });
    assert.equal(await two.findManagement(computer, 30000), null);
    await one.observe(machine, connection, capacity);
    await first('workspace_machine_connections').where({ connectionId: connection.connectionId }).update({ expiresAt: new Date(Date.now() - 1) });
    assert.equal(await two.findManagement(computer, 30000), null);
    await assert.rejects(two.observe(machine, connection, capacity), /unavailable/);
    const replacement = await one.claim(machine, randomUUID(), expiry());
    await one.observe(machine, replacement, capacity);
    await one.disconnect(replacement);
    assert.equal(await two.findManagement(computer, 30000), null);
  });
  it('refuses malformed capacity and observation ages without manufacturing readiness', async () => {
    const connection = await one.claim(machine, randomUUID(), expiry());
    for (const invalid of [{ ...capacity, availableCpuMillis: -1 }, { ...capacity, availableMemoryBytes: NaN }]) {
      assert.throws(() => one.observe(machine, connection, invalid), /Invalid machine capacity/);
    }
    for (const age of [0, 60_001, NaN]) assert.throws(() => one.findFresh(computer, age), /Invalid machine observation age/);
    assert.equal(await one.findFresh(computer, 30_000), null);
  });

  (postgres ? it : it.skip)('serializes simultaneous PostgreSQL claims with one monotonically advancing authority', async () => {
    const claims = await Promise.all([one.claim(machine, randomUUID(), expiry()), two.claim(machine, randomUUID(), expiry())]);
    const [old, current] = claims.sort((a, b) => a.generation - b.generation);
    assert.equal(old.generation, 1);
    assert.equal(current.generation, 2);
    await assert.rejects(one.assertCurrent(machine, old), /unavailable/);
    await two.assertCurrent(machine, current);
    assert.equal(Number((await first('workspace_machine_connections').count({ count: '*' }).first())?.count), 2);
  });
});
