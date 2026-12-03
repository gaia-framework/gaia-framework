import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Knex } from 'knex';
import {
  OriginalCapacityNativeBirthSchema, OriginalNativeCapacityReadySchema, OriginalNativeCapacityActiveSchema,
  OriginalNativeCapacityRetirementSchema, activeCapacityNativeBoundaryDigest, activeCapacityValueDigest,
  type CapacityChallengeHeader, type CommittedCapacityActivation, type ActiveCapacityRetirementOperation,
  type WorkspaceConnectionAuthority
} from '@gaia-framework/workspace-machine-protocol';
import { MachineCapacityClosedFixture } from '../support/MachineCapacityClosedFixture.js';
import { WorkspaceCapacityFullError } from '../../../../../src/shared/domain/errors/WorkspaceCapacityFullError.js';
import { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { KnexMachineIdentityRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexMachineIdentityRepository.js';
import { KnexMachineCapacityRegistrationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { KnexMachineCapacityActivationRepository, requireCurrentActiveMachineCapacity } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityActivationRepository.js';
import { KnexPendingMachineCapacityIntentRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexPendingMachineCapacityIntentRepository.js';
import { WorkspaceNativeRetirementPendingError } from '../../../../../src/modules/workspaces/domain/errors/WorkspaceNativeRetirementPendingError.js';
import { KnexWorkspaceMachineOperationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexWorkspaceMachineOperationRepository.js';
import { AesWorkspaceMachineAuthorityProtector } from '../../../../../src/modules/workspaces/infrastructure/security/machines/AesWorkspaceMachineAuthorityProtector.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import { up as pending } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';
import { up as closedReports } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000200_add_closed_machine_capacity_reports.js';
import { up as prepared, PREPARED_CAPACITY_ASSERT_INTENT_SQL } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261027000100_add_prepared_capacity_final_intents.js';
import { up as active, down, ACTIVE_CAPACITY_ASSERT_OPERATION_SQL } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261101000100_add_active_machine_capacity_generations.js';

import { up as repairLeaseComparisons } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261102000300_compare_machine_lifecycle_lease_owners.js';

const generations = 'workspace_machine_capacity_active_generations';
const reservations = 'workspace_machine_capacity_reservations';
const operations = 'workspace_machine_operations';

async function assertLeaseColumnTypes(db: Knex): Promise<void> {
  const result = await db.raw(`SELECT c.relname AS relation, format_type(a.atttypid,a.atttypmod) AS type
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relname IN ('workspace_runs','workspace_machine_operations')
      AND a.attname='lifecycleLeaseOwner' AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname`);
  assert.deepEqual(result.rows, [
    { relation: 'workspace_machine_operations', type: 'uuid' },
    { relation: 'workspace_runs', type: 'character varying(255)' },
  ]);
}

async function originalLeaseGuardCatalog(db: Knex) {
  const result = await db.raw(`SELECT p.oid::text AS oid,p.proname,p.proowner::text AS owner,
    p.proacl::text AS acl,p.proconfig,pg_get_function_identity_arguments(p.oid) AS arguments,
    p.prorettype::regtype::text AS returns,p.prosecdef AS security_definer
    FROM pg_catalog.pg_proc p WHERE p.pronamespace=current_schema()::regnamespace
      AND p.proname IN ('workspace_machine_capacity_assert_prepared_intent','workspace_machine_active_capacity_assert_operation')
    ORDER BY p.proname`);
  assert.equal(result.rows.length, 2);
  return result.rows;
}

async function originalLeaseFixtureRows(db: Knex) {
  const rows: Record<string, string[]> = {};
  for (const table of ['workspace_runs', 'workspace_computers', 'workspace_execution_machines',
    'workspace_machine_credentials', 'workspace_machine_connections', 'workspace_machine_connection_heads',
    'workspace_machine_capacity_registrations', 'workspace_machine_capacity_policies', 'workspace_machine_capacity_state',
    reservations, operations, 'workspace_machine_capacity_active_challenges', generations]) {
    rows[table] = (await db(table).select('*')).map(row => JSON.stringify(row)).sort();
  }
  return rows;
}

async function installHistoricalLeaseAssertion(db: Knex, phase: 'prepared' | 'active'): Promise<void> {
  const sql = phase === 'prepared' ? PREPARED_CAPACITY_ASSERT_INTENT_SQL : ACTIVE_CAPACITY_ASSERT_OPERATION_SQL;
  const comparison = 'ws."lifecycleLeaseOwner" IS DISTINCT FROM op."lifecycleLeaseOwner"::text';
  assert.equal(sql.split(comparison).length, 2);
  assert(sql.startsWith('CREATE FUNCTION workspace_machine_'));
  // Only in this owned regression schema: restore the exact historical one-expression defect.
  await db.raw(sql.replace(comparison, 'ws."lifecycleLeaseOwner" IS DISTINCT FROM op."lifecycleLeaseOwner"')
    .replace('CREATE FUNCTION ', 'CREATE OR REPLACE FUNCTION '));
}

async function assertPreparedLeaseRow(db: Knex, row: Record<string, unknown>): Promise<void> {
  await db.raw('SELECT workspace_machine_capacity_assert_prepared_intent(jsonb_populate_record(NULL::workspace_machine_operations, ?::jsonb))',
    [JSON.stringify(row)]);
}

async function assertActiveLeaseRow(db: Knex, row: Record<string, unknown>): Promise<void> {
  await db.raw('SELECT workspace_machine_active_capacity_assert_operation(jsonb_populate_record(NULL::workspace_machine_operations, ?::jsonb), NULL)',
    [JSON.stringify(row)]);
}

/** These are deliberately synthetic native messages exercising the SQL owner only. No native loan is minted. */
function ready(header: CapacityChallengeHeader) {
  const birth = OriginalCapacityNativeBirthSchema.parse({
    version: 1, profile: 'gaia-original-native-capacity-birth-v1',
    policySha256: 'a'.repeat(64), configurationSha256: 'b'.repeat(64), configDigest: header.policy.configDigest,
    installationId: 'synthetic-sql-fixture', bootId: randomUUID(), service: { invocationId: 'c'.repeat(32), pid: 100, startTicks: '123' },
    cgroup: {
      path: '/gaiaworkloads.slice', dev: '1', ino: '2', cpuMax: ['200000', '100000'], memoryMax: '1073741824',
      memorySwapMax: '0', pidsMax: '4096', ancestorEffectiveLimitsSha256: 'd'.repeat(64)
    },
    daemon: {
      unit: 'docker.service', pid: 101, startTicks: '124', invocationId: 'e'.repeat(32), dockerId: 'synthetic-daemon',
      endpointDev: '1', endpointIno: '3', configurationSha256: 'f'.repeat(64)
    }
  });
  return OriginalNativeCapacityReadySchema.parse({
    version: 1, profile: 'gaia-original-native-capacity-ready-v1',
    activationId: header.activationId, challenge: header.challenge, heldSetRevision: header.heldSetRevision,
    heldSetSha256: header.heldSetSha256, nativeBoundaryDigest: activeCapacityNativeBoundaryDigest(birth),
    completeWriterInventorySha256: '1'.repeat(64), protectedSourceSha256: '2'.repeat(64), originalNativeBirth: birth,
    originalDurableArmSha256: '3'.repeat(64)
  });
}

function acknowledgement(commit: CommittedCapacityActivation) {
  return OriginalNativeCapacityActiveSchema.parse({
    version: 1, profile: 'gaia-original-native-capacity-active-v1',
    reference: commit.reference, committedActivationSha256: activeCapacityValueDigest(commit),
    nativeBoundaryDigest: commit.reference.nativeBoundaryDigest, originalDurableActiveSha256: '4'.repeat(64)
  });
}

function retirement(operation: ActiveCapacityRetirementOperation) {
  return OriginalNativeCapacityRetirementSchema.parse({
    version: 1, profile: 'gaia-original-active-capacity-retirement-v1',
    operationId: operation.id, requestDigest: operation.requestDigest, reference: operation.activation, binding: operation.binding,
    fenceThroughGeneration: operation.fenceThroughGeneration, targets: operation.retirements,
    admissionReceiptSha256: '5'.repeat(64), resourceReceiptSha256: '6'.repeat(64), cgroupEmptyScopes: [],
    acceptedLifetimesSettledSha256: '7'.repeat(64)
  });
}

async function approve(f: MachineCapacityClosedFixture) {
  const operation = f.operation();
  assert(operation.kind === 'workspace.ensure');
  const profiles = new WorkspaceExecutionProfileRegistry([{
    id: 'fixture', revision: 'one', provider: 'docker', enabled: true,
    machine: { architecture: 'linux/amd64', ...operation.spec }, capabilities: {
      gui: false, durableStorage: true,
      symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine'
    }
  }], 'fixture');
  await new MachineCapacityRegistrationService(new KnexComputerRepository(f.first), profiles,
    new KnexMachineCapacityRegistrationRepository(f.first)).approvePending(f.machine.userId, {
      policyId: f.policyId,
      computerId: f.computerId, machineId: f.machine.id, assignmentGeneration: 1, expectedComputerRevision: 0,
      configDigest: 'b'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 1073741824 }
    });
}

async function stagedConnection(f: MachineCapacityClosedFixture) {
  const hash = randomBytes(32).toString('hex'), now = new Date(), expiresAt = new Date(Date.now() + 120000);
  assert.equal(await new KnexMachineIdentityRepository(f.first).issueCredential({
    machineId: f.machine.id,
    epoch: f.machine.credentialEpoch, hash, now, expiresAt
  }), true);
  const credential = await f.first('workspace_machine_credentials').where({ tokenHash: hash }).first('id');
  assert(credential);
  await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({
    protocolVersion: 3, credentialId: credential.id, routeOwnerInstanceId: 'synthetic-sql-api', routeRegistrationId: randomUUID(), expiresAt
  });
}

function draft(f: MachineCapacityClosedFixture) {
  const operation = f.operation();
  assert(operation.kind === 'workspace.ensure');
  const authority: WorkspaceConnectionAuthority = {
    workspaceId: f.workspaceId, generation: 1,
    token: 'SYNTHETIC_SQL_ACCESS'.repeat(2), refreshToken: 'SYNTHETIC_SQL_REFRESH'.repeat(2),
    expiresAt: new Date(Date.now() + 120000).toISOString(), httpUrl: 'https://callback.example', websocketUrl: 'wss://callback.example/runner'
  };
  return {
    operationId: randomUUID(), computerId: f.computerId, workspaceId: f.workspaceId, userId: f.machine.userId,
    workspaceGeneration: 1, profileId: 'fixture', profileRevision: 'one', spec: operation.spec, lease: f.lease, authority
  };
}

function intentOwner(f: MachineCapacityClosedFixture, database: Knex = f.first) {
  const protector = new AesWorkspaceMachineAuthorityProtector(Buffer.alloc(32, 42));
  return new KnexPendingMachineCapacityIntentRepository(database, protector, protector);
}

async function publish(f: MachineCapacityClosedFixture) {
  const owner = new KnexMachineCapacityActivationRepository(f.first), packet = await owner.beginActiveReconciliation(f.machine, f.connection);
  const commit = await owner.commitActiveReconciliation(f.machine, f.connection, ready(packet.header));
  await owner.publishNativeActive(f.machine, f.connection, acknowledgement(commit));
  return { owner, packet, commit };
}

describe('PostgreSQL active-generation SQL component (synthetic native messages; not native admission qualification)', () => {
  let fixture: MachineCapacityClosedFixture | undefined;
  beforeEach(async function() {
    this.timeout(30000);
    if (process.env.GAIA_RUN_MACHINE_ACTIVE_CAPACITY_PG !== 'true') {
      this.skip();
      return;
    }
    const url = process.env.GAIA_MACHINE_ACTIVE_CAPACITY_POSTGRES_URL, root = process.env.GAIA_MACHINE_ACTIVE_CAPACITY_PROOF_ROOT;
    assert(url && root, 'Explicit separate owned PostgreSQL URL and proof root required');
    const f = new MachineCapacityClosedFixture(url);
    fixture = f;
    await f.start(root);
    for (const migrate of [closedReports, pending, prepared, active]) await migrate(f.first);
    await approve(f);
    await stagedConnection(f);
  });
  afterEach(async function() {
    const f = fixture;
    fixture = undefined;
    if (!f) return;
    try {
      if (await f.first.schema.hasTable(generations)) await writeFile(join(f.directory, 'active-sql-component-snapshot.json'), JSON.stringify({
        generations: await f.first(generations).select('*'), held: await f.first(reservations).select('*'),
        operations: await f.first(operations).select('id', 'operationVersion', 'requestDigest', 'state', 'capacityReservationId'),
        nativeAuthorityQualified: false, sourceComponentOnly: true
      }, null, 2), { flag: 'wx' });
    } finally { await f.retain(this.currentTest?.fullTitle() ?? 'active SQL component', this.currentTest?.state ?? 'unknown'); }
  });
  function current() {
    assert(fixture);
    return fixture;
  }

  it('committed SQL stays closed until the exact native active ACK is durably published; duplicate ACK is idempotent', async () => {
    const f = current(), owner = new KnexMachineCapacityActivationRepository(f.first);
    const packet = await owner.beginActiveReconciliation(f.machine, f.connection), original = ready(packet.header);
    const commit = await owner.commitActiveReconciliation(f.machine, f.connection, original);
    assert.equal((await f.first(generations).first()).state, 'committed');
    await assert.rejects(f.first.transaction(trx => requireCurrentActiveMachineCapacity(trx, f.machine, f.connection)));
    await assert.rejects(intentOwner(f).prepareActiveEnsure(draft(f)));
    assert.equal(await f.first(reservations).first(), undefined);
    assert.deepEqual(await owner.commitActiveReconciliation(f.machine, f.connection, original), commit);
    const ack = acknowledgement(commit);
    await owner.publishNativeActive(f.machine, f.connection, ack);
    await owner.publishNativeActive(f.machine, f.connection, ack);
    assert.equal((await f.first(generations).select('activationId')).length, 1);
    assert.equal((await f.first(generations).first()).state, 'active');
    assert.deepEqual((await f.first.transaction(trx => requireCurrentActiveMachineCapacity(trx, f.machine, f.connection))).reference, commit.reference);
  });
  it('projects ACTIVE only from the complete native publication and exact current issued route', async () => {
    const f = current(), owner = new KnexMachineCapacityActivationRepository(f.first);
    const reader = new KnexMachineCapacityRegistrationRepository(f.second);
    const computers = new KnexComputerRepository(f.second);
    const computer = () => computers.findOwned(f.computerId, f.machine.userId, true);
    const packet = await owner.beginActiveReconciliation(f.machine, f.connection);
    const commit = await owner.commitActiveReconciliation(f.machine, f.connection, ready(packet.header));
    const committed = await reader.inspectOwnedStatus(f.computerId, f.machine.userId);
    assert(committed);
    assert.equal(committed.status, 'reconciliation-required');
    assert.equal(committed.activationGeneration, null);
    assert.equal((await computer())?.executionAvailability, 'recovery_required');
    await owner.publishNativeActive(f.machine, f.connection, acknowledgement(commit));
    const active = await reader.inspectOwnedStatus(f.computerId, f.machine.userId);
    assert(active);
    assert.equal(active.status, 'active');
    assert.equal(active.activationGeneration, commit.reference.activationGeneration);
    assert.equal(JSON.stringify(active).includes('originalDurableActiveSha256'), false);
    assert.equal(Object.hasOwn((await computer())!, 'executionAvailability'), false);
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId })
      .update({ routeOwnerInstanceId: 'different-original-route-owner' });
    const changed = await reader.inspectOwnedStatus(f.computerId, f.machine.userId);
    assert(changed);
    assert.equal(changed.status, 'reconciliation-required');
    assert.equal(changed.activationGeneration, null);
    const displayed = await computer();
    assert.equal(displayed?.status, 'ready');
    assert.equal(displayed?.executionAvailability, 'recovery_required');
    assert.equal(displayed?.executionUnavailableReason, 'recovery_required');
    assert.deepEqual((await computers.listOwned(f.machine.userId)).computers, [displayed]);
    assert.equal(await computers.findOwned(f.computerId, 'different-owner', true), null);
    assert.equal((await f.first(generations).first()).state, 'active', 'Inspection does not rewrite retained publication');
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId })
      .update({ routeOwnerInstanceId: 'synthetic-sql-api' });
    await f.first(generations).where({ computerId: f.computerId }).update({ state: 'sealed' });
    assert.equal((await computer())?.executionAvailability, 'recovery_required');
    assert.equal((await f.first(generations).first()).state, 'sealed');
  });
  it('refuses an unsafe SQL head generation before charging or journaling native ensure', async () => {
    const f = current();
    await publish(f);
    await f.first('workspace_machine_connection_heads').where({ machineId: f.machine.id }).update({ generation: '9007199254740992' });
    await assert.rejects(intentOwner(f).prepareActiveEnsure(draft(f)), {
      message: 'Current capacity connection generation is not positive and safe',
    });
    assert.equal(await f.first(reservations).first(), undefined);
    assert.equal(await f.first(operations).first(), undefined);
  });
  it('refuses unsupported authority history without adopting it or refunding an existing native writer', async () => {
    const f = current();
    await publish(f);
    await intentOwner(f).prepareActiveEnsure(draft(f));
    await f.first.schema.createTable('workspace_machine_native_policy_transitions', table => {
      table.uuid('id').primary();
      table.uuid('computerId').notNullable();
    });
    await f.first('workspace_machine_native_policy_transitions').insert({ id: randomUUID(), computerId: f.computerId });
    const before = await f.first(reservations).select('*');
    await assert.rejects(new KnexMachineCapacityActivationRepository(f.first).beginActiveReconciliation(f.machine, f.connection), /cannot adopt/);
    await assert.rejects(intentOwner(f, f.second).prepareActiveEnsure(draft(f)), /cannot adopt/);
    assert.deepEqual(await f.first(reservations).select('*'), before);
  });
  it('refuses publication after the same original SQL route expires, retaining the committed unknown generation', async () => {
    const f = current(), owner = new KnexMachineCapacityActivationRepository(f.first);
    const packet = await owner.beginActiveReconciliation(f.machine, f.connection);
    const commit = await owner.commitActiveReconciliation(f.machine, f.connection, ready(packet.header));
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ expiresAt: new Date(0) });
    await assert.rejects(owner.publishNativeActive(f.machine, f.connection, acknowledgement(commit)));
    const row = await f.first(generations).first();
    assert.equal(row.state, 'committed');
    assert.equal(row.publicationId, null);
    assert.equal(row.nativeActiveReceipt, null);
    assert.equal(row.nativeActiveSha256, null);
  });
  it('wrong nonce, held root and ACK commit digest cannot publish an active route', async () => {
    const f = current(), owner = new KnexMachineCapacityActivationRepository(f.first);
    const packet = await owner.beginActiveReconciliation(f.machine, f.connection), original = ready(packet.header);
    await assert.rejects(owner.commitActiveReconciliation(f.machine, f.connection, { ...original, challenge: '0'.repeat(64) }));
    await assert.rejects(owner.commitActiveReconciliation(f.machine, f.connection, { ...original, heldSetSha256: '0'.repeat(64) }));
    const commit = await owner.commitActiveReconciliation(f.machine, f.connection, original);
    await assert.rejects(owner.publishNativeActive(f.machine, f.connection, { ...acknowledgement(commit), committedActivationSha256: '0'.repeat(64) }));
    assert.equal((await f.first(generations).first()).state, 'committed');
  });
  it('physical SQL expiry and legacy protocol rows refuse before active generation publication', async () => {
    const f = current(), owner = new KnexMachineCapacityActivationRepository(f.first);
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ protocolVersion: 1 });
    await assert.rejects(owner.beginActiveReconciliation(f.machine, f.connection));
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ protocolVersion: 3, expiresAt: new Date(Date.now() - 1000) });
    await assert.rejects(owner.beginActiveReconciliation(f.machine, f.connection));
    assert.equal(await f.first(generations).first(), undefined);
  });
  it('an original unknown held writer remains in the complete challenge and remains charged after rejection', async () => {
    const f = current(), hold = f.hold(1);
    await f.first(reservations).insert(hold);
    const { packet } = await publish(f);
    assert.equal(packet.header.rowCount, 1);
    assert.equal(packet.pages[0].rows[0].reservationId, hold.id);
    assert.equal(packet.pages[0].rows[0].startPhase, 'unknown');
    await assert.rejects(intentOwner(f).prepareActiveEnsure(draft(f)));
    assert.equal((await f.first(reservations).where({ id: hold.id }).first()).accounting, 'held');
  });
  it('one atomic acceptance journals final gcm3 ciphertext and a single original hold; redelivery does not reaccept', async () => {
    const f = current();
    await publish(f);
    const request = draft(f), owner = intentOwner(f);
    const one = await owner.prepareActiveEnsure(request), duplicate = await intentOwner(f, f.second).prepareActiveEnsure(request);
    assert.deepEqual(duplicate.operation, one.operation);
    assert.equal(one.operation.version, 3);
    const row = await f.first(operations).where({ id: one.operation.id }).first();
    assert.match(row.protectedAuthority, /^gcm3\./);
    assert.equal((await f.first(reservations).select('id')).length, 1);
    assert.equal((await f.first(operations).select('id')).length, 1);
    await assert.rejects(f.repository().findForDispatch(one.operation.id, f.machine.id));
  });
  it('simultaneous different workspaces serialize the Computer-wide TOTAL instead of spending the same remaining capacity twice', async () => {
    const f = current();
    await f.first(reservations).insert(f.hold(1));
    await publish(f);
    const base = await f.first('workspace_runs').where({ id: f.workspaceId }).first();
    assert(base);
    const requests = [draft(f), draft(f)].map(request => {
      const workspaceId = randomUUID(), owner = randomUUID();
      return { ...request, workspaceId, lease: { workspaceId, owner, generation: 1 }, authority: { ...request.authority, workspaceId } };
    });
    for (const request of requests) await f.first('workspace_runs').insert({ ...base, id: request.workspaceId, lifecycleLeaseOwner: request.lease.owner });
    const settled = await Promise.allSettled([intentOwner(f).prepareActiveEnsure(requests[0]), intentOwner(f, f.second).prepareActiveEnsure(requests[1])]);
    assert.equal(settled.filter(value => value.status === 'fulfilled').length, 1);
    const refused = settled.filter(value => value.status === 'rejected');
    assert.equal(refused.length, 1);
    assert(refused[0].reason instanceof WorkspaceCapacityFullError);
    assert.equal((await f.first(reservations).where({ accounting: 'held' }).select('id')).length, 2);
    const sum = await f.first(reservations).where({ accounting: 'held' }).sum({ cpu: 'cpuMillis', memory: 'memoryBytes' }).first();
    assert(sum);
    assert.equal(String(sum.cpu), '2000');
    assert.equal(String(sum.memory), '1073741824');
  });
  it('unknown active ensure is a sealed durable result and never refunds its writer hold', async () => {
    const f = current();
    await publish(f);
    const accepted = await intentOwner(f).prepareActiveEnsure(draft(f));
    const owner = new KnexWorkspaceMachineOperationRepository(f.first);
    const observed = { operationId: accepted.operation.id, requestDigest: accepted.operation.requestDigest, state: 'outcome_unknown' as const, code: 'internal_error' as const };
    await owner.observeActive(f.machine, observed, f.connection);
    await owner.observeActive(f.machine, observed, f.connection);
    assert.equal((await f.first(reservations).first()).accounting, 'held');
    await assert.rejects(owner.observeActive(f.machine, { ...observed, state: 'running', code: 'ok' }, f.connection));
  });
  it('only the exact original terminal retirement set releases holds once in the same SQL transaction', async () => {
    const f = current();
    await publish(f);
    await intentOwner(f).prepareActiveEnsure(draft(f));
    const stop = await intentOwner(f).prepareActiveRetirement({
      operationId: randomUUID(), computerId: f.computerId,
      workspaceId: f.workspaceId, userId: f.machine.userId, workspaceGeneration: 1, lease: f.lease,
      kind: 'workspace.stop', fenceThroughGeneration: 1
    });
    assert(stop.operation.kind !== 'workspace.ensure');
    const owner = new KnexWorkspaceMachineOperationRepository(f.first), proof = retirement(stop.operation);
    const observation = { operationId: stop.operation.id, requestDigest: stop.operation.requestDigest, state: 'stopped' as const, code: 'ok' as const, retirement: proof };
    await assert.rejects(owner.observeActive(f.machine, { ...observation, retirement: { ...proof, targets: [] } }, f.connection));
    assert.equal((await f.first(reservations).first()).accounting, 'held');
    await owner.observeActive(f.machine, observation, f.connection);
    await owner.observeActive(f.machine, observation, f.connection);
    const hold = await f.first(reservations).first();
    assert.equal(hold.accounting, 'released');
    assert.equal(hold.retirementOperationId, stop.operation.id);
    await assert.rejects(down(f.first), /active capacity history/);
  });
  it('does not grow or redispatch covered prepared, accepted or unknown native stops under a new maintenance lease', async () => {
    const f = current();
    await publish(f);
    await intentOwner(f).prepareActiveEnsure(draft(f));
    const initial = {
      operationId: randomUUID(), computerId: f.computerId, workspaceId: f.workspaceId,
      userId: f.machine.userId, workspaceGeneration: 1, lease: f.lease, kind: 'workspace.stop' as const, fenceThroughGeneration: 1
    };
    const stop = await intentOwner(f).prepareActiveRetirement(initial);
    assert.equal((await intentOwner(f).prepareActiveRetirement(initial)).operation.id, stop.operation.id, 'Exact original in-flight caller remains idempotent');
    const pending = (error: unknown) => error instanceof WorkspaceNativeRetirementPendingError
      && error.operationId === stop.operation.id && error.requestDigest === stop.operation.requestDigest;
    await assert.rejects(intentOwner(f, f.second).prepareActiveRetirement({ ...initial, operationId: randomUUID() }), pending);
    const observations = new KnexWorkspaceMachineOperationRepository(f.first);
    await observations.observeActive(f.machine, { operationId: stop.operation.id, requestDigest: stop.operation.requestDigest, state: 'accepted' }, f.connection);
    await assert.rejects(intentOwner(f, f.second).prepareActiveRetirement({ ...initial, operationId: randomUUID() }), pending);
    await observations.observeActive(f.machine, {
      operationId: stop.operation.id, requestDigest: stop.operation.requestDigest,
      state: 'outcome_unknown', code: 'internal_error'
    }, f.connection);
    const newLease = { ...f.lease, owner: randomUUID() };
    await f.first('workspace_runs').where({ id: f.workspaceId }).update({
      lifecycleLeaseOwner: newLease.owner,
      lifecycleLeaseExpiresAt: new Date(Date.now() + 120000)
    });
    for (const operationId of [randomUUID(), initial.operationId]) {
      await assert.rejects(intentOwner(f, f.second).prepareActiveRetirement({ ...initial, operationId, lease: newLease }), pending);
    }
    const original = await f.first(operations).where({ id: stop.operation.id }).first('state', 'lifecycleLeaseOwner', 'lifecycleLeaseGeneration', 'operation');
    assert.equal(original.state, 'outcome_unknown');
    assert.equal(original.lifecycleLeaseOwner, f.lease.owner);
    assert.equal(Number(original.lifecycleLeaseGeneration), 1);
    assert.equal((await f.first(operations).where({ operationVersion: 3 }).select('id')).length, 2);
    assert.equal((await f.first(reservations).first()).accounting, 'held');
  });
  it('serializes same-scope native retirement from both backends before accepting a second physical stop intent', async () => {
    const f = current();
    await publish(f);
    await intentOwner(f).prepareActiveEnsure(draft(f));
    const request = {
      computerId: f.computerId, workspaceId: f.workspaceId, userId: f.machine.userId,
      workspaceGeneration: 1, lease: f.lease, kind: 'workspace.stop' as const, fenceThroughGeneration: 1
    };
    const results = await Promise.allSettled([
      intentOwner(f).prepareActiveRetirement({ ...request, operationId: randomUUID() }),
      intentOwner(f, f.second).prepareActiveRetirement({ ...request, operationId: randomUUID() }),
    ]);
    assert.equal(results.filter(value => value.status === 'fulfilled').length, 1);
    const refused = results.find(value => value.status === 'rejected');
    assert(refused?.status === 'rejected');
    assert(refused.reason instanceof WorkspaceNativeRetirementPendingError);
    assert.equal((await f.first(operations).where({ operationVersion: 3 }).select('id')).length, 2);
    assert.equal((await f.first(reservations).first()).accounting, 'held');
  });
  it('keeps distinct authorized deletion and wider-generation retirement available without declaring an earlier unknown stop complete', async () => {
    const f = current();
    await publish(f);
    await intentOwner(f).prepareActiveEnsure(draft(f));
    const initial = {
      operationId: randomUUID(), computerId: f.computerId, workspaceId: f.workspaceId,
      userId: f.machine.userId, workspaceGeneration: 1, lease: f.lease, kind: 'workspace.stop' as const, fenceThroughGeneration: 1
    };
    const stop = await intentOwner(f).prepareActiveRetirement(initial);
    await new KnexWorkspaceMachineOperationRepository(f.first).observeActive(f.machine, {
      operationId: stop.operation.id,
      requestDigest: stop.operation.requestDigest, state: 'outcome_unknown', code: 'internal_error'
    }, f.connection);
    await f.first('workspace_runs').where({ id: f.workspaceId }).update({ status: 'deleting' });
    const deletion = await intentOwner(f, f.second).prepareActiveRetirement({ ...initial, operationId: randomUUID(), kind: 'workspace.delete' });
    assert.equal(deletion.operation.kind, 'workspace.delete');
    await assert.rejects(intentOwner(f).prepareActiveRetirement({ ...initial, operationId: randomUUID(), kind: 'workspace.delete' }), WorkspaceNativeRetirementPendingError);
    const lease = { workspaceId: f.workspaceId, owner: randomUUID(), generation: 2 };
    await f.first('workspace_runs').where({ id: f.workspaceId }).update({
      status: 'retained', generation: 2,
      lifecycleLeaseOwner: lease.owner, lifecycleLeaseExpiresAt: new Date(Date.now() + 120000)
    });
    const wider = await intentOwner(f).prepareActiveRetirement({
      ...initial, operationId: randomUUID(), workspaceGeneration: 2,
      fenceThroughGeneration: 2, lease
    });
    assert.equal(wider.operation.binding.workspaceGeneration, 2);
    assert.equal((await f.first(operations).where({ id: stop.operation.id }).first('state')).state, 'outcome_unknown');
    assert.equal((await f.first(reservations).first()).accounting, 'held');
  });
  it('fresh prepared-v2 lease comparison preserves varchar and UUID schemas and upgrades an already-applied guard', async () => {
    const f = current(), db = f.first;
    await assertLeaseColumnTypes(db);
    const request = draft(f), saved = await intentOwner(f).preparePendingEnsure(request);
    assert(saved);
    assert.equal(saved.operation.version, 2);
    assert.equal(saved.admission, 'closed-prerequisites');
    const original: Record<string, unknown> | undefined = await db(operations).where({ id: saved.operation.id }).first();
    assert(original);
    assert.match(String(original.protectedAuthority), /^gcm2\./);
    assert.equal(original.lifecycleLeaseOwner, f.lease.owner);
    assert.equal((await db(reservations)).length, 1);
    await assertPreparedLeaseRow(db, original);
    await assert.rejects(assertPreparedLeaseRow(db, { ...original, lifecycleLeaseOwner: randomUUID() }), /Capacity workspace lease differs/);
    await assert.rejects(assertPreparedLeaseRow(db, { ...original, lifecycleLeaseGeneration: f.lease.generation + 1 }), /Capacity workspace lease differs/);
    await db('workspace_runs').where({ id: f.workspaceId }).update({ lifecycleLeaseOwner: 'generic-non-uuid-workspace-owner' });
    try { await assert.rejects(assertPreparedLeaseRow(db, original), /Capacity workspace lease differs/); }
    finally { await db('workspace_runs').where({ id: f.workspaceId }).update({ lifecycleLeaseOwner: f.lease.owner }); }
    const catalog = await originalLeaseGuardCatalog(db), rows = await originalLeaseFixtureRows(db);
    await installHistoricalLeaseAssertion(db, 'prepared');
    await assert.rejects(assertPreparedLeaseRow(db, original), { code: '42883' });
    await repairLeaseComparisons(db);
    assert.deepEqual(await originalLeaseGuardCatalog(db), catalog);
    assert.deepEqual(await originalLeaseFixtureRows(db), rows);
    await assertPreparedLeaseRow(db, original);
    await assert.rejects(assertPreparedLeaseRow(db, { ...original, lifecycleLeaseOwner: randomUUID() }), /Capacity workspace lease differs/);
    assert.deepEqual(await db(operations).where({ id: saved.operation.id }).first(), original);
    assert.equal((await db(reservations)).length, 1);
  });

  it('forward active-v3 lease repair preserves original function identity, all rows and exact owner generation expiry refusal', async () => {
    const f = current(), db = f.first;
    await assertLeaseColumnTypes(db);
    await publish(f);
    const saved = await intentOwner(f).prepareActiveEnsure(draft(f));
    const original: Record<string, unknown> | undefined = await db(operations).where({ id: saved.operation.id }).first();
    assert(original);
    assert.equal(original.lifecycleLeaseOwner, f.lease.owner);
    await assertActiveLeaseRow(db, original);
    await assert.rejects(assertActiveLeaseRow(db, { ...original, lifecycleLeaseOwner: randomUUID() }), /Original active workspace lease expired/);
    await assert.rejects(assertActiveLeaseRow(db, { ...original, lifecycleLeaseGeneration: f.lease.generation + 1 }), /Original active workspace lease expired/);
    const workspace = await db('workspace_runs').where({ id: f.workspaceId }).first('lifecycleLeaseOwner', 'lifecycleLeaseExpiresAt');
    assert(workspace);
    for (const owner of ['generic-non-uuid-workspace-owner', null]) {
      await db('workspace_runs').where({ id: f.workspaceId }).update({ lifecycleLeaseOwner: owner });
      try { await assert.rejects(assertActiveLeaseRow(db, original), /Original active workspace lease expired/); }
      finally { await db('workspace_runs').where({ id: f.workspaceId }).update({ lifecycleLeaseOwner: workspace.lifecycleLeaseOwner }); }
    }
    await db('workspace_runs').where({ id: f.workspaceId }).update({ lifecycleLeaseExpiresAt: new Date(Date.now() - 1000) });
    try { await assert.rejects(assertActiveLeaseRow(db, original), /Original active workspace lease expired/); }
    finally { await db('workspace_runs').where({ id: f.workspaceId }).update({ lifecycleLeaseExpiresAt: workspace.lifecycleLeaseExpiresAt }); }
    const catalog = await originalLeaseGuardCatalog(db), rows = await originalLeaseFixtureRows(db);
    await installHistoricalLeaseAssertion(db, 'active');
    await assert.rejects(assertActiveLeaseRow(db, original), { code: '42883' });
    await repairLeaseComparisons(db);
    assert.deepEqual(await originalLeaseGuardCatalog(db), catalog);
    assert.deepEqual(await originalLeaseFixtureRows(db), rows);
    await assertActiveLeaseRow(db, original);
    await assert.rejects(assertActiveLeaseRow(db, { ...original, lifecycleLeaseOwner: randomUUID() }), /Original active workspace lease expired/);
    assert.deepEqual(await db(operations).where({ id: saved.operation.id }).first(), original);
    assert.equal((await db(reservations)).length, 1);
  });
});
