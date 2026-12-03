import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import createKnex, { type Knex } from 'knex';
import { capacityFixtureUrl } from './MachineCapacityClosedFixtureUrl.js';
import { operationDigest, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';
import type { ExecutionMachineIdentity } from '../../../../../src/modules/workspaces/domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../../src/modules/workspaces/domain/models/machines/MachineConnection.js';
import { KnexMachineConnectionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { KnexWorkspaceMachineOperationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexWorkspaceMachineOperationRepository.js';
import { up as initial } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as durable } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as placement } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as computers } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as machines } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import { up as operations } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import { up as connections } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000500_add_machine_connections.js';
import { up as workspacePerformance } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261124000200_workspace_performance.js';
import { up as leases } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000200_fence_machine_operations_by_workspace_lease.js';
import { up as capacity } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';
import { up as connectionMetadata } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261028000200_add_machine_connection_handovers.js';

export class MachineCapacityClosedFixture {
  readonly computerId = randomUUID(); readonly workspaceId = randomUUID(); readonly policyId = randomUUID();
  readonly lease = { workspaceId: this.workspaceId, owner: randomUUID(), generation: 1 };
  readonly schema = 'closed_capacity_' + randomUUID().replaceAll('-', '');
  readonly locks: Array<{ holderPid: number; blockedPid: number; blockers: number[] }> = [];
  readonly first: Knex; readonly second: Knex;
  machine!: ExecutionMachineIdentity; connection!: MachineConnectionFence; directory = ''; ready = false;

  constructor(url: string) {
    const connection = capacityFixtureUrl(url);
    const configuration = { client: 'pg', connection, searchPath: [this.schema], pool: { min: 0, max: 2 } };
    this.first = createKnex(configuration);
    this.second = createKnex(configuration);
  }

  async start(proofRoot: string): Promise<void> {
    assert(isAbsolute(proofRoot) && /^(E:[/\\]gq[/\\]|\/root\/gaia-machine-capacity-closed-)/.test(proofRoot), 'Exact owned proof root required');
    assert.equal((await realpath(proofRoot)).toLowerCase(), proofRoot.replaceAll('\\', '/').toLowerCase().replaceAll('/', process.platform === 'win32' ? '\\' : '/'));
    this.directory = await mkdtemp(join(proofRoot, 'closed-sql-'));
    await this.first.raw('create schema ??', [this.schema]);
    for (const migrate of [initial, durable, placement, computers, machines, operations, connections, workspacePerformance, leases, capacity,
      connectionMetadata]) await migrate(this.first);
    // The current connection owner requires its actual additive migration before its first legacy claim too.
    // Do not synthesize columns or weaken the product reader to support an obsolete fixture schema cut.
    for (const column of ['protocolVersion', 'credentialId', 'routeOwnerInstanceId', 'routeRegistrationId', 'handoverCommitId']) {
      assert(await this.first.schema.hasColumn('workspace_machine_connections', column), `Connection migration omitted ${column}`);
    }
    for (const column of ['dispatchState', 'handoverId']) {
      assert(await this.first.schema.hasColumn('workspace_machine_connection_heads', column), `Connection migration omitted ${column}`);
    }
    const createdAt = new Date();
    await this.first('workspace_computers').insert({ id: this.computerId, userId: 'closed-capacity-owner', name: 'Synthetic closed prerequisite',
      placement: JSON.stringify({ provider: 'docker', profileId: 'fixture', profileRevision: 'one' }), status: 'ready', revision: 0,
      assignmentGeneration: 1, createdAt, updatedAt: createdAt });
    this.machine = { id: randomUUID(), computerId: this.computerId, userId: 'closed-capacity-owner', assignmentGeneration: 1,
      credentialEpoch: 1, publicKey: randomUUID(), architecture: 'linux/amd64', agentVersion: 'synthetic', status: 'enrolled', createdAt };
    await this.first('workspace_execution_machines').insert(this.machine);
    await this.first('workspace_runs').insert({ id: this.workspaceId, computerId: this.computerId, userId: this.machine.userId,
      durable: true, generation: 1, status: 'starting', runnerProvider: 'docker', runnerImage: 'sha256:' + 'a'.repeat(64),
      lifecycleLeaseOwner: this.lease.owner, lifecycleLeaseExpiresAt: new Date(Date.now() + 120_000) });
    this.connection = await new KnexMachineConnectionRepository(this.first).claim(this.machine, randomUUID(), new Date(Date.now() + 120_000));
    this.ready = true;
  }

  operation(kind: 'workspace.ensure' | 'workspace.stop' = 'workspace.ensure'): MachineOperation {
    const common = { version: 1 as const, id: randomUUID(), kind, binding: { machineId: this.machine.id, computerId: this.computerId,
      userId: this.machine.userId, assignmentGeneration: 1, workspaceId: this.workspaceId, workspaceGeneration: 1 } };
    const unsigned = kind === 'workspace.ensure' ? { ...common, kind: 'workspace.ensure' as const,
      spec: { supervisorImage: 'sha256:' + 'a'.repeat(64), workloadImage: 'sha256:' + 'b'.repeat(64), gui: false, cpuMillis: 1000, memoryBytes: 536_870_912 } }
      : { ...common, kind: 'workspace.stop' as const };
    return { ...unsigned, requestDigest: operationDigest(unsigned) };
  }

  repository(database: Knex = this.first): KnexWorkspaceMachineOperationRepository { return new KnexWorkspaceMachineOperationRepository(database); }

  owner() { return { computerId: this.computerId, machineId: this.machine.id, userId: this.machine.userId, assignmentGeneration: 1 }; }

  policy(revision = 1) {
    return { ...this.owner(), id: this.policyId, revision, cpuMillis: 2000, memoryBytes: '1073741824',
      policy: JSON.stringify({ SYNTHETIC_NOT_REGISTERED: true }), digest: 'a'.repeat(64), configDigest: 'b'.repeat(64), approvedSpecDigest: 'c'.repeat(64),
      profileId: 'fixture', profileRevision: 'one', registrationReference: JSON.stringify({ synthetic: true }),
      inventoryReference: JSON.stringify({ synthetic: true }), createdAt: new Date() };
  }

  async insertPolicy(database: Knex = this.first, revision = 1): Promise<void> { await database('workspace_machine_capacity_policies').insert(this.policy(revision)); }

  async insertState(phase = 'pending'): Promise<void> {
    await this.first('workspace_machine_capacity_state').insert({ ...this.owner(), policyId: this.policyId, policyRevision: 1,
      activationGeneration: '1', phase, inventoryWatermark: 'd'.repeat(64), createdAt: new Date() });
  }

  hold(writerGeneration: number, policyRevision = 1) {
    return { ...this.owner(), id: randomUUID(), workspaceId: this.workspaceId, writerGeneration, policyId: this.policyId, policyRevision,
      ensureOperationId: randomUUID(), requestDigest: 'e'.repeat(64), specDigest: 'c'.repeat(64), cpuMillis: 1000, memoryBytes: '536870912',
      origin: 'reconciled-legacy', accounting: 'held', startPhase: 'unknown', acceptanceConnection: JSON.stringify({ synthetic: true }), createdAt: new Date() };
  }

  rawOperation(operation: MachineOperation) {
    return { id: operation.id, ...operation.binding, requestDigest: operation.requestDigest, operation: JSON.stringify(operation),
      protectedAuthority: operation.kind === 'workspace.ensure' ? 'gcm1.SYNTHETIC_NOT_DECRYPTED' : null, lifecycleLeaseOwner: this.lease.owner,
      lifecycleLeaseGeneration: 1, state: 'prepared', createdAt: new Date(), updatedAt: new Date() };
  }

  async retain(title: string, state: string): Promise<void> {
    const failures: unknown[] = [];
    try { await this.writeEvidence(title, state); } catch (error) { failures.push(error); }
    // Always close both owned pools, including evidence-write failure. Never drop a schema.
    for (const database of [this.second, this.first]) {
      try { await database.destroy(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Closed capacity fixture evidence or pool close failed');
  }

  private async writeEvidence(title: string, state: string): Promise<void> {
    if (this.ready) {
      const tables = ['workspace_machine_capacity_policies', 'workspace_machine_capacity_state', 'workspace_machine_capacity_reservations'];
      const rows: Record<string, unknown> = {};
      for (const table of tables) rows[table] = await this.first(table).select('*');
      rows.operations = await this.first('workspace_machine_operations').select('id', 'machineId', 'computerId', 'workspaceId', 'requestDigest', 'state', 'operationVersion', 'capacityReservationId');
      await writeFile(join(this.directory, 'public-sql-snapshot.json'), JSON.stringify(rows, null, 2), { flag: 'wx' });
    }
    if (this.directory) await writeFile(join(this.directory, 'receipt.json'), JSON.stringify({ title, state, schema: this.schema, locks: this.locks,
      retainedSchema: true, activeCapacityQualified: false, hostEvidenceQualified: false }, null, 2), { flag: 'wx' });
    // No DROP, even after success: evidence and all unknown outcomes remain owned/retained.
  }
}
