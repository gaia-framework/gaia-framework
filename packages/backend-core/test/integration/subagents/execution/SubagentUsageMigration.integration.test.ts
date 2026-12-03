import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { up as createSubagents } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261020000100_create_subagents.js';
import * as usageMigration from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261025000100_add_subagent_usage_ledger.js';
import { startSubagentDistributedResources } from '../support/backend/SubagentDistributedResources.js';

for (const client of ['better-sqlite3', 'pg'])
  describe(`Subagent usage migration rollback (${client})`, function() {
    this.timeout(120_000);
    let db: Knex;
    let resources: Awaited<ReturnType<typeof startSubagentDistributedResources>> | undefined;
    let admin: Knex | undefined;
    let schema: string | undefined;
    const rootId = randomUUID();
    const migrationConfig = {
      tableName: 'usage_migration_test',
      migrationSource: {
        async getMigrations() {
          return ['usage'];
        },
        getMigrationName(name: string) {
          return name;
        },
        async getMigration() {
          return usageMigration;
        },
      },
    };

    before(async function() {
      if (client !== 'pg') return;

      if (process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();

      resources = await startSubagentDistributedResources();
      const env = resources.environment;

      admin = createKnex({
        client,
        connection: {
          host: env.POSTGRES_DATABASE_URL,
          port: Number(env.POSTGRES_PORT),
          user: env.POSTGRES_USER,
          password: env.POSTGRES_PASSWORD,
          database: env.POSTGRES_DATABASE_NAME
        }
      });
    });
    after(async () => {
      await admin?.destroy();
      await resources?.close();
    });

    beforeEach(async () => {
      if (admin) {
        schema = `usage_rollback_${randomUUID().replaceAll('-', '')}`;
        await admin.raw('CREATE SCHEMA ??', [schema]);
        db = createKnex({ ...admin.client.config, searchPath: [schema] });
      } else {
        db = createKnex({ client, connection: { filename: ':memory:' }, useNullAsDefault: true });
        await db.raw('PRAGMA foreign_keys = ON');
      }

      for (const name of ['users', 'runs', 'conversations']) {
        await db.schema.createTable(name, table => name === 'runs' ? table.uuid('id').primary() : table.string('id').primary());
      }

      await createSubagents(db);
    });
    afterEach(async () => {
      await db?.destroy();

      if (admin && schema) await admin.raw('DROP SCHEMA ?? CASCADE', [schema]);
    });

    it('restores the empty original schema and reapplies through actual Knex transactions', async () => {
      const originalColumns = await db('subagent_roots').columnInfo();

      await db.migrate.latest(migrationConfig);
      await db.migrate.rollback(migrationConfig);
      assert.deepEqual(await db('subagent_roots').columnInfo(), originalColumns);
      assert.equal(await db.schema.hasTable('subagent_usage_reservations'), false);
      assert.equal(await db.schema.hasTable('subagent_budget_extensions'), false);
      await db.migrate.latest(migrationConfig);
      assert.equal(await db.schema.hasTable('subagent_usage_reservations'), true);
      assert.equal(await db.schema.hasColumn('subagent_roots', 'usagePolicyCaptured'), true);

      if (client === 'better-sqlite3') assert.deepEqual(await db.raw('PRAGMA foreign_key_check'), []);
    });

    for (const legacy of [true, false]) {
      it(`refuses rollback without changing ${legacy ? 'legacy captured' : 'unlimited extended'} policy or accounting`, async () => {
        await db('users').insert({ id: 'owner' });
        await db('runs').insert({ id: rootId });

        if (legacy) await db('subagent_roots').insert({ rootRunId: rootId, userId: 'owner', modelRequestCount: 3 });

        await db.migrate.latest(migrationConfig);

        if (!legacy) await db('subagent_roots').insert({
          rootRunId: rootId,
          userId: 'owner',
          usagePolicyCaptured: true,
          maxAdmissionsPolicy: null,
          maxRequests: null,
          budgetRevision: 2,
          modelRequestCount: 3,
          unknownInputRequests: 1,
          unresolvedCostRequests: 1,
          reservedOutputTokens: 18
        });

        const now = new Date('2026-10-28T00:00:00Z');

        await db('subagent_usage_reservations').insert({
          id: 'reservation',
          runId: rootId,
          rootRunId: rootId,
          userId: 'owner',
          requestId: 'request',
          reservedOutputTokens: 18,
          createdAt: now
        });
        await db('subagent_budget_extensions').insert({
          rootRunId: rootId,
          userId: 'owner',
          idempotencyKey: 'extension',
          request: JSON.stringify({ maxRequests: null }),
          result: JSON.stringify({ revision: 2 }),
          createdAt: now
        });
        const tables = ['subagent_roots', 'subagent_usage_reservations', 'subagent_budget_extensions', 'usage_migration_test'];
        const before = await Promise.all(tables.map(name => db(name).select('*')));

        await assert.rejects(db.migrate.rollback(migrationConfig), /retained subagent roots exist/);
        assert.deepEqual(await Promise.all(tables.map(name => db(name).select('*'))), before);
        // A failed rollback remains recorded as applied: another latest must not reset usage or policy.
        await db.migrate.latest(migrationConfig);
        assert.deepEqual(await Promise.all(tables.map(name => db(name).select('*'))), before);

        if (client === 'better-sqlite3') assert.deepEqual(await db.raw('PRAGMA foreign_key_check'), []);
      });
    }
  });
