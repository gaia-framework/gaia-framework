import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';

interface RollbackWriter {
  table: string;
  write: (writer: Knex.Transaction) => Promise<unknown>;
  down: (database: Knex) => Promise<void>;
  refusal: RegExp;
}

/** Exercise an outstanding normal write against a rollback in a separate migration transaction. */
export async function expectRollbackToWaitForWriter(database: Knex, options: RollbackWriter): Promise<void> {
  const writer = await database.transaction();
  try {
    await options.write(writer);
    const migration = await database.transaction();
    let outcome: Promise<unknown> | undefined;
    try {
      await migration.raw("SET LOCAL lock_timeout = '10s'");
      const { rows: [{ pid }] } = await migration.raw('SELECT pg_backend_pid() AS pid');
      outcome = options.down(migration).then(() => undefined, (error: unknown) => error);
      const deadline = Date.now() + 5000;
      for (;;) {
        const { rows: [{ waiting }] } = await writer.raw(`
          SELECT EXISTS (
            SELECT 1 FROM pg_locks
            WHERE pid = ? AND relation = ?::regclass AND NOT granted AND mode = 'AccessExclusiveLock'
              AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
          ) AS waiting
        `, [pid, options.table]);
        if (waiting) break;
        assert.ok(Date.now() < deadline, `Rollback did not wait for the existing writer on ${options.table}`);
        await delay(10);
      }

      await writer.commit();
      const error = await outcome;
      assert.ok(error instanceof Error, 'Rollback must refuse the committed authority');
      assert.match(error.message, options.refusal);
    } finally {
      if (!writer.isCompleted()) await writer.rollback();
      await outcome;
      await migration.rollback();
    }
  } finally {
    if (!writer.isCompleted()) await writer.rollback();
  }
}
