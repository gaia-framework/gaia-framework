import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { KnexEmbeddingsDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexEmbeddingsDao.js';
import { runKnexMigrations, validateKnexMigrations } from '../../../src/infrastructure/persistence/client/knex/runKnexMigrations.js';
import { KnexRunDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexRunDao.js';
import { KnexMediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';

const describePostgres = process.env.GAIA_RUN_POSTGRES_MIGRATION_TESTS === 'true'
  ? describe
  : describe.skip;

describePostgres('PostgreSQL full migrations and vector search', function () {
  this.timeout(60_000);

  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const databaseName = `gaia_migrations_${randomUUID().replaceAll('-', '')}`;
  let admin: Knex;
  let database: Knex;
  let created = false;

  before(async () => {
    const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
    if (!connectionString) throw new Error('POSTGRES_INTEGRATION_DATABASE_URL is required.');

    admin = createKnex({ client: 'pg', connection: connectionString });
    await admin.raw('CREATE DATABASE ??', [databaseName]);
    created = true;

    const connection = new URL(connectionString);
    connection.pathname = `/${databaseName}`;
    const settings = { client: 'pg', connection: connection.toString(), pool: { min: 0, max: 1 } };
    database = createKnex(settings);
    const secondPod = createKnex(settings);
    try {
      await Promise.all([runKnexMigrations(logger, database), runKnexMigrations(logger, secondPod)]);
    } finally {
      await secondPod.destroy();
    }
  });

  it('supports an app migration that must execute outside a transaction', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-pg-migrations-'));
    const application = { directory, tableName: 'custom_migrations' };
    const filename = '20261125000100_add_user_index.cjs';
    try {
      await writeFile(join(directory, filename), [
        'exports.config = { transaction: false };',
        "exports.up = db => db.raw('CREATE INDEX CONCURRENTLY custom_user_idx ON users (id)');",
        "exports.down = db => db.raw('DROP INDEX CONCURRENTLY custom_user_idx');",
      ].join('\n'));
      await Promise.all([
        runKnexMigrations(logger, database, application),
        runKnexMigrations(logger, database, application),
      ]);
      await validateKnexMigrations(logger, database, application);
      expect(await database(application.tableName).pluck('name')).to.deep.equal([filename]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  after(async () => {
    await database?.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [databaseName]);
    await admin?.destroy();
  });

  it('initializes one migration lock across concurrent first starts and can rerun with no pending migrations', async () => {
    expect(await database('knex_migrations_lock').pluck('is_locked')).to.deep.equal([0]);
    await runKnexMigrations(logger, database);
    await validateKnexMigrations(logger, database);

    for (const table of ['users', 'conversations', 'messages', 'runs', 'connected_devices', 'embedding_projections']) {
      expect(await database.schema.hasTable(table), table).to.equal(true);
    }

    const extensions = await database('pg_extension').pluck('extname');
    expect(extensions).to.include.members(['vector', 'uuid-ossp']);
  });

  it('protects true delegated snapshots in PostgreSQL cleanup selection and conditional updates', async () => {
    const dao = new KnexRunDao(logger, database, new KnexMediaReferenceRecorder());
    const old = new Date(Date.now() - 120_000);
    const cutoff = new Date();
    const userId = randomUUID();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of ids) {
      await dao.save({ id, userId, conversationId: randomUUID(), triggerMessageId: randomUUID(),
        status: 'running', engineType: 'native', createdAt: old, updatedAt: old });
    }
    await database('run_execution_snapshots').insert([
      { runId: ids[0], payload: JSON.stringify({ subagentCoordination: true }) },
      { runId: ids[1], payload: JSON.stringify({ subagentBudget: true }) },
      { runId: ids[2], payload: JSON.stringify({ subagentCoordination: false }) },
    ]);

    expect((await dao.listStaleInterruptedInMemoryRuns({ updatedBefore: cutoff, limit: 100 })).map(run => run.id))
      .to.deep.equal([ids[2]]);
    for (const id of ids.slice(0, 2)) {
      expect(await dao.failStaleInterruptedInMemoryRun(id, cutoff, 'Interrupted', cutoff)).to.be.null;
      expect((await dao.getById(id))?.status).to.equal('running');
    }
    expect((await dao.failStaleInterruptedInMemoryRun(ids[2], cutoff, 'Interrupted', cutoff))?.status).to.equal('failed');
  });

  for (const metric of ['cosine', 'dot_product', 'euclidean'] as const) {
    it(`persists and searches ${metric} vectors through the GAIA DAO without crossing users`, async () => {
      const userId = randomUUID();
      const otherUserId = randomUUID();
      const generationId = randomUUID();
      const embeddingSpaceKey = randomUUID();

      await database('users').insert([{ id: userId }, { id: otherUserId }]);
      await database('embedding_spaces').insert({
        key: embeddingSpaceKey,
        profileId: 'postgres-test',
        provider: 'fixture',
        providerModel: 'vectors',
        dimension: 3,
        modality: 'text',
        metric,
        normalization: 'none',
        documentProfile: 'default',
        queryProfile: 'default',
        profileVersion: 1,
        definitionHash: randomUUID(),
      });
      await database('embedding_projection_generations').insert({
        id: generationId,
        feature: 'knowledge',
        scopeKey: userId,
        profileId: 'postgres-test',
        embeddingSpaceKey,
        sourceSchemaVersion: 1,
        chunkerVersion: 1,
        projectionVersion: 1,
        status: 'active',
      });

      const dao = new KnexEmbeddingsDao(logger, database);
      const createdEmbeddings = await dao.createSet({
        userId,
        chunkGroupId: randomUUID(),
        activeGenerationId: generationId,
        chunks: [[1, 0, 0], [0, 1, 0]].map((embedding, chunkIndex) => ({
          text: `Vector fixture ${chunkIndex}`,
          chunkIndex,
          projections: [{ generationId, embeddingSpaceKey, model: 'fixture/vectors', dimension: 3, embedding }],
        })),
      });
      const query = { embedding: [1, 0, 0], k: 2, userId, generationId, embeddingSpaceKey, metric };
      const matches = await dao.findSimilarInGeneration(query);

      expect(matches.map(item => item.text)).to.deep.equal(createdEmbeddings.map(item => item.text));
      expect(matches.map(item => item.embedding)).to.deep.equal([[1, 0, 0], [0, 1, 0]]);
      expect(matches[0]?.score).to.be.closeTo(1, 0.00001);
      expect(await dao.findSimilarInGeneration({ ...query, userId: otherUserId })).to.deep.equal([]);
    });
  }
});
