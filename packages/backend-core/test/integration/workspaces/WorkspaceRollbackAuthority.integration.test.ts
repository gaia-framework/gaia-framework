import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import createKnex, { type Knex } from 'knex';
import { expectRollbackToWaitForWriter } from './support/workspaceRollbackConcurrency.js';
import { withWorkspaceRollbackLock } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/withWorkspaceRollbackLock.js';
import * as placement from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import * as computers from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import * as identities from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import * as operations from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import * as connections from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000500_add_machine_connections.js';
import * as architecture from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000100_bind_machine_enrollment_architecture.js';
import * as lease from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000200_fence_machine_operations_by_workspace_lease.js';
import * as handovers from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261028000200_add_machine_connection_handovers.js';
import * as capacity from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';
import * as reports from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000200_add_closed_machine_capacity_reports.js';
import * as registrations from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';
import * as intents from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261027000100_add_prepared_capacity_final_intents.js';
import * as guiControl from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261027000100_add_workspace_gui_control.js';
import * as arms from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261028000100_add_closed_capacity_reconciliation_arms.js';
import * as generations from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261101000100_add_active_machine_capacity_generations.js';
import * as dispositions from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261113000100_add_initial_native_arm_dispositions.js';
import * as activities from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261113001000_add_workspace_gui_activities.js';

const id = randomUUID();
const now = new Date().toISOString();
const computer = { id, userId: 'owner', name: 'Desktop', placement: '{}', status: 'ready', createdAt: now, updatedAt: now };
const enrollment = { id, computerId: id, userId: 'owner', operatorUserId: 'operator', tokenHash: 'fixture', createdAt: now, expiresAt: now };
const machine = { id, computerId: id, userId: 'owner', assignmentGeneration: 1, credentialEpoch: 1, publicKey: 'fixture', architecture: 'amd64', agentVersion: 'fixture', status: 'active', createdAt: now };

interface Scenario {
  name: string;
  migration: typeof placement;
  table: string;
  column?: string;
  key?: string;
  values: Record<string, unknown>;
  refusal: RegExp;
}

const scenarios: Scenario[] = [
  { name: 'placement', migration: placement, table: 'workspace_runs', column: 'placement', values: { placement: '{"provider":"docker"}' }, refusal: /Cannot remove workspace placements/ },
  { name: 'Computer', migration: computers, table: 'workspace_computers', values: computer, refusal: /Cannot remove Computers/ },
  { name: 'enrollment', migration: identities, table: 'workspace_machine_enrollments', values: enrollment, refusal: /Cannot remove persisted machine authority/ },
  {
    name: 'routed operation', migration: operations, table: 'workspace_machine_routed_invocations', key: 'invocationId',
    values: { invocationId: id, targetId: id, action: 'inspect', idempotencyKey: id, requestHash: 'fixture', ownerGeneration: 1, deadlineAt: now, status: 'pending' },
    refusal: /Cannot remove persisted machine workspace operations/
  },
  { name: 'connection head', migration: connections, table: 'workspace_machine_connection_heads', key: 'machineId', values: { machineId: id, generation: 1 }, refusal: /Cannot remove persisted machine connection fences/ },
  {
    name: 'enrollment architecture', migration: architecture, table: 'workspace_machine_enrollments', column: 'expectedArchitecture',
    values: { ...enrollment, expectedArchitecture: 'arm64' }, refusal: /Cannot remove persisted machine enrollment architecture/
  },
  {
    name: 'workspace lease', migration: lease, table: 'workspace_machine_operations', column: 'lifecycleLeaseGeneration',
    values: { id, machineId: id, computerId: id, workspaceId: id, userId: 'owner', assignmentGeneration: 1, workspaceGeneration: 1, requestDigest: 'fixture', operation: '{}', state: 'pending', createdAt: now, updatedAt: now, lifecycleLeaseOwner: id, lifecycleLeaseGeneration: 2 },
    refusal: /Cannot remove persisted machine lifecycle lease/
  },
  {
    name: 'machine handover', migration: handovers, table: 'workspace_machine_connection_handovers',
    values: { id, machineId: id, predecessorConnectionId: randomUUID(), candidateConnectionId: randomUUID(), phase: 'prepared', challengeNonce: 'fixture', requestDigest: 'fixture', record: '{}' },
    refusal: /Cannot remove retained machine handover/
  },
];

async function withDatabase(engine: 'sqlite' | 'pg', test: (database: Knex) => Promise<void>) {
  const schema = `gaia_rollback_${randomUUID().replaceAll('-', '')}`;
  const connection = process.env.GAIA_COMPUTERS_POSTGRES_URL;
  if (engine === 'pg') {
    const url = new URL(connection!);
    assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/gaia_computers');
  }
  const database = engine === 'pg' ? createKnex({ client: 'pg', connection, searchPath: [schema] })
    : createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  let schemaCreated = false;
  try {
    if (engine === 'pg') {
      await database.schema.createSchema(schema);
      schemaCreated = true;
    }
    await database.schema.createTable('workspace_runs', table => {
      table.uuid('id').primary();
      table.string('userId');
      table.string('status');
    });
    await database('workspace_runs').insert({ id, userId: 'owner', status: 'stopped' });
    await test(database);
  } finally {
    try { if (schemaCreated) await database.raw('DROP SCHEMA ?? CASCADE', [schema]); }
    finally { await database.destroy(); }
  }
}

for (const engine of ['sqlite', 'pg'] as const) {
  describe(`Workspace rollback authority on ${engine}`, () => {
    for (const scenario of scenarios) {
      it(`preserves committed ${scenario.name} and permits a clean rollback and re-upgrade`, async function() {
        if (engine === 'pg' && !process.env.GAIA_COMPUTERS_POSTGRES_URL) this.skip();
        this.timeout(20_000);
        await withDatabase(engine, async database => {
          for (const step of scenarios) {
            await step.migration.up(database);
            if (step === scenario) break;
            if (step.migration === computers) await database('workspace_computers').insert(computer);
            if (step.migration === identities) await database('workspace_execution_machines').insert(machine);
          }
          if (engine === 'sqlite' && scenario.migration === handovers) {
            await handovers.down(database);
            assert.equal(await database.schema.hasTable(scenario.table), false);
            assert.equal(await database.schema.hasTable('workspace_machine_connection_heads'), true);
            return;
          }

          const where = { [scenario.key ?? 'id']: id };
          let saved: unknown;
          const write = async (writer: Knex) => {
            if (scenario.migration === placement) await writer(scenario.table).where(where).update(scenario.values);
            else await writer(scenario.table).insert(scenario.values);
            saved = await writer(scenario.table).where(where).first();
            assert.ok(saved);
          };
          if (engine === 'pg') {
            await expectRollbackToWaitForWriter(database, { table: scenario.table, write, down: scenario.migration.down, refusal: scenario.refusal });
          } else {
            await write(database);
            await assert.rejects(scenario.migration.down(database), scenario.refusal);
          }
          assert.deepEqual(await database(scenario.table).where(where).first(), saved);

          if (scenario.migration === placement) await database(scenario.table).where(where).update({ placement: null });
          else await database(scenario.table).where(where).delete();
          const exists = () => scenario.column ? database.schema.hasColumn(scenario.table, scenario.column) : database.schema.hasTable(scenario.table);
          await scenario.migration.down(database);
          assert.equal(await exists(), false);
          await scenario.migration.up(database);
          assert.equal(await exists(), true);
          assert.equal((await database('workspace_runs').where({ id }).first()).userId, 'owner');
        });
      });
    }
  });
}

it('reserves the SQLite writer before inspection without firing row triggers', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'gaia-rollback-'));
  const connection = { filename: path.join(dir, 'authority.db') };
  const database = createKnex({ client: 'better-sqlite3', connection, useNullAsDefault: true });
  const peer = createKnex({ client: 'better-sqlite3', connection, useNullAsDefault: true });
  try {
    await database.raw('PRAGMA journal_mode=WAL');
    await peer.raw('PRAGMA busy_timeout=0');
    await database.schema.createTable('authority', table => table.integer('id').primary());
    await database('authority').insert({ id: 1 });
    await database.raw("CREATE TRIGGER keep_authority BEFORE DELETE ON authority BEGIN SELECT RAISE(ABORT, 'row deleted'); END");
    await database.transaction(async outer => {
      await withWorkspaceRollbackLock(outer, ['authority'], async () => {
        await assert.rejects(peer('authority').insert({ id: 2 }), { code: 'SQLITE_BUSY' });
      });
      await assert.rejects(peer('authority').insert({ id: 2 }), { code: 'SQLITE_BUSY' });
    });
    assert.deepEqual(await database('authority').select(), [{ id: 1 }]);
    await peer('authority').insert({ id: 2 });
  } finally {
    await Promise.all([database.destroy(), peer.destroy()]);
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps the PostgreSQL table locked after rollback DDL until the migrator commits', async function() {
  if (!process.env.GAIA_COMPUTERS_POSTGRES_URL) this.skip();
  await withDatabase('pg', async database => {
    await placement.up(database);
    await database.transaction(async outer => {
      await placement.down(outer);
      await assert.rejects(database.transaction(async peer => {
        await peer.raw("SET LOCAL lock_timeout = '100ms'");
        await peer('workspace_runs').where({ id }).update({ status: 'stopped' });
      }), { code: '55P03' });
    });
    assert.equal(await database('workspace_runs').where({ id }).update({ status: 'stopped' }), 1);
  });
});

const guardedMigrations = [
  placement, computers, identities, operations, connections, architecture, lease,
  capacity, reports, registrations, intents, guiControl, arms, handovers, generations, dispositions, activities,
];

for (const engine of ['sqlite', 'pg'] as const) {
  it(`rolls back an empty authority schema on ${engine} and restores it on upgrade`, async function() {
    if (engine === 'pg' && !process.env.GAIA_COMPUTERS_POSTGRES_URL) this.skip();
    await withDatabase(engine, async database => {
      for (const migration of guardedMigrations) await migration.up(database);
      for (const migration of [...guardedMigrations].reverse()) await migration.down(database);
      assert.equal(await database.schema.hasTable('workspace_gui_controls'), false);
      assert.equal(await database.schema.hasColumn('workspace_runs', 'placement'), false);
      for (const migration of guardedMigrations) await migration.up(database);
      assert.equal(await database.schema.hasTable('workspace_gui_controls'), true);
      assert.equal((await database('workspace_runs').where({ id }).first()).userId, 'owner');
    });
  });
}

for (const isolationLevel of ['repeatable read', 'serializable'] as const) {
  it(`refuses every guarded PostgreSQL rollback after the ${isolationLevel} snapshot falls behind a writer`, async function() {
    if (!process.env.GAIA_COMPUTERS_POSTGRES_URL) this.skip();
    await withDatabase('pg', async database => {
      for (const migration of guardedMigrations) await migration.up(database);

      const control = { workspaceId: id, parentRunId: randomUUID(), userId: 'owner', generation: 1, revision: 1, document: {} };
      await database.transaction(async existing => {
        assert.equal(await existing('workspace_gui_controls').first(), undefined);
        await database('workspace_gui_controls').insert(control);
        assert.equal(await existing('workspace_gui_controls').first(), undefined);
        for (const migration of guardedMigrations) {
          await assert.rejects(migration.down(existing), /fresh PostgreSQL snapshot/);
        }
      }, { isolationLevel });
      assert.deepEqual(await database('workspace_gui_controls').where({ workspaceId: id }).first(), control);
      await assert.rejects(guiControl.down(database), /retained Workspace GUI control authority/);
    });
  });
}
