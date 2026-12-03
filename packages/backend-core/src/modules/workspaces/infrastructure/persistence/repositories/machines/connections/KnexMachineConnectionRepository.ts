import type { Knex } from 'knex';
import { copyMachineRouteAddress, type MachineRouteAddress } from '../../../../../../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import type { MachineHandoverSlots } from '../../../../api/machines/MachineHandoverSlots.js';
import { assertInitialMachineConnectionDomains, requireInitialMachinePostgres, initialMachineDatabaseClock } from './InitialMachineConnectionDomains.js';
import { WorkspacePerformanceSamplesSchema, IdentitySchema, MachineCapacityReportSchema, type MachineCapacityReport } from '@gaia-framework/workspace-machine-protocol';
import type { ExecutionMachineIdentity } from '../../../../../domain/models/machines/ExecutionMachineIdentity.js';
import { computerRequestDigest } from '../../../../../domain/models/HostedComputerAllocation.js';
import type { MachineConnection, MachineConnectionFence } from '../../../../../domain/models/machines/MachineConnection.js';
import { ClosedMachineCapacityReportUnavailableError } from '../../../../../domain/errors/ClosedMachineCapacityReportUnavailableError.js';
import { FIRST_CAPACITY_OBSERVATION_GRACE_MS, type ClosedMachineCapacityReportObservation, type MachineConnectionRepository } from '../../../../../domain/ports/repositories/machines/MachineConnectionRepository.js';
import { assertClosedCapacityReportBinding } from '../../../../../domain/models/machines/MachineCapacityReportBinding.js';
import { connectionKey, locked, lockCurrentMachineConnection, lockMachineConnectionOwner } from './MachineConnectionAuthority.js';

type Row = Omit<MachineConnection, 'createdAt' | 'expiresAt' | 'observedAt' | 'closedAt' | 'capacity'> & {
  createdAt: Date | string | number; expiresAt: Date | string | number;
  observedAt: Date | string | number | null; closedAt: Date | string | number | null;
  storageReady: boolean | number; availableCpuMillis: number | null; availableMemoryBytes: number | string | null;
  workspacePerformance?: unknown;
  routeOwnerInstanceId?: string | null; routeRegistrationId?: string | null; credentialId?: string | null;
};

export class KnexMachineConnectionRepository implements MachineConnectionRepository {
  constructor(private readonly knex: Knex, private readonly stagedSlots?: Pick<MachineHandoverSlots, 'assertSolePrepared'>) { }

  async proposeNativeRoute(machine: ExecutionMachineIdentity, connectionId: string): Promise<MachineConnectionFence> {
    requireInitialMachinePostgres(this.knex);
    IdentitySchema.parse(connectionId);
    const head = await this.knex('workspace_machine_connection_heads').where({ machineId: machine.id }).first('generation');
    const generation = Number(head?.generation ?? 0) + 1;
    if (!Number.isSafeInteger(generation)) throw new Error('Machine connection generation is unavailable');
    return { machineId: machine.id, connectionId, generation };
  }

  async claimNativeRoute(machine: ExecutionMachineIdentity, fence: MachineConnectionFence, expiresAt: Date,
    credentialHash: string, inputRoute: MachineRouteAddress): Promise<MachineConnection> {
    requireInitialMachinePostgres(this.knex);
    const route = copyMachineRouteAddress(inputRoute);
    if (route.connection.machineId !== fence.machineId || route.connection.connectionId !== fence.connectionId
      || route.connection.generation !== fence.generation) throw new Error('Machine sole route differs');
    if (!this.stagedSlots) throw new Error('Staged machine slots unavailable');
    this.stagedSlots.assertSolePrepared(fence, route);

    return this.knex.transaction(async transaction => {
      await lockMachineConnectionOwner(transaction, machine);
      await assertInitialMachineConnectionDomains(transaction, machine.id, machine.computerId);
      await transaction('workspace_machine_connection_heads').insert({ machineId: machine.id, generation: 0 }).onConflict('machineId').ignore();
      const head = await transaction('workspace_machine_connection_heads').where({ machineId: machine.id }).forUpdate().first();
      const sessions = await transaction('workspace_machine_connections')
        .whereIn('connectionId', [head.connectionId, fence.connectionId].filter(Boolean))
        .orderBy('connectionId').forUpdate();
      if (sessions.some(row => row.connectionId === fence.connectionId) || Number(head.generation) + 1 !== fence.generation
        || fence.machineId !== machine.id) throw new Error('Machine sole admission is sealed');
      const grant = await transaction('workspace_machine_credentials').where({
        machineId: machine.id,
        credentialEpoch: machine.credentialEpoch, tokenHash: credentialHash
      }).forUpdate().first();
      const now = await initialMachineDatabaseClock(transaction);
      if (!grant || new Date(grant.expiresAt).getTime() !== expiresAt.getTime() || expiresAt <= now
        || new Date(grant.createdAt).getTime() > now.getTime()
        || expiresAt.getTime() - new Date(grant.createdAt).getTime() > 300_000) throw new Error('Machine sole grant unavailable');
      if (head.dispatchState !== 'active' || head.handoverId != null
        || (grant.authorityPurpose != null && grant.authorityPurpose !== 'normal')) throw new Error('Initial machine admission is sealed');
      if (head.connectionId) await transaction('workspace_machine_connections').where({ connectionId: head.connectionId }).whereNull('closedAt').update({ closedAt: now });
      await transaction('workspace_machine_connections').insert({
        ...fence, protocolVersion: 3, credentialId: grant.id,
        credentialEpoch: machine.credentialEpoch, assignmentGeneration: machine.assignmentGeneration, createdAt: now, expiresAt,
        routeOwnerInstanceId: route.ownerInstanceId, routeRegistrationId: route.routeRegistrationId
      });
      this.stagedSlots!.assertSolePrepared(fence, route);
      const count = await transaction('workspace_machine_connection_heads').where({
        machineId: machine.id,
        generation: head.generation, connectionId: head.connectionId
      })
        .whereExists(transaction('workspace_machine_credentials').select('id').where({ id: grant.id }).where('expiresAt', '>', transaction.raw('clock_timestamp()')))
        .update({
          connectionId: fence.connectionId, generation: fence.generation,
          dispatchState: 'active', handoverId: null
        });
      if (count !== 1) throw new Error('Machine sole admission changed');
      return {
        ...fence, protocolVersion: 3, route, handoverCommitId: null, credentialEpoch: machine.credentialEpoch,
        assignmentGeneration: machine.assignmentGeneration, createdAt: now, expiresAt
      };
    });
  }

  claim(machine: ExecutionMachineIdentity, connectionId: string, expiresAt: Date): Promise<MachineConnection> {
    IdentitySchema.parse(connectionId);
    return this.knex.transaction(async transaction => {
      await lockMachineConnectionOwner(transaction, machine);
      if (transaction.client.config.client === 'pg') {
        await assertInitialMachineConnectionDomains(transaction, machine.id, machine.computerId, true);
        const existing = await locked(transaction('workspace_machine_connection_heads as head').join('workspace_machine_connections as session', 'session.connectionId', 'head.connectionId').where('head.machineId', machine.id)).first('session.protocolVersion');
        if (existing?.protocolVersion === 3) throw new Error('A machine with a native capacity route cannot reconnect through ordinary management');
      }
      await transaction('workspace_machine_connection_heads').insert({ machineId: machine.id, generation: 0 }).onConflict('machineId').ignore();
      const head = await locked(transaction('workspace_machine_connection_heads').where({ machineId: machine.id })).first();
      const previous: Row | undefined = await transaction('workspace_machine_connections').where({ connectionId }).first();
      if (previous) return existingClaim(previous, machine, head, expiresAt);
      const now = new Date(), generation = Number(head.generation) + 1;
      if (!Number.isSafeInteger(generation) || !Number.isFinite(expiresAt.getTime()) || expiresAt <= now
        || expiresAt.getTime() > now.getTime() + 300_000) throw new Error('Invalid machine connection lifetime');
      if (head.connectionId) await transaction('workspace_machine_connections').where({ connectionId: head.connectionId }).whereNull('closedAt').update({ closedAt: now });
      const connection: MachineConnection = {
        machineId: machine.id, connectionId, generation,
        credentialEpoch: machine.credentialEpoch, assignmentGeneration: machine.assignmentGeneration, createdAt: now, expiresAt
      };
      await transaction('workspace_machine_connections').insert(connection);
      await transaction('workspace_machine_connection_heads').where({ machineId: machine.id }).update({ connectionId, generation });
      return connection;
    });
  }

  async assertCurrent(machine: ExecutionMachineIdentity, fence: MachineConnectionFence): Promise<void> {
    await this.knex.transaction(transaction => lockCurrentMachineConnection(transaction, machine, fence));
  }

  async observe(machine: ExecutionMachineIdentity, fence: MachineConnectionFence, capacity: Parameters<MachineConnectionRepository['observe']>[2]): Promise<void> {
    await this.knex.transaction(async transaction => {
      await lockCurrentMachineConnection(transaction, machine, fence);
      const closed = await hasClosedCapacityAuthority(transaction, machine.computerId);
      const observed = closed ? { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false } : capacity;
      const now = transaction.client.config.client === 'pg' ? transaction.raw('clock_timestamp()') : new Date();
      const count = await transaction('workspace_machine_connections').where(connectionKey(fence)).whereNull('closedAt')
        .where('expiresAt', '>', now).update({ ...observed, workspacePerformance: !closed && capacity.workspacePerformance?.length ? JSON.stringify(capacity.workspacePerformance) : null, observedAt: now });
      if (count !== 1) throw new Error('Machine capacity observation is unavailable');
    });
  }

  async observeCapacityReport(machine: ExecutionMachineIdentity, fence: MachineConnectionFence, input: MachineCapacityReport): Promise<ClosedMachineCapacityReportObservation> {
    const report = MachineCapacityReportSchema.parse(input);
    assertReportAssignment(machine, report);
    return this.knex.transaction(async transaction => {
      await lockCurrentMachineConnection(transaction, machine, fence);
      const state = await locked(transaction('workspace_machine_capacity_state').where({ computerId: machine.computerId })).first();
      const policy = state ? await locked(transaction('workspace_machine_capacity_policies')
        .where({ id: state.policyId, revision: state.policyRevision })).first() : undefined;
      const matches = closedTupleMatches(() => assertClosedCapacityReportBinding(machine, report, policy, state));
      // Check the database clock after all awaited locks; a report never changes heartbeat readiness or accounting.
      const now = transaction.client.config.client === 'pg' ? transaction.raw('clock_timestamp()') : new Date();
      const count = await transaction('workspace_machine_connections').where(connectionKey(fence)).whereNull('closedAt')
        .where('expiresAt', '>', now).update(matches
          ? { closedCapacityReport: JSON.stringify(report), closedCapacityObservedAt: now }
          : { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false, observedAt: now });
      if (count !== 1) throw new Error('Closed machine capacity report is unavailable');
      return { status: matches ? 'recorded' : 'unavailable', admission: 'closed-prerequisites' } satisfies ClosedMachineCapacityReportObservation;
    });
  }

  async disconnect(fence: MachineConnectionFence): Promise<void> {
    // A stale close can only close its own historical row, never the replacement head.
    await this.knex('workspace_machine_connections').where(connectionKey(fence)).whereNull('closedAt').update({ closedAt: new Date() });
  }

  async findReadinessCandidate(computer: Parameters<MachineConnectionRepository['findFresh']>[0]): Promise<MachineConnection | null> {
    const row: Row | undefined = await currentConnection(this.knex, computer).first();
    return row ? domain(row) : null;
  }

  async findFresh(computer: Parameters<MachineConnectionRepository['findFresh']>[0], observedAfter: Date): Promise<MachineConnection | null> {
    const row = await legacyConnection(this.knex, computer).where('connection.observedAt', '>=', observedAfter)
      .where('connection.storageReady', true).first();
    return row ? domain(row) : null;
  }

  async findLegacyStartObservation(computer: Parameters<MachineConnectionRepository['findFresh']>[0], connection: MachineConnection,
    operationId: string, observedAfter: Date): Promise<MachineConnection | 'awaiting-first-observation' | null> {
    const db = this.knex, postgres = db.client.config.client === 'pg';
    // The agent collects its first heartbeat just after accepting the grant. Only a new, entirely unobserved session may wait.
    const connectedAfter = postgres ? db.raw("clock.now - (? * interval '1 millisecond')", [FIRST_CAPACITY_OBSERVATION_GRACE_MS])
      : new Date(Date.now() - FIRST_CAPACITY_OBSERVATION_GRACE_MS);
    const query = legacyConnection(db, computer).where({
      'computer.status': 'starting', 'computer.revision': computer.revision,
      'connection.machineId': connection.machineId, 'connection.connectionId': connection.connectionId,
      'connection.generation': connection.generation, 'connection.credentialEpoch': connection.credentialEpoch
    })
      .whereExists(db('workspace_computer_operations').select(db.raw('1')).where({
        id: operationId, computerId: computer.id,
        userId: computer.userId, action: 'start', status: 'pending', expectedRevision: computer.revision,
        requestDigest: computerRequestDigest(computer.userId, computer.id, 'start')
      }))
      .where(builder => builder.where(fresh => fresh.where('connection.observedAt', '>=', observedAfter).where('connection.storageReady', true))
        .orWhere(initial => initial.where('connection.createdAt', '>=', connectedAfter).where('connection.storageReady', false)
          .whereNull('connection.observedAt').whereNull('connection.availableCpuMillis').whereNull('connection.availableMemoryBytes')
          .whereNull('connection.closedCapacityObservedAt').whereNull('connection.closedCapacityReport').whereNull('connection.workspacePerformance')));
    if (postgres) query.where('head.dispatchState', 'active').whereNull('head.handoverId');
    const row = await query.first();
    if (!row) return null;

    return row.observedAt == null ? 'awaiting-first-observation' : domain(row);
  }

  async findManagement(computer: Parameters<MachineConnectionRepository['findManagement']>[0], observedAfter: Date): Promise<MachineConnection | null> {
    const row: Row | undefined = await currentConnection(this.knex, computer)
      .where(builder => builder.where('connection.observedAt', '>=', observedAfter)
        .orWhere('connection.closedCapacityObservedAt', '>=', observedAfter)).first();
    return row ? domain(row) : null;
  }
}

const capacityAuthorityTables = ['workspace_machine_capacity_state', 'workspace_machine_capacity_policies', 'workspace_machine_capacity_reservations'] as const;
function legacyConnection(db: Knex, computer: Parameters<MachineConnectionRepository['findFresh']>[0]) {
  const query = currentConnection(db, computer);
  for (const table of capacityAuthorityTables) {
    const authority = db(table).select(db.raw('1')).where('computerId', db.ref('computer.id'));
    if (table === 'workspace_machine_capacity_reservations') authority.where({ accounting: 'held' });
    query.whereNotExists(authority);
  }
  return query;
}

async function hasClosedCapacityAuthority(transaction: Knex.Transaction, computerId: string): Promise<boolean> {
  for (const table of capacityAuthorityTables) {
    const query = transaction(table).where({ computerId });
    if (table === 'workspace_machine_capacity_reservations') query.where({ accounting: 'held' });
    if (await query.first('computerId')) return true;
  }
  return false;
}

/** Both named lookups retain the same current owner, assignment, head, epoch and unexpired open connection. */
function currentConnection(database: Knex, computer: Parameters<MachineConnectionRepository['findFresh']>[0]) {
  const postgres = database.client.config.client === 'pg';
  const query = database.queryBuilder<Row, Row[]>().from('workspace_machine_connections as connection');
  if (postgres) query.with('connection_clock', database.raw('SELECT clock_timestamp() AS now'))
    .crossJoin(database.raw('?? as ??', ['connection_clock', 'clock']))
    .leftJoin('workspace_machine_credentials as grant', 'grant.id', 'connection.credentialId');
  query
    .join('workspace_machine_connection_heads as head', 'head.connectionId', 'connection.connectionId')
    .join('workspace_execution_machines as machine', 'machine.id', 'connection.machineId')
    .join('workspace_computers as computer', 'computer.id', 'machine.computerId')
    .where({
      'computer.id': computer.id, 'computer.userId': computer.userId, 'computer.assignmentGeneration': computer.assignmentGeneration,
      'machine.userId': computer.userId, 'machine.assignmentGeneration': computer.assignmentGeneration, 'machine.status': 'enrolled',
      'connection.assignmentGeneration': computer.assignmentGeneration
    })
    .whereNot('computer.status', 'deleted').whereNull('connection.closedAt')
    .where('connection.credentialEpoch', database.ref('machine.credentialEpoch'))
    .where('head.machineId', database.ref('connection.machineId')).where('head.generation', database.ref('connection.generation'))
    .where('connection.expiresAt', '>', postgres ? database.ref('clock.now') : new Date()).select('connection.*');
  if (postgres) query.where(builder => builder.where('connection.protocolVersion', 1).orWhere(v3 => v3.where('connection.protocolVersion', 3)
    .where('grant.machineId', database.ref('machine.id')).where('grant.credentialEpoch', database.ref('machine.credentialEpoch'))
    .where('grant.expiresAt', database.ref('connection.expiresAt')).where('grant.createdAt', '<=', database.ref('clock.now'))
    .where('grant.expiresAt', '>', database.ref('clock.now'))));

  return query;
}

function assertReportAssignment(machine: ExecutionMachineIdentity, report: MachineCapacityReport): void {
  const assignment = report.assignment;
  if (assignment.machineId !== machine.id || assignment.computerId !== machine.computerId || assignment.userId !== machine.userId
    || assignment.assignmentGeneration !== machine.assignmentGeneration) throw new Error('Machine capacity report assignment is unavailable');
}

function closedTupleMatches(check: () => void): boolean {
  try {
    check();
    return true;
  }
  catch (error) {
    if (error instanceof ClosedMachineCapacityReportUnavailableError) return false;
    throw error;
  }
}

function existingClaim(row: Row, machine: ExecutionMachineIdentity, head: { connectionId: string; generation: number | string }, expiresAt: Date): MachineConnection {
  if (row.machineId !== machine.id || row.connectionId !== head.connectionId || Number(row.generation) !== Number(head.generation)
    || row.credentialEpoch !== machine.credentialEpoch || row.closedAt || new Date(row.expiresAt).getTime() !== expiresAt.getTime()
    || expiresAt.getTime() <= Date.now()) throw new Error('Machine connection claim is sealed');
  return domain(row);
}

function domain(row: Row): MachineConnection {
  return {
    machineId: row.machineId, connectionId: row.connectionId, generation: Number(row.generation),
    ...(row.protocolVersion === 3 ? {
      protocolVersion: 3 as const, handoverCommitId: row.handoverCommitId ?? null,
      route: copyMachineRouteAddress({
        connection: { machineId: row.machineId, connectionId: row.connectionId, generation: Number(row.generation) },
        ownerInstanceId: row.routeOwnerInstanceId, routeRegistrationId: row.routeRegistrationId
      })
    } : {}),
    credentialEpoch: row.credentialEpoch, assignmentGeneration: row.assignmentGeneration,
    createdAt: new Date(row.createdAt), expiresAt: new Date(row.expiresAt),
    ...(row.closedAt ? { closedAt: new Date(row.closedAt) } : {}),
    ...(row.observedAt ? {
      observedAt: new Date(row.observedAt), capacity: {
        storageReady: Boolean(row.storageReady),
        ...(row.workspacePerformance ? { workspacePerformance: WorkspacePerformanceSamplesSchema.parse(typeof row.workspacePerformance === 'string' ? JSON.parse(row.workspacePerformance) : row.workspacePerformance) } : {}),
        availableCpuMillis: Number(row.availableCpuMillis), availableMemoryBytes: Number(row.availableMemoryBytes)
      }
    } : {})
  };
}
