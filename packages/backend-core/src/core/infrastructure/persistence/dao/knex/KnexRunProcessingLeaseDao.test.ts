import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import { KnexRunProcessingLeaseDao } from './KnexRunProcessingLeaseDao.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';

const logger: LoggerService = { debug() {}, info() {}, warn() {}, error() {} };

describe('KnexRunProcessingLeaseDao acquisition conflicts', () => {
  let db: Knex;
  let dao: KnexRunProcessingLeaseDao;
  const now = new Date('2026-10-20T15:00:00Z');
  const expiresAt = new Date(now.getTime() + 60_000);

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId').notNullable();
      table.check("ownerId <> 'rejected-owner'");
      for (const column of ['acquiredAt', 'lastRenewedAt', 'expiresAt', 'createdAt', 'updatedAt']) {
        table.timestamp(column).notNullable();
      }
    });
    dao = new KnexRunProcessingLeaseDao(logger, db);
  });

  afterEach(async () => db.destroy());

  it('returns false for the actual better-sqlite3 primary-key conflict and preserves the active owner', async () => {
    assert.equal(await dao.tryAcquire('run', 'owner-A', now, expiresAt), true);
    await assert.rejects(db('run_processing_leases').insert({
      runId: 'run', ownerId: 'owner-B', acquiredAt: now, lastRenewedAt: now, expiresAt,
      createdAt: now, updatedAt: now,
    }), { code: 'SQLITE_CONSTRAINT_PRIMARYKEY' });
    assert.equal(await dao.tryAcquire('run', 'owner-B', now, expiresAt), false);
    assert.equal((await db('run_processing_leases').where({ runId: 'run' }).first()).ownerId, 'owner-A');
    await dao.release('run', 'owner-A');
    assert.equal(await dao.tryAcquire('run', 'owner-B', now, expiresAt), true);
  });

  it('propagates an actual SQLite check failure rather than treating it as another active owner', async () => {
    await assert.rejects(dao.tryAcquire('run', 'rejected-owner', now, expiresAt), { code: 'SQLITE_CONSTRAINT_CHECK' });
    assert.equal((await db('run_processing_leases')).length, 0);
  });

  for (const error of [
    { code: '23505', message: 'duplicate key value violates unique constraint' },
    { code: 'SQLITE_CONSTRAINT_UNIQUE', message: 'UNIQUE constraint failed: run_processing_leases.runId' },
    { code: 'SQLITE_CONSTRAINT', message: 'UNIQUE constraint failed: run_processing_leases.runId' },
  ]) {
    it(`recognizes only a unique conflict for ${error.code}`, async () => {
      assert.equal(await failingInsertDao(error).tryAcquire('run', 'owner-B', now, expiresAt), false);
    });
  }

  for (const error of [
    { code: '23503', message: 'foreign key violation' },
    { code: 'SQLITE_CONSTRAINT', message: 'NOT NULL constraint failed: run_processing_leases.ownerId' },
    new Error('Connection unavailable'),
  ]) {
    it(`preserves a nonunique insert failure: ${error.message}`, async () => {
      await assert.rejects(failingInsertDao(error).tryAcquire('run', 'owner-B', now, expiresAt), actual => actual === error);
    });
  }
});

function failingInsertDao(error: unknown): KnexRunProcessingLeaseDao {
  const query = {
    where() { return this; }, andWhere() { return this; },
    async update() { return 0; }, async insert() { throw error; },
  };
  const client = { transaction: async (work: (trx: unknown) => unknown) => work(() => query) };
  return new KnexRunProcessingLeaseDao(logger, client as never);
}
