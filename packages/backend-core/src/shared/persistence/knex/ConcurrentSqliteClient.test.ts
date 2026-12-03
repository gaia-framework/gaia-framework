import { expect } from 'chai';
import knex from 'knex';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ConcurrentSqliteClient } from './ConcurrentSqliteClient.js';

describe('Concurrent SQLite media persistence', () => {
  it('serializes competing read-then-write transactions without blocking the event loop or replaying callbacks', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-sqlite-media-'));
    const config = {
      client: ConcurrentSqliteClient,
      connection: { filename: join(directory, 'test.sqlite') },
      useNullAsDefault: true
    };
    const api = knex(config);
    const worker = knex(config);
    let callbacks = 0;
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);

    try {
      await api.schema.createTable('counter', table => table.integer('value'));
      await api('counter').insert({ value: 0 });
      await Promise.all(Array.from({ length: 12 }, (_, index) => (index % 2 ? api : worker).transaction(async trx => {
        callbacks++;
        const row = await trx('counter').first('value');

        await delay(10);
        await trx('counter').update({ value: row.value + 1 });
      })));

      expect((await api('counter').first()).value).to.equal(12);
      expect(callbacks).to.equal(12);
      expect(ticks).to.be.greaterThan(5);
      expect(api.client.config.client).to.equal('better-sqlite3');

      await expectRollback(api);
    } finally {
      clearInterval(timer);

      await Promise.all([api.destroy(), worker.destroy()]);

      for (const file of ['test.sqlite', 'test.sqlite-wal', 'test.sqlite-shm'])
        await rm(join(directory, file), { force: true });

      await rmdir(directory);
    }
  });
});

async function expectRollback(db: ReturnType<typeof knex>): Promise<void> {
  try {
    await db.transaction(async trx => {
      await trx('counter').update({ value: 999 });
      await trx.transaction(async nested => {
        await nested('counter').update({ value: 1000 });
      });

      throw new Error('Intentional rollback');
    });
  } catch (error) {
    expect((error as Error).message).to.equal('Intentional rollback');
  }

  expect((await db('counter').first()).value).to.equal(12);
}
